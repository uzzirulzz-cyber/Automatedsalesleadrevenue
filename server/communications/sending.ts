// server/communications/sending.ts — outbound message sending
// Extracted from server/communications.ts (Phase 1: module separation)

import crypto from 'node:crypto';
import type {
  CommunicationChannel,
  CommunicationMessage,
  CommunicationProvider,
  EcosystemState,
} from '../../src/types.ts';
import { appendAudit } from '../db/state.ts';
import { loadDb, nowStamp, saveDb } from '../db/connection.ts';
import { sendWhatsAppCloudMessage } from '../meta/index.ts';
import { envTruthy, emailSender } from './env.ts';

const RESEND_API_BASE = 'https://api.resend.com';

export interface SendMessageInput {
  channel: CommunicationChannel;
  providerId: string;
  to: string;
  from?: string;
  subject?: string;
  body: string;
  leadId?: number;
  customerId?: string;
  idempotencyKey?: string;
}

export interface SendMessageResult {
  state: EcosystemState;
  message?: CommunicationMessage;
  error?: string;
}

export async function sendMessage(
  input: SendMessageInput,
  env: Record<string, string | undefined>,
): Promise<SendMessageResult> {
  const state = await loadDb();

  const provider = state.communications.providers.find((p) => p.id === input.providerId);
  if (!provider) {
    return { state, error: 'Communication provider not found.' };
  }

  // A provider is sendable when all its required credentials are present in env.
  // Stored provider rows are initialized as awaiting_configuration and are never
  // persisted back to the DB, so we check env directly rather than trusting the
  // stored status. This avoids the probe fetch calls that resolveProviders makes.
  const missing = provider.requires.filter((key) => !envTruthy(env[key]));
  const isOperational = missing.length === 0;

  const idempotencyKey =
    input.idempotencyKey ?? `pb-msg-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const timestamp = nowStamp();
  const messageId = newMessageId();

  const from =
    provider.channel === 'email'
      ? emailSender(env.SENDER_FROM, input.from, provider.senderIdentity)
      : (input.from ?? provider.senderIdentity ?? 'PlayBeat Digital');

  const message: CommunicationMessage = {
    id: messageId,
    conversationId: `CONV-PENDING-${messageId}`,
    channel: input.channel,
    direction: 'out',
    from: from ?? '',
    to: input.to,
    subject: input.subject,
    body: input.body,
    status: 'sending',
    providerMessageId: undefined,
    timestamp,
    leadId: input.leadId,
    customerId: input.customerId,
  };

  let sendResult: { ok: boolean; providerMessageId?: string; error?: string } = {
    ok: false,
    error: 'Provider not operational.',
  };

  if (!isOperational) {
    sendResult = {
      ok: false,
      error: `Provider "${provider.name}" is not operational (awaiting_configuration). Configure required credentials: ${missing.join(', ')}.`,
    };
  } else {
    switch (provider.channel) {
      case 'email': {
        sendResult = await sendResendEmail(input, from, env, idempotencyKey);
        break;
      }
      case 'whatsapp': {
        sendResult = await sendWhatsApp(input, provider, env);
        break;
      }
      case 'sms':
      case 'voice': {
        sendResult = {
          ok: false,
          error: `Provider "${provider.name}" is not implemented. Awaiting telephony provider integration.`,
        };
        break;
      }
    }
  }

  if (sendResult.ok) {
    message.status = 'sent';
    message.providerMessageId = sendResult.providerMessageId;
  } else {
    message.status = 'failed';
    provider.lastError = sendResult.error ?? 'Send failed.';
    provider.lastErrorAt = timestamp;
  }

  state.communications.messages.unshift(message);
  appendAudit(
    state,
    'PlayBeat Communications',
    `${sendResult.ok ? 'Sent' : 'Failed to send'} ${provider.channel} message ${messageId} via ${provider.name}`,
    sendResult.ok ? 'info' : 'warning',
  );

  const saved = await saveDb(state);
  return { state: saved, message, error: sendResult.ok ? undefined : sendResult.error };
}

export function newMessageId(): string {
  return `MSG-${Date.now().toString().slice(-6)}-${crypto.randomBytes(3).toString('hex')}`;
}

export function newConversationId(): string {
  return `CONV-${Date.now().toString().slice(-6)}-${crypto.randomBytes(3).toString('hex')}`;
}

async function sendResendEmail(
  input: SendMessageInput,
  from: string | undefined,
  env: Record<string, string | undefined>,
  idempotencyKey: string,
): Promise<{ ok: boolean; providerMessageId?: string; error?: string }> {
  const apiKey = env['RESEND_API_KEY']?.trim();
  if (!apiKey) {
    return { ok: false, error: 'RESEND_API_KEY is not configured in Settings > Secrets.' };
  }

  if (!from)
    return { ok: false, error: 'Configure SENDER_FROM or a valid sender identity before sending email.' };

  try {
    const res = await fetch(`${RESEND_API_BASE}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject ?? '(no subject)',
        html: `<p>${input.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`,
        text: input.body,
      }),
    });

    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return {
        ok: false,
        error: typeof body?.message === 'string' ? body.message : `Resend HTTP ${res.status}`,
      };
    }

    const data = (await res.json()) as { id?: string };
    return { ok: true, providerMessageId: data.id ?? undefined };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'Resend email send failed.' };
  }
}

async function sendWhatsApp(
  input: SendMessageInput,
  provider: CommunicationProvider,
  env: Record<string, string | undefined>,
): Promise<{ ok: boolean; providerMessageId?: string; error?: string }> {
  const accessToken = env['META_ACCESS_TOKEN']?.trim();
  if (!accessToken) {
    return { ok: false, error: 'META_ACCESS_TOKEN is not configured in Settings > Secrets.' };
  }

  try {
    const result = await sendWhatsAppCloudMessage(
      {
        phoneNumberId: env['META_WA_PHONE_NUMBER_ID'] ?? undefined,
        to: input.to,
        mode: 'text',
        body: input.body,
      },
      null,
    );

    if (!result.ok) {
      return {
        ok: false,
        error: result.error?.message ?? 'WhatsApp Cloud API send failed.',
      };
    }

    return { ok: true, providerMessageId: result.messageId ?? undefined };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'WhatsApp send failed.' };
  }
}
