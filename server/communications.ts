import crypto from 'node:crypto';
import type {
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CommunicationState,
  EcosystemState,
} from '../src/types.ts';
import { appendAudit, loadDb, nowStamp, saveDb } from './db.ts';
import { sendWhatsAppCloudMessage } from './meta.ts';

const RESEND_API_BASE = 'https://api.resend.com';

const DEFAULT_PROVIDER_IDS = {
  email: 'email-resend',
  whatsapp: 'whatsapp-meta',
  sms: 'sms-twilio',
  voice: 'voice-twilio',
} as const;

function sha256Hmac(secret: string, payload: string): string {
  return crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
}

function newMessageId(): string {
  return `MSG-${Date.now().toString().slice(-6)}-${crypto.randomBytes(3).toString('hex')}`;
}

function newConversationId(): string {
  return `CONV-${Date.now().toString().slice(-6)}-${crypto.randomBytes(3).toString('hex')}`;
}

function defaultProviders(): CommunicationProvider[] {
  return [
    {
      id: DEFAULT_PROVIDER_IDS.email,
      name: 'Email (Resend)',
      channel: 'email',
      provider: 'Resend',
      status: 'awaiting_configuration',
      configured: false,
      authenticated: false,
      approved: false,
      operational: false,
      senderIdentity: 'business@playbeat.digital',
      webhookUrl: undefined,
      lastSuccessfulSync: undefined,
      lastError: undefined,
      lastErrorAt: undefined,
      requires: ['RESEND_API_KEY'],
    },
    {
      id: DEFAULT_PROVIDER_IDS.whatsapp,
      name: 'WhatsApp (Meta Cloud API)',
      channel: 'whatsapp',
      provider: 'Meta WhatsApp Cloud API',
      status: 'awaiting_configuration',
      configured: false,
      authenticated: false,
      approved: false,
      operational: false,
      senderIdentity: undefined,
      webhookUrl: undefined,
      lastSuccessfulSync: undefined,
      lastError: undefined,
      lastErrorAt: undefined,
      requires: ['META_ACCESS_TOKEN'],
    },
    {
      id: DEFAULT_PROVIDER_IDS.sms,
      name: 'SMS (Twilio)',
      channel: 'sms',
      provider: 'Twilio',
      status: 'awaiting_configuration',
      configured: false,
      authenticated: false,
      approved: false,
      operational: false,
      senderIdentity: undefined,
      webhookUrl: undefined,
      lastSuccessfulSync: undefined,
      lastError: undefined,
      lastErrorAt: undefined,
      requires: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_MESSAGING_SERVICE_SID'],
    },
    {
      id: DEFAULT_PROVIDER_IDS.voice,
      name: 'Voice (Twilio)',
      channel: 'voice',
      provider: 'Twilio',
      status: 'awaiting_configuration',
      configured: false,
      authenticated: false,
      approved: false,
      operational: false,
      senderIdentity: undefined,
      webhookUrl: undefined,
      lastSuccessfulSync: undefined,
      lastError: undefined,
      lastErrorAt: undefined,
      requires: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'],
    },
  ];
}

