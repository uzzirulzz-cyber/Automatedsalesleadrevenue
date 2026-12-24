import crypto from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import type {
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CommunicationState,
} from '../../src/types.ts';
import { loadDb, resetDb, saveDb } from '../../server/db.ts';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const EMPTY_ENV: Record<string, string | undefined> = {};

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

/** Stub global fetch with a sequence of canned responses (or thrown errors). */
function stubFetch(canned: Array<{ status: number; body: unknown } | Error>) {
  const mock = vi.fn(async (_input?: unknown, _init?: unknown) => {
    const next = canned[Math.min(mock.mock.calls.length, canned.length - 1)];
    if (next instanceof Error) throw next;
    return jsonResponse(next.status, next.body);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** A fetch stub that must never be hit — proves an operation is fully offline. */
function stubBoobyTrappedFetch() {
  const mock = vi.fn(async () => {
    throw new Error('UNEXPECTED NETWORK CALL');
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function operationalProvider(
  id: string,
  channel: CommunicationChannel,
  overrides: Partial<CommunicationProvider> = {},
): CommunicationProvider {
  return {
    id,
    name: `Test (${channel})`,
    channel,
    provider: 'TestVendor',
    status: 'authenticated',
    configured: true,
    authenticated: true,
    approved: true,
    operational: true,
    senderIdentity: undefined,
    webhookUrl: undefined,
    lastSuccessfulSync: undefined,
    lastError: undefined,
    lastErrorAt: undefined,
    requires: [],
    ...overrides,
  };
}

function makeConversation(overrides: Partial<CommunicationConversation> = {}): CommunicationConversation {
  return {
    id: 'CONV-1',
    channel: 'whatsapp',
    participantName: '+923001234567',
    participantPhone: '+923001234567',
    subject: undefined,
    lastMessageAt: '2025-01-01 09:00',
    unreadCount: 2,
    status: 'open',
    assignedTo: undefined,
    leadId: undefined,
    customerId: undefined,
    ...overrides,
  };
}

function makeMessage(overrides: Partial<CommunicationMessage> = {}): CommunicationMessage {
  return {
    id: 'MSG-SEED-1',
    conversationId: 'CONV-1',
    channel: 'whatsapp',
    direction: 'in',
    from: '+923001234567',
    to: '123456789012',
    body: 'seed message',
    status: 'delivered',
    providerMessageId: 'wamid.SEED',
    timestamp: '2025-01-01 09:00',
    leadId: undefined,
    customerId: undefined,
    ...overrides,
  };
}

/** Seed the isolated workspace db with a patched communications slice. */
async function seedCommunications(patch: (communications: CommunicationState) => void) {
  const state = await loadDb();
  patch(state.communications);
  await saveDb(state);
}

// Fresh epoch-seconds timestamp so payloads stay inside the webhook replay window.
const NOW_SECONDS = String(Math.floor(Date.now() / 1000));

function waInboundPayload(overrides: Record<string, unknown> = {}) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'entry-1',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              messages: [
                {
                  from: '923001234567',
                  id: 'wamid.TEST1',
                  timestamp: NOW_SECONDS,
                  type: 'text',
                  text: { body: 'Hello from WhatsApp' },
                },
              ],
            },
          },
        ],
      },
    ],
    ...overrides,
  };
}

const WEBHOOK_SECRET = crypto.randomBytes(24).toString('hex');

/** HMAC-SHA256 `x-hub-signature-256` value over the exact raw body bytes,
 *  keyed by the stubbed META_APP_SECRET (mirrors the server's own helper). */
function signBody(raw: string) {
  return 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw, 'utf8').digest('hex');
}

/** Stub META_APP_SECRET (plus extras) and return the env object
 *  processInboundWebhook expects for a verified webhook call. */
function webhookEnv(extra: Record<string, string | undefined> = {}) {
  vi.stubEnv('META_APP_SECRET', WEBHOOK_SECRET);
  for (const [key, value] of Object.entries(extra)) vi.stubEnv(key, value);
  return { META_APP_SECRET: WEBHOOK_SECRET, ...extra };
}

/** Build a processInboundWebhook input whose signature is computed over the
 *  exact rawBody passed alongside it (what a verified HTTP caller presents). */
function signedWebhookInput(providerId: string, body: unknown) {
  const raw = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  return { providerId, body, signature: signBody(raw), rawBody: raw };
}

/* ------------------------------------------------------------------ */
/* Test lifecycle                                                      */
/* ------------------------------------------------------------------ */

/** Register the file-level db reset / stub teardown hooks (from the original
 *  monolithic test file's top-level beforeEach/afterEach). */
export function registerTestLifecycle() {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
}

export {
  EMPTY_ENV,
  makeConversation,
  makeMessage,
  NOW_SECONDS,
  operationalProvider,
  seedCommunications,
  signBody,
  signedWebhookInput,
  stubBoobyTrappedFetch,
  stubFetch,
  waInboundPayload,
  webhookEnv,
};
