// server/communications/webhook.ts — inbound webhook verification and processing
// Extracted from server/communications.ts (Phase 1: module separation)

import crypto from 'node:crypto';
import type {
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  EcosystemState,
} from '../../src/types.ts';
import { appendAudit } from '../db/state.ts';
import { loadDb, nowStamp, saveDb } from '../db/connection.ts';
import { newConversationId, newMessageId } from './sending.ts';

export interface InboundWebhookInput {
  providerId: string;
  body: unknown;
  signature?: string | null;
  /** Exact raw request body bytes. Required for signature verification when
   *  the request arrived over HTTP; direct callers must supply it if a
   *  signature is presented. */
  rawBody?: string | null;
}

export interface InboundWebhookResult {
  state: EcosystemState;
  message?: CommunicationMessage;
  conversation?: CommunicationConversation;
  error?: string;
}

/** Timing-safe comparison of two hex digests (length-mismatch safe). */
function signaturesMatch(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function sha256Hmac(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

/**
 * Replay-window enforcement (audit blocker B5): Meta message timestamps older
 * than the window (default 10 minutes, META_WEBHOOK_REPLAY_WINDOW_MINUTES)
 * are rejected so a captured webhook payload cannot be replayed later.
 * Message-id deduplication inside state remains the second line of defense.
 */
const DEFAULT_REPLAY_WINDOW_MINUTES = 10;

function replayWindowMs(env: Record<string, string | undefined>): number {
  const raw = Number(env['META_WEBHOOK_REPLAY_WINDOW_MINUTES']);
  const minutes =
    Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_REPLAY_WINDOW_MINUTES;
  return minutes * 60 * 1000;
}

function isStaleTimestamp(timestampSeconds: unknown, windowMs: number): boolean {
  const seconds = Number(timestampSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) return false; // unparseable → rely on id dedupe
  return Date.now() - seconds * 1000 > windowMs;
}

/**
 * Fail-closed Meta-style webhook signature verification. Every inbound
 * webhook must present a valid `x-hub-signature-256: sha256=<hex>` HMAC over
 * the raw request body, keyed by META_APP_SECRET. If no secret is configured
 * the webhook is rejected rather than accepted unverified.
 */
export function verifyInboundWebhookSignature(
  input: InboundWebhookInput,
  env: Record<string, string | undefined>,
): string | null {
  const appSecret = (env['META_APP_SECRET'] || '').trim();
  if (!appSecret) {
    return 'Webhook rejected: META_APP_SECRET is not configured for signature verification.';
  }
  const presented = typeof input.signature === 'string' ? input.signature.trim() : '';
  if (!presented) {
    return 'Webhook rejected: missing x-hub-signature-256 signature header.';
  }
  const canonicalPayload =
    typeof input.rawBody === 'string' ? input.rawBody : JSON.stringify(input.body ?? '');
  const expected = `sha256=${sha256Hmac(appSecret, canonicalPayload)}`;
  if (!signaturesMatch(presented, expected)) {
    return 'Webhook rejected: invalid webhook signature.';
  }
  return null;
}

export async function processInboundWebhook(
  input: InboundWebhookInput,
  env: Record<string, string | undefined>,
): Promise<InboundWebhookResult> {
  const signatureError = verifyInboundWebhookSignature(input, env);
  if (signatureError) {
    // Signature failures load no state and mutate nothing: fail closed.
    const state = await loadDb();
    return { state, error: signatureError };
  }

  const state = await loadDb();
  const provider = state.communications.providers.find((p) => p.id === input.providerId);
  if (!provider) {
    return { state, error: 'Communication provider not found.' };
  }

  if (provider.channel === 'whatsapp') {
    return processWhatsAppInbound(input, provider, env, state);
  }

  return { state, error: `Inbound webhooks are not implemented for provider "${provider.name}".` };
}

async function processWhatsAppInbound(
  input: InboundWebhookInput,
  provider: CommunicationProvider,
  env: Record<string, string | undefined>,
  state: EcosystemState,
): Promise<InboundWebhookResult> {
  const body = input.body as Record<string, unknown> | undefined;
  if (!body) {
    return { state, error: 'Empty WhatsApp webhook payload.' };
  }

  const entries = body['entry'] as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(entries) || entries.length === 0) {
    return { state, error: 'Invalid WhatsApp webhook payload: missing entry.' };
  }

  const changes = entries[0]['changes'] as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(changes) || changes.length === 0) {
    return { state, error: 'Invalid WhatsApp webhook payload: missing changes.' };
  }

  const value = changes[0]['value'] as Record<string, unknown> | undefined;
  if (!value) {
    return { state, error: 'Invalid WhatsApp webhook payload: missing value.' };
  }

  const messages = value['messages'] as Array<Record<string, unknown>> | undefined;
  if (!Array.isArray(messages) || messages.length === 0) {
    appendAudit(state, 'WhatsApp Webhook', 'Received non-message WhatsApp webhook event.');
    const saved = await saveDb(state);
    return { state: saved };
  }

  const messageEvent = messages[0];
  const from = String(messageEvent['from'] ?? '');
  const textBody =
    typeof messageEvent['text'] === 'object' && messageEvent['text'] !== null
      ? String((messageEvent['text'] as Record<string, unknown>)['body'] ?? '')
      : '';
  const messageId = String(messageEvent['id'] ?? `wa-${Date.now()}`);
  const timestamp = String(messageEvent['timestamp'] ?? nowStamp());

  if (!from || !textBody) {
    return { state, error: 'WhatsApp message missing sender or body.' };
  }

  if (isStaleTimestamp(timestamp, replayWindowMs(env))) {
    return { state, error: 'Webhook rejected: message timestamp outside the replay window.' };
  }

  const existing = state.communications.messages.find((m) => m.providerMessageId === messageId);
  if (existing) {
    return { state };
  }

  let conversation = state.communications.conversations.find(
    (c) => c.channel === 'whatsapp' && c.participantPhone === from,
  );
  if (!conversation) {
    conversation = {
      id: newConversationId(),
      channel: 'whatsapp',
      participantName: from,
      participantPhone: from,
      subject: undefined,
      lastMessageAt: timestamp,
      unreadCount: 1,
      status: 'open',
      assignedTo: undefined,
      leadId: undefined,
      customerId: undefined,
    };
    state.communications.conversations.unshift(conversation);
  } else {
    conversation.unreadCount += 1;
    conversation.lastMessageAt = timestamp;
    conversation.status = 'open';
  }

  const inboundMessage: CommunicationMessage = {
    id: newMessageId(),
    conversationId: conversation.id,
    channel: 'whatsapp',
    direction: 'in',
    from,
    to: provider.senderIdentity ?? env['META_WA_PHONE_NUMBER_ID'] ?? '',
    body: textBody,
    status: 'delivered',
    providerMessageId: messageId,
    timestamp,
    leadId: conversation.leadId,
    customerId: conversation.customerId,
  };

  state.communications.messages.unshift(inboundMessage);
  appendAudit(state, 'WhatsApp Webhook', `Received inbound WhatsApp message from ${from}`, 'info');

  const saved = await saveDb(state);
  return {
    state: saved,
    message: inboundMessage,
    conversation,
  };
}