function envTruthy(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

async function probeResend(apiKey: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch(`${RESEND_API_BASE}/domains`, {
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json' },
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: typeof body?.message === 'string' ? body.message : `Resend HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'Unable to reach Resend API.' };
  }
}

async function probeMeta(accessToken: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const res = await fetch('https://graph.facebook.com/v23.0/me?fields=id,name', {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    });
    if (res.ok) return { ok: true };
    const body = await res.json().catch(() => ({}));
    return {
      ok: false,
      error: typeof body?.error?.message === 'string' ? body.error.message : `Meta Graph HTTP ${res.status}`,
    };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'Unable to reach Meta Graph API.' };
  }
}

async function resolveProviderStatus(
  provider: CommunicationProvider,
  env: Record<string, string | undefined>,
): Promise<CommunicationProvider> {
  const missing = provider.requires.filter((key) => !envTruthy(env[key]));

  const updated: CommunicationProvider = { ...provider };
  if (missing.length > 0) {
    updated.status = 'awaiting_configuration';
    updated.configured = false;
    updated.authenticated = false;
    updated.approved = false;
    updated.operational = false;
    updated.lastError = `Missing required credentials: ${missing.join(', ')}`;
    updated.lastErrorAt = nowStamp();
    return updated;
  }

  updated.configured = true;

  switch (provider.channel) {
    case 'email': {
      const result = await probeResend(env['RESEND_API_KEY'] ?? '');
      if (result.ok) {
        updated.status = 'authenticated';
        updated.authenticated = true;
        updated.operational = true;
        updated.lastError = undefined;
        updated.lastErrorAt = undefined;
      } else {
        updated.status = 'failed';
        updated.authenticated = false;
        updated.operational = false;
        updated.lastError = result.error ?? 'Resend provider check failed.';
        updated.lastErrorAt = nowStamp();
      }
      return updated;
    }
    case 'whatsapp': {
      const result = await probeMeta(env['META_ACCESS_TOKEN'] ?? '');
      if (result.ok) {
        updated.status = 'authenticated';
        updated.authenticated = true;
        updated.operational = true;
        updated.lastError = undefined;
        updated.lastErrorAt = undefined;
      } else {
        updated.status = 'failed';
        updated.authenticated = false;
        updated.operational = false;
        updated.lastError = result.error ?? 'Meta WhatsApp provider check failed.';
        updated.lastErrorAt = nowStamp();
      }
      return updated;
    }
    case 'sms':
    case 'voice': {
      updated.status = 'awaiting_configuration';
      updated.configured = true;
      updated.authenticated = false;
      updated.approved = false;
      updated.operational = false;
      updated.lastError =
        'Provider integration not yet implemented. Configure Twilio credentials and implement the channel adapter.';
      updated.lastErrorAt = nowStamp();
      return updated;
    }
  }
  return updated;
}

export async function resolveProviders(
  env: Record<string, string | undefined>,
): Promise<CommunicationProvider[]> {
  const providers = defaultProviders();
  return Promise.all(providers.map((provider) => resolveProviderStatus(provider, env)));
}

export function getDefaultCommunicationState(): CommunicationState {
  return {
    providers: defaultProviders(),
    conversations: [],
    messages: [],
  };
}

export async function getCommunicationState(
  env: Record<string, string | undefined>,
): Promise<CommunicationState> {
  const state = await loadDb();
  const providers = await resolveProviders(env);
  return { ...state.communications, providers };
}

interface SendMessageInput {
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

interface SendMessageResult {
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

  const message: CommunicationMessage = {
    id: messageId,
    conversationId: `CONV-PENDING-${messageId}`,
    channel: input.channel,
    direction: 'out',
    from: input.from ?? provider.senderIdentity ?? 'PlayBeat Digital',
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
        sendResult = await sendResendEmail(input, provider, env, idempotencyKey);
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
    `${sendResult.ok ? 'Sent' : 'Failed to send'} ${provider.channel} message to ${input.to} via ${provider.name}`,
    sendResult.ok ? 'info' : 'warning',
  );

  const saved = await saveDb(state);
  return { state: saved, message, error: sendResult.ok ? undefined : sendResult.error };
}

async function sendResendEmail(
  input: SendMessageInput,
  provider: CommunicationProvider,
  env: Record<string, string | undefined>,
  idempotencyKey: string,
): Promise<{ ok: boolean; providerMessageId?: string; error?: string }> {
  const apiKey = env['RESEND_API_KEY'];
  if (!apiKey) {
    return { ok: false, error: 'RESEND_API_KEY is not configured in Settings > Secrets.' };
  }

  try {
    const res = await fetch(`${RESEND_API_BASE}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from: input.from ?? provider.senderIdentity ?? 'PlayBeat Digital <business@playbeat.digital>',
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
  const accessToken = env['META_ACCESS_TOKEN'];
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

interface InboundWebhookInput {
  providerId: string;
  body: unknown;
  signature?: string | null;
  /** Exact raw request body bytes. Required for signature verification when
   *  the request arrived over HTTP; direct callers must supply it if a
   *  signature is presented. */
  rawBody?: string | null;
}

interface InboundWebhookResult {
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

/**
 * Fail-closed Meta-style webhook signature verification. Every inbound
 * webhook must present a valid `x-hub-signature-256: sha256=<hex>` HMAC over
 * the raw request body, keyed by META_APP_SECRET. If no secret is configured
 * the webhook is rejected rather than accepted unverified.
 */
function verifyInboundWebhookSignature(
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

export async function getConversations(): Promise<CommunicationState> {
  const state = await loadDb();
  return state.communications;
}

export async function getConversation(conversationId: string): Promise<{
  state: EcosystemState;
  conversation?: CommunicationConversation;
  messages: CommunicationMessage[];
  error?: string;
}> {
  const state = await loadDb();
  const conversation = state.communications.conversations.find((c) => c.id === conversationId);
  if (!conversation) {
    return { state, messages: [], error: 'Conversation not found.' };
  }

  conversation.unreadCount = 0;
  const messages = state.communications.messages
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const saved = await saveDb(state);
  return { state: saved, conversation, messages };
}

interface SendConversationMessageInput {
  conversationId: string;
  channel: CommunicationChannel;
  providerId: string;
  to: string;
  from?: string;
  body: string;
}

export async function sendConversationMessage(
  input: SendConversationMessageInput,
  env: Record<string, string | undefined>,
): Promise<{
  state: EcosystemState;
  conversation?: CommunicationConversation;
  message?: CommunicationMessage;
  error?: string;
}> {
  const state = await loadDb();
  const conversation = state.communications.conversations.find((c) => c.id === input.conversationId);
  if (!conversation) {
    return { state, error: 'Conversation not found.' };
  }

  const provider = state.communications.providers.find((p) => p.id === input.providerId);
  if (!provider) {
    return { state, error: 'Communication provider not found.' };
  }

  const sendResult = await sendMessage(
    {
      channel: input.channel,
      providerId: input.providerId,
      to: input.to,
      from: input.from,
      body: input.body,
      leadId: conversation.leadId,
      customerId: conversation.customerId,
    },
    env,
  );

  if (sendResult.error) {
    return { state, error: sendResult.error };
  }

  const message = sendResult.message;
  if (!message) {
    return { state, error: 'Message send returned no result.' };
  }

  // sendMessage persisted its own state snapshot (including this message);
  // re-load the fresh state before applying conversation updates so the
  // just-persisted message is never clobbered by a stale snapshot.
  const freshState = await loadDb();
  const freshConversation = freshState.communications.conversations.find(
    (c) => c.id === input.conversationId,
  );
  if (!freshConversation) {
    return { state: freshState, error: 'Conversation not found.' };
  }

  message.conversationId = freshConversation.id;
  freshConversation.status = 'open';
  freshConversation.unreadCount = 0;

  const hasMessage = freshState.communications.messages.some((m) => m.id === message.id);
  if (!hasMessage) {
    freshState.communications.messages.unshift(message);
  } else {
    freshState.communications.messages = freshState.communications.messages.map((m) =>
      m.id === message.id ? { ...message } : m,
    );
  }

  const saved = await saveDb(freshState);
  return {
    state: saved,
    conversation: freshConversation,
    message,
  };
}

export async function getCommunicationHistory(
  entityType: 'lead' | 'customer',
  entityId: number | string,
): Promise<CommunicationState> {
  const state = await loadDb();
  const messages = state.communications.messages.filter(
    (m) =>
      (entityType === 'lead' && m.leadId !== undefined && String(m.leadId) === String(entityId)) ||
      (entityType === 'customer' && m.customerId !== undefined && String(m.customerId) === String(entityId)),
  );
  const conversationIds = new Set(messages.map((m) => m.conversationId));
  const conversations = state.communications.conversations.filter((c) => conversationIds.has(c.id));
  return {
    providers: state.communications.providers,
    conversations,
    messages,
  };
}
