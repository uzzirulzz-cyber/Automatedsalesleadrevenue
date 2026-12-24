import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CommunicationState,
} from '../src/types.ts';
import { loadDb, resetDb, saveDb } from '../server/db.ts';
import {
  getCommunicationHistory,
  getCommunicationState,
  getConversation,
  getConversations,
  getDefaultCommunicationState,
  processInboundWebhook,
  resolveProviders,
  sendConversationMessage,
  sendMessage,
} from '../server/communications.ts';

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

const WEBHOOK_SECRET = 'test-app-secret';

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

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ */
/* resolveProviders                                                    */
/* ------------------------------------------------------------------ */

describe('resolveProviders', () => {
  it('reports all four default providers as awaiting configuration when env is empty', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    const providers = await resolveProviders(EMPTY_ENV);

    expect(providers.map((p) => p.id)).toEqual([
      'email-resend',
      'whatsapp-meta',
      'sms-twilio',
      'voice-twilio',
    ]);
    for (const provider of providers) {
      expect(provider.status).toBe('awaiting_configuration');
      expect(provider.configured).toBe(false);
      expect(provider.authenticated).toBe(false);
      expect(provider.approved).toBe(false);
      expect(provider.operational).toBe(false);
      expect(provider.lastError).toMatch(/^Missing required credentials: /);
      expect(provider.lastErrorAt).toEqual(expect.any(String));
    }
    // No credentials → no probes → zero network calls.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('lists the exact missing credentials per provider', async () => {
    stubBoobyTrappedFetch();
    const providers = await resolveProviders(EMPTY_ENV);
    const byId = Object.fromEntries(providers.map((p) => [p.id, p]));

    expect(byId['email-resend'].lastError).toBe('Missing required credentials: RESEND_API_KEY');
    expect(byId['whatsapp-meta'].lastError).toBe('Missing required credentials: META_ACCESS_TOKEN');
    expect(byId['sms-twilio'].lastError).toBe(
      'Missing required credentials: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_MESSAGING_SERVICE_SID',
    );
    expect(byId['voice-twilio'].lastError).toBe(
      'Missing required credentials: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER',
    );
  });

  it('treats whitespace-only credentials as missing', async () => {
    stubBoobyTrappedFetch();
    const providers = await resolveProviders({ RESEND_API_KEY: '   ', META_ACCESS_TOKEN: '\t' });
    const email = providers.find((p) => p.id === 'email-resend')!;
    const whatsapp = providers.find((p) => p.id === 'whatsapp-meta')!;
    expect(email.configured).toBe(false);
    expect(email.lastError).toContain('RESEND_API_KEY');
    expect(whatsapp.configured).toBe(false);
    expect(whatsapp.lastError).toContain('META_ACCESS_TOKEN');
  });

  it('marks the Resend email provider authenticated when the probe succeeds', async () => {
    const fetchMock = stubFetch([{ status: 200, body: { data: [] } }]);
    const providers = await resolveProviders({ RESEND_API_KEY: 're_test_key' });

    const email = providers.find((p) => p.id === 'email-resend')!;
    expect(email.configured).toBe(true);
    expect(email.status).toBe('authenticated');
    expect(email.authenticated).toBe(true);
    expect(email.operational).toBe(true);
    expect(email.lastError).toBeUndefined();
    expect(email.lastErrorAt).toBeUndefined();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/domains');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer re_test_key');
  });

  it('marks the Resend provider failed when the probe returns an API error message', async () => {
    const fetchMock = stubFetch([{ status: 401, body: { message: 'Invalid API key' } }]);
    const providers = await resolveProviders({ RESEND_API_KEY: 're_bad' });

    const email = providers.find((p) => p.id === 'email-resend')!;
    expect(email.configured).toBe(true);
    expect(email.status).toBe('failed');
    expect(email.authenticated).toBe(false);
    expect(email.operational).toBe(false);
    expect(email.lastError).toBe('Invalid API key');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to the HTTP status text when the Resend error body has no message', async () => {
    stubFetch([{ status: 500, body: {} }]);
    const providers = await resolveProviders({ RESEND_API_KEY: 're_x' });
    expect(providers.find((p) => p.id === 'email-resend')!.lastError).toBe('Resend HTTP 500');
  });

  it('reports a network failure from the Resend probe', async () => {
    stubFetch([new Error('ECONNREFUSED')]);
    const providers = await resolveProviders({ RESEND_API_KEY: 're_x' });
    const email = providers.find((p) => p.id === 'email-resend')!;
    expect(email.status).toBe('failed');
    expect(email.lastError).toBe('ECONNREFUSED');
  });

  it('marks the WhatsApp provider authenticated when the Graph probe succeeds', async () => {
    const fetchMock = stubFetch([{ status: 200, body: { id: '1010', name: 'PlayBeat' } }]);
    const providers = await resolveProviders({ META_ACCESS_TOKEN: 'meta_token' });

    const whatsapp = providers.find((p) => p.id === 'whatsapp-meta')!;
    expect(whatsapp.configured).toBe(true);
    expect(whatsapp.status).toBe('authenticated');
    expect(whatsapp.operational).toBe(true);
    expect(whatsapp.lastError).toBeUndefined();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v23.0/me?fields=id,name');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer meta_token');
  });

  it('marks the WhatsApp provider failed with the Graph API error message', async () => {
    stubFetch([{ status: 400, body: { error: { message: 'OAuth token expired' } } }]);
    const providers = await resolveProviders({ META_ACCESS_TOKEN: 'meta_stale' });
    const whatsapp = providers.find((p) => p.id === 'whatsapp-meta')!;
    expect(whatsapp.status).toBe('failed');
    expect(whatsapp.operational).toBe(false);
    expect(whatsapp.lastError).toBe('OAuth token expired');
  });

  it('falls back to the HTTP status when the Graph error body has no message', async () => {
    stubFetch([{ status: 502, body: {} }]);
    const providers = await resolveProviders({ META_ACCESS_TOKEN: 'meta_x' });
    expect(providers.find((p) => p.id === 'whatsapp-meta')!.lastError).toBe('Meta Graph HTTP 502');
  });

  it('reports a network failure from the Meta Graph probe', async () => {
    stubFetch([new Error('DNS lookup failed')]);
    const providers = await resolveProviders({ META_ACCESS_TOKEN: 'meta_x' });
    expect(providers.find((p) => p.id === 'whatsapp-meta')!.lastError).toBe('DNS lookup failed');
  });

  it('flags configured Twilio sms/voice providers as awaiting the channel adapter', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    const twilioEnv = {
      TWILIO_ACCOUNT_SID: 'AC123',
      TWILIO_AUTH_TOKEN: 'tok',
      TWILIO_MESSAGING_SERVICE_SID: 'MG123',
      TWILIO_PHONE_NUMBER: '+15550001111',
    };
    const providers = await resolveProviders(twilioEnv);

    for (const id of ['sms-twilio', 'voice-twilio']) {
      const provider = providers.find((p) => p.id === id)!;
      expect(provider.configured).toBe(true);
      expect(provider.status).toBe('awaiting_configuration');
      expect(provider.authenticated).toBe(false);
      expect(provider.operational).toBe(false);
      expect(provider.lastError).toContain('Provider integration not yet implemented');
      expect(provider.lastError).toContain('Twilio');
    }
    // Twilio has no probe — no network calls at all.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* getDefaultCommunicationState / getCommunicationState                 */
/* ------------------------------------------------------------------ */

describe('getDefaultCommunicationState', () => {
  it('returns four awaiting providers and empty conversations/messages', () => {
    const state = getDefaultCommunicationState();
    expect(state.providers).toHaveLength(4);
    expect(state.providers.map((p) => p.channel)).toEqual(['email', 'whatsapp', 'sms', 'voice']);
    expect(state.conversations).toEqual([]);
    expect(state.messages).toEqual([]);
  });
});

describe('getCommunicationState', () => {
  it('merges persisted conversations/messages with freshly resolved providers', async () => {
    stubBoobyTrappedFetch();
    await seedCommunications((c) => {
      c.conversations.push(makeConversation());
      c.messages.push(makeMessage());
    });

    const state = await getCommunicationState(EMPTY_ENV);
    expect(state.conversations).toHaveLength(1);
    expect(state.messages).toHaveLength(1);
    // Providers are always resolved from defaults, ignoring stored provider rows.
    expect(state.providers).toHaveLength(4);
    expect(state.providers.every((p) => p.status === 'awaiting_configuration')).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* sendMessage                                                         */
/* ------------------------------------------------------------------ */

describe('sendMessage', () => {
  it('fails when the provider id is unknown', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    const result = await sendMessage(
      { channel: 'email', providerId: 'nope', to: 'a@b.com', body: 'hi' },
      EMPTY_ENV,
    );
    expect(result.error).toBe('Communication provider not found.');
    expect(result.message).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to dispatch through a non-operational provider and persists a failed message', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    const result = await sendMessage(
      {
        channel: 'email',
        providerId: 'email-resend',
        to: 'buyer@example.com',
        body: 'Hello',
        leadId: 7,
      },
      EMPTY_ENV,
    );

    expect(result.error).toBe(
      'Provider "Email (Resend)" is not operational (awaiting_configuration). Configure required credentials: RESEND_API_KEY.',
    );
    expect(result.message).toMatchObject({
      status: 'failed',
      channel: 'email',
      direction: 'out',
      to: 'buyer@example.com',
      from: 'business@playbeat.digital',
      leadId: 7,
      conversationId: expect.stringMatching(/^CONV-PENDING-MSG-/),
    });
    expect(result.state.communications.messages[0]).toMatchObject({ status: 'failed' });

    const provider = result.state.communications.providers.find((p) => p.id === 'email-resend')!;
    expect(provider.lastError).toContain('not operational');

    expect(result.state.audits[0]).toMatchObject({
      actor: 'PlayBeat Communications',
      action: 'Failed to send email message to buyer@example.com via Email (Resend)',
      severity: 'warning',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends an email through Resend with the expected URL, headers and payload', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [
        operationalProvider('email-resend', 'email', {
          senderIdentity: 'PlayBeat Digital <business@playbeat.digital>',
        }),
      ];
    });
    const fetchMock = stubFetch([{ status: 200, body: { id: 're_msg_123' } }]);

    const result = await sendMessage(
      {
        channel: 'email',
        providerId: 'email-resend',
        to: 'buyer@example.com',
        subject: 'Quote & <pricing>',
        body: 'Prices & <tags> rise',
        idempotencyKey: 'pb-msg-idem-1',
      },
      { RESEND_API_KEY: 're_live_key' },
    );

    expect(result.error).toBeUndefined();
    expect(result.message).toMatchObject({
      status: 'sent',
      providerMessageId: 're_msg_123',
      subject: 'Quote & <pricing>',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer re_live_key');
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Idempotency-Key']).toBe('pb-msg-idem-1');

    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      from: 'PlayBeat Digital <business@playbeat.digital>',
      to: ['buyer@example.com'],
      subject: 'Quote & <pricing>',
      html: '<p>Prices &amp; &lt;tags&gt; rise</p>',
      text: 'Prices & <tags> rise',
    });

    expect(result.state.audits[0].action).toBe('Sent email message to buyer@example.com via Test (email)');
    // Message is persisted as sent.
    expect(result.state.communications.messages[0]).toMatchObject({
      id: result.message!.id,
      status: 'sent',
      providerMessageId: 're_msg_123',
    });
  });

  it('uses provider sender identity and a "(no subject)" default when omitted', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [
        operationalProvider('email-resend', 'email', { senderIdentity: 'ops@playbeat.digital' }),
      ];
    });
    const fetchMock = stubFetch([{ status: 200, body: { id: 're_2' } }]);

    const result = await sendMessage(
      { channel: 'email', providerId: 'email-resend', to: 'buyer@example.com', body: 'Yo' },
      { RESEND_API_KEY: 're_live_key' },
    );
    expect(result.error).toBeUndefined();
    expect(result.message!.from).toBe('ops@playbeat.digital');
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.from).toBe('ops@playbeat.digital');
    expect(body.subject).toBe('(no subject)');
  });

  it('prefers an explicit from address over the provider sender identity', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [
        operationalProvider('email-resend', 'email', { senderIdentity: 'ops@playbeat.digital' }),
      ];
    });
    const fetchMock = stubFetch([{ status: 200, body: { id: 're_3' } }]);
    await sendMessage(
      {
        channel: 'email',
        providerId: 'email-resend',
        to: 'x@y.com',
        from: 'custom@playbeat.digital',
        body: 'Yo',
      },
      { RESEND_API_KEY: 're_live_key' },
    );
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
    expect(body.from).toBe('custom@playbeat.digital');
  });

  it('surfaces the Resend API error message on a 4xx/5xx response', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('email-resend', 'email')];
    });
    stubFetch([{ status: 422, body: { message: 'Recipient address rejected' } }]);

    const result = await sendMessage(
      { channel: 'email', providerId: 'email-resend', to: 'bad@example.com', body: 'Yo' },
      { RESEND_API_KEY: 're_live_key' },
    );
    expect(result.error).toBe('Recipient address rejected');
    expect(result.message!.status).toBe('failed');
    expect(result.state.communications.providers[0].lastError).toBe('Recipient address rejected');
  });

  it('falls back to the HTTP status when the Resend failure body has no message', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('email-resend', 'email')];
    });
    stubFetch([{ status: 503, body: {} }]);

    const result = await sendMessage(
      { channel: 'email', providerId: 'email-resend', to: 'a@b.com', body: 'Yo' },
      { RESEND_API_KEY: 're_live_key' },
    );
    expect(result.error).toBe('Resend HTTP 503');
  });

  it('catches a Resend network failure', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('email-resend', 'email')];
    });
    stubFetch([new Error('socket hang up')]);

    const result = await sendMessage(
      { channel: 'email', providerId: 'email-resend', to: 'a@b.com', body: 'Yo' },
      { RESEND_API_KEY: 're_live_key' },
    );
    expect(result.error).toBe('socket hang up');
    expect(result.message!.status).toBe('failed');
  });

  it('requires RESEND_API_KEY even when the provider row is operational', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    await seedCommunications((c) => {
      c.providers = [operationalProvider('email-resend', 'email')];
    });
    const result = await sendMessage(
      { channel: 'email', providerId: 'email-resend', to: 'a@b.com', body: 'Yo' },
      EMPTY_ENV,
    );
    expect(result.error).toBe('RESEND_API_KEY is not configured in Settings > Secrets.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a WhatsApp text via the Meta Cloud API and records the provider message id', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta_token');
    vi.stubEnv('META_WA_PHONE_NUMBER_ID', '123456789012');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('whatsapp-meta', 'whatsapp')];
    });
    const fetchMock = stubFetch([
      {
        status: 200,
        body: {
          messaging_product: 'whatsapp',
          contacts: [{ wa_id: '923001234567' }],
          messages: [{ id: 'wamid.OUT1' }],
        },
      },
    ]);

    const result = await sendMessage(
      { channel: 'whatsapp', providerId: 'whatsapp-meta', to: '923001234567', body: 'Hola!' },
      { META_ACCESS_TOKEN: 'meta_token', META_WA_PHONE_NUMBER_ID: '123456789012' },
    );

    expect(result.error).toBeUndefined();
    expect(result.message).toMatchObject({
      status: 'sent',
      providerMessageId: 'wamid.OUT1',
      channel: 'whatsapp',
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://graph.facebook.com/v23.0/123456789012/messages');
    expect(init.method).toBe('POST');
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '923001234567',
      type: 'text',
      text: { preview_url: false, body: 'Hola!' },
    });
  });

  it('surfaces a Meta Graph API send failure', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta_token');
    vi.stubEnv('META_WA_PHONE_NUMBER_ID', '123456789012');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('whatsapp-meta', 'whatsapp')];
    });
    stubFetch([{ status: 400, body: { error: { message: 'Recipient cannot receive messages' } } }]);

    const result = await sendMessage(
      { channel: 'whatsapp', providerId: 'whatsapp-meta', to: '923001234567', body: 'Hola!' },
      { META_ACCESS_TOKEN: 'meta_token', META_WA_PHONE_NUMBER_ID: '123456789012' },
    );
    expect(result.error).toBe('Recipient cannot receive messages');
    expect(result.message!.status).toBe('failed');
  });

  it('fails when the WhatsApp phone number id is missing (thrown by the Cloud adapter)', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta_token');
    const fetchMock = stubBoobyTrappedFetch();
    await seedCommunications((c) => {
      c.providers = [operationalProvider('whatsapp-meta', 'whatsapp')];
    });

    const result = await sendMessage(
      { channel: 'whatsapp', providerId: 'whatsapp-meta', to: '923001234567', body: 'Hola!' },
      { META_ACCESS_TOKEN: 'meta_token' },
    );
    expect(result.error).toBe(
      'Valid numeric WhatsApp Phone Number ID is required (META_WA_PHONE_NUMBER_ID or Cloudflare KV).',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails when the WhatsApp recipient is not a valid E.164 digit string', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta_token');
    vi.stubEnv('META_WA_PHONE_NUMBER_ID', '123456789012');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('whatsapp-meta', 'whatsapp')];
    });
    const fetchMock = stubBoobyTrappedFetch();

    const result = await sendMessage(
      { channel: 'whatsapp', providerId: 'whatsapp-meta', to: 'not-a-phone', body: 'Hola!' },
      { META_ACCESS_TOKEN: 'meta_token', META_WA_PHONE_NUMBER_ID: '123456789012' },
    );
    expect(result.error).toBe(
      'Recipient phone number must contain 7–16 digits with country code (E.164 digits).',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requires META_ACCESS_TOKEN even when the provider row is operational', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    await seedCommunications((c) => {
      c.providers = [operationalProvider('whatsapp-meta', 'whatsapp')];
    });
    const result = await sendMessage(
      { channel: 'whatsapp', providerId: 'whatsapp-meta', to: '923001234567', body: 'Hola!' },
      EMPTY_ENV,
    );
    expect(result.error).toBe('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects sms and voice dispatch as not implemented even for operational providers', async () => {
    const fetchMock = stubBoobyTrappedFetch();
    await seedCommunications((c) => {
      c.providers = [operationalProvider('sms-twilio', 'sms'), operationalProvider('voice-twilio', 'voice')];
    });

    const sms = await sendMessage(
      { channel: 'sms', providerId: 'sms-twilio', to: '+15550001111', body: 'SMS body' },
      EMPTY_ENV,
    );
    expect(sms.error).toContain('not implemented');
    expect(sms.message!.status).toBe('failed');

    const voice = await sendMessage(
      { channel: 'voice', providerId: 'voice-twilio', to: '+15550001111', body: 'Voice body' },
      EMPTY_ENV,
    );
    expect(voice.error).toContain('not implemented');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ */
/* sendConversationMessage                                             */
/* ------------------------------------------------------------------ */

describe('sendConversationMessage', () => {
  it('fails when the conversation does not exist', async () => {
    const result = await sendConversationMessage(
      {
        conversationId: 'CONV-MISSING',
        channel: 'email',
        providerId: 'email-resend',
        to: 'a@b.com',
        body: 'hi',
      },
      EMPTY_ENV,
    );
    expect(result.error).toBe('Conversation not found.');
    expect(result.conversation).toBeUndefined();
  });

  it('fails when the provider id is unknown', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation());
    });
    const result = await sendConversationMessage(
      {
        conversationId: 'CONV-1',
        channel: 'email',
        providerId: 'ghost-provider',
        to: 'a@b.com',
        body: 'hi',
      },
      EMPTY_ENV,
    );
    expect(result.error).toBe('Communication provider not found.');
  });

  it('sends, attaches the message to the conversation and resets unread state', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_live_key');
    await seedCommunications((c) => {
      c.providers = [operationalProvider('email-resend', 'email')];
      c.conversations.push(
        makeConversation({
          id: 'CONV-EMAIL',
          channel: 'email',
          participantPhone: 'buyer@example.com',
          unreadCount: 5,
          status: 'pending',
          leadId: 55,
          customerId: 'cust-55',
        }),
      );
    });
    const fetchMock = stubFetch([{ status: 200, body: { id: 're_conv_1' } }]);

    const result = await sendConversationMessage(
      {
        conversationId: 'CONV-EMAIL',
        channel: 'email',
        providerId: 'email-resend',
        to: 'buyer@example.com',
        body: 'Following up',
      },
      { RESEND_API_KEY: 're_live_key' },
    );

    expect(result.error).toBeUndefined();
    expect(result.conversation).toMatchObject({ id: 'CONV-EMAIL', status: 'open', unreadCount: 0 });
    expect(result.message).toMatchObject({
      status: 'sent',
      conversationId: 'CONV-EMAIL',
      leadId: 55,
      customerId: 'cust-55',
      providerMessageId: 're_conv_1',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Persisted conversation state is refreshed by the outer save.
    const saved = await loadDb();
    expect(saved.communications.conversations[0]).toMatchObject({ status: 'open', unreadCount: 0 });

    // Stale-snapshot fix (security/consistency): sendConversationMessage now
    // re-loads the fresh state after sendMessage persists, so the sent
    // message row SURVIVES the outer save instead of being clobbered.
    expect(saved.communications.messages).toHaveLength(1);
    expect(saved.communications.messages[0]).toMatchObject({
      id: result.message!.id,
      conversationId: 'CONV-EMAIL',
      status: 'sent',
      providerMessageId: 're_conv_1',
    });
  });

  it('propagates dispatch errors without mutating the conversation', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation({ id: 'CONV-STALE', unreadCount: 3 }));
    });
    const result = await sendConversationMessage(
      {
        conversationId: 'CONV-STALE',
        channel: 'email',
        providerId: 'email-resend', // still awaiting_configuration after resetDb
        to: 'buyer@example.com',
        body: 'hi',
      },
      EMPTY_ENV,
    );
    expect(result.error).toContain('not operational');
    expect(result.conversation).toBeUndefined();
    expect(result.message).toBeUndefined();
    // Conversation untouched on disk.
    const saved = await loadDb();
    expect(saved.communications.conversations.find((c) => c.id === 'CONV-STALE')!.unreadCount).toBe(3);
  });
});

/* ------------------------------------------------------------------ */
/* processInboundWebhook                                               */
/* ------------------------------------------------------------------ */

describe('processInboundWebhook', () => {
  it('fails when the provider id is unknown', async () => {
    // Signature verification runs BEFORE provider lookup, so even this test
    // must present a valid HMAC over its raw body.
    const result = await processInboundWebhook(
      signedWebhookInput('ghost-provider', waInboundPayload()),
      webhookEnv(),
    );
    expect(result.error).toBe('Communication provider not found.');
    expect(result.message).toBeUndefined();
  });

  it('rejects webhooks for providers without an inbound adapter (email)', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('email-resend', waInboundPayload()),
      webhookEnv(),
    );
    expect(result.error).toBe('Inbound webhooks are not implemented for provider "Email (Resend)".');
  });

  it('rejects an empty payload', async () => {
    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', undefined), webhookEnv());
    expect(result.error).toBe('Empty WhatsApp webhook payload.');
  });

  it('rejects a payload with no entry array', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', { object: 'x' }),
      webhookEnv(),
    );
    expect(result.error).toBe('Invalid WhatsApp webhook payload: missing entry.');
  });

  it('rejects a payload with an empty entry array', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', { entry: [] }),
      webhookEnv(),
    );
    expect(result.error).toBe('Invalid WhatsApp webhook payload: missing entry.');
  });

  it('rejects a payload with no changes', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', { entry: [{ id: 'e1' }] }),
      webhookEnv(),
    );
    expect(result.error).toBe('Invalid WhatsApp webhook payload: missing changes.');
  });

  it('rejects a payload with no value object', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', { entry: [{ changes: [{}] }] }),
      webhookEnv(),
    );
    expect(result.error).toBe('Invalid WhatsApp webhook payload: missing value.');
  });

  it('acknowledges non-message webhook events (status pings) and audits them', async () => {
    const body = waInboundPayload();
    (body.entry[0] as Record<string, unknown>)['changes'] = [
      { field: 'message_status', value: { statuses: [] } },
    ];

    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(result.error).toBeUndefined();
    expect(result.message).toBeUndefined();
    expect(result.conversation).toBeUndefined();
    expect(result.state.audits[0]).toMatchObject({
      actor: 'WhatsApp Webhook',
      action: 'Received non-message WhatsApp webhook event.',
    });
  });

  it('rejects a message event without a sender', async () => {
    const body = waInboundPayload();
    const entry = body.entry[0] as Record<string, unknown>;
    const change = (entry.changes as Array<Record<string, unknown>>)[0];
    const value = change.value as Record<string, unknown>;
    (value.messages as Array<Record<string, unknown>>)[0]['from'] = '';

    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(result.error).toBe('WhatsApp message missing sender or body.');
  });

  it('rejects a message event without a text body', async () => {
    const body = waInboundPayload();
    const entry = body.entry[0] as Record<string, unknown>;
    const change = (entry.changes as Array<Record<string, unknown>>)[0];
    const value = change.value as Record<string, unknown>;
    (value.messages as Array<Record<string, unknown>>)[0]['text'] = null;

    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(result.error).toBe('WhatsApp message missing sender or body.');
  });

  it('persists a valid inbound message in a brand-new conversation', async () => {
    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', waInboundPayload()),
      webhookEnv({ META_WA_PHONE_NUMBER_ID: '123456789012' }),
    );

    expect(result.error).toBeUndefined();
    expect(result.message).toMatchObject({
      channel: 'whatsapp',
      direction: 'in',
      from: '923001234567',
      to: '123456789012', // provider.senderIdentity fallback → env META_WA_PHONE_NUMBER_ID
      body: 'Hello from WhatsApp',
      status: 'delivered',
      providerMessageId: 'wamid.TEST1',
      timestamp: NOW_SECONDS,
    });
    expect(result.conversation).toMatchObject({
      channel: 'whatsapp',
      participantName: '923001234567',
      participantPhone: '923001234567',
      unreadCount: 1,
      status: 'open',
      lastMessageAt: NOW_SECONDS,
    });
    expect(result.conversation!.id).toMatch(/^CONV-/);
    expect(result.message!.conversationId).toBe(result.conversation!.id);

    // Persisted to the workspace db.
    const saved = await loadDb();
    expect(saved.communications.conversations).toHaveLength(1);
    expect(saved.communications.messages).toHaveLength(1);
    expect(saved.audits[0]).toMatchObject({
      actor: 'WhatsApp Webhook',
      action: 'Received inbound WhatsApp message from 923001234567',
      severity: 'info',
    });
  });

  it('is idempotent for duplicate Meta message ids', async () => {
    const env = webhookEnv();
    const first = await processInboundWebhook(signedWebhookInput('whatsapp-meta', waInboundPayload()), env);
    expect(first.error).toBeUndefined();
    expect(first.message).toBeDefined();

    const second = await processInboundWebhook(signedWebhookInput('whatsapp-meta', waInboundPayload()), env);
    expect(second.error).toBeUndefined();
    expect(second.message).toBeUndefined();
    expect(second.conversation).toBeUndefined();

    const saved = await loadDb();
    expect(saved.communications.messages).toHaveLength(1);
    expect(saved.communications.conversations).toHaveLength(1);
  });

  it('increments unread state on an existing conversation for the same phone', async () => {
    await seedCommunications((c) => {
      c.conversations.push(
        makeConversation({
          participantPhone: '923001234567',
          participantName: '923001234567',
          unreadCount: 2,
        }),
      );
    });

    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', waInboundPayload()),
      webhookEnv(),
    );

    expect(result.error).toBeUndefined();
    expect(result.conversation!.id).toBe('CONV-1');
    expect(result.conversation!.unreadCount).toBe(3);
    expect(result.conversation!.lastMessageAt).toBe(NOW_SECONDS);
    const saved = await loadDb();
    expect(saved.communications.conversations).toHaveLength(1);
    expect(saved.communications.messages).toHaveLength(1);
  });

  it('falls back to a generated id and nowStamp when the event omits them', async () => {
    const body = waInboundPayload();
    const entry = body.entry[0] as Record<string, unknown>;
    const change = (entry.changes as Array<Record<string, unknown>>)[0];
    const value = change.value as Record<string, unknown>;
    (value.messages as Array<Record<string, unknown>>)[0]['id'] = undefined;
    (value.messages as Array<Record<string, unknown>>)[0]['timestamp'] = undefined;

    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(result.error).toBeUndefined();
    expect(result.message!.providerMessageId).toMatch(/^wa-\d+$/);
    expect(result.message!.timestamp).toEqual(expect.any(String));
  });

  // Fail-closed signature verification (security fix): every inbound webhook
  // must present a valid x-hub-signature-256 HMAC over its raw body, keyed by
  // META_APP_SECRET. These tests pin the SECURE behavior.
  it('rejects webhooks when META_APP_SECRET is not configured (fail closed)', async () => {
    const raw = JSON.stringify(waInboundPayload());
    const result = await processInboundWebhook(
      {
        providerId: 'whatsapp-meta',
        body: waInboundPayload(),
        signature: signBody(raw), // even a valid signature cannot help
        rawBody: raw,
      },
      EMPTY_ENV,
    );
    expect(result.error).toBe(
      'Webhook rejected: META_APP_SECRET is not configured for signature verification.',
    );
    expect(result.message).toBeUndefined();
    // Fail closed: nothing was persisted.
    const saved = await loadDb();
    expect(saved.communications.messages).toEqual([]);
    expect(saved.communications.conversations).toEqual([]);
  });

  it('rejects webhooks when the x-hub-signature-256 header is missing', async () => {
    const result = await processInboundWebhook(
      { providerId: 'whatsapp-meta', body: waInboundPayload() },
      webhookEnv(),
    );
    expect(result.error).toBe('Webhook rejected: missing x-hub-signature-256 signature header.');
    expect(result.message).toBeUndefined();
    expect(result.conversation).toBeUndefined();
  });

  it('rejects webhooks with an invalid signature', async () => {
    const raw = JSON.stringify(waInboundPayload());
    const result = await processInboundWebhook(
      {
        providerId: 'whatsapp-meta',
        body: waInboundPayload(),
        signature: 'sha256=' + '0'.repeat(64), // forged, wrong on purpose
        rawBody: raw,
      },
      webhookEnv(),
    );
    expect(result.error).toBe('Webhook rejected: invalid webhook signature.');
    expect(result.message).toBeUndefined();
    const saved = await loadDb();
    expect(saved.communications.messages).toEqual([]);
    expect(saved.communications.conversations).toEqual([]);
  });

  it('rejects a signature computed over bytes that differ from the raw body', async () => {
    const result = await processInboundWebhook(
      { ...signedWebhookInput('whatsapp-meta', waInboundPayload()), rawBody: '{"tampered":true}' },
      webhookEnv(),
    );
    expect(result.error).toBe('Webhook rejected: invalid webhook signature.');
  });

  it('accepts a webhook with a correctly-computed HMAC signature over the exact raw body', async () => {
    const raw = JSON.stringify(waInboundPayload());
    const result = await processInboundWebhook(
      {
        providerId: 'whatsapp-meta',
        body: JSON.parse(raw),
        signature: signBody(raw),
        rawBody: raw,
      },
      webhookEnv({ META_WA_PHONE_NUMBER_ID: '123456789012' }),
    );
    expect(result.error).toBeUndefined();
    expect(result.message).toBeDefined();
    expect(result.message!.providerMessageId).toBe('wamid.TEST1');
    expect(result.conversation!.participantPhone).toBe('923001234567');
  });
});

/* ------------------------------------------------------------------ */
/* getConversations / getConversation                                  */
/* ------------------------------------------------------------------ */

describe('getConversations', () => {
  it('returns the persisted communications state', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation());
      c.messages.push(makeMessage());
    });
    const communications = await getConversations();
    expect(communications.conversations).toHaveLength(1);
    expect(communications.messages).toHaveLength(1);
    expect(communications.providers.map((p) => p.id)).toContain('email-resend');
  });
});

describe('getConversation', () => {
  it('returns an error for an unknown conversation', async () => {
    const result = await getConversation('CONV-MISSING');
    expect(result.error).toBe('Conversation not found.');
    expect(result.conversation).toBeUndefined();
    expect(result.messages).toEqual([]);
  });

  it('resets unread state and returns messages sorted by timestamp', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation({ unreadCount: 4 }));
      c.messages.push(
        makeMessage({ id: 'MSG-B', timestamp: '2025-01-03 10:00', body: 'later' }),
        makeMessage({ id: 'MSG-A', timestamp: '2025-01-01 08:00', body: 'earlier' }),
      );
    });

    const result = await getConversation('CONV-1');
    expect(result.error).toBeUndefined();
    expect(result.conversation!.unreadCount).toBe(0);
    expect(result.messages.map((m) => m.id)).toEqual(['MSG-A', 'MSG-B']);

    // Unread reset persisted.
    const saved = await loadDb();
    expect(saved.communications.conversations[0].unreadCount).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* getCommunicationHistory                                             */
/* ------------------------------------------------------------------ */

describe('getCommunicationHistory', () => {
  beforeEach(async () => {
    await seedCommunications((c) => {
      c.conversations.push(
        makeConversation({ id: 'CONV-LEAD', channel: 'email' }),
        makeConversation({ id: 'CONV-CUST', channel: 'whatsapp', participantPhone: '+15550001111' }),
        makeConversation({ id: 'CONV-1', channel: 'email' }),
      );
      c.messages.push(
        makeMessage({ id: 'MSG-LEAD', conversationId: 'CONV-LEAD', leadId: 7 }),
        makeMessage({ id: 'MSG-CUST', conversationId: 'CONV-CUST', customerId: '42', leadId: undefined }),
        makeMessage({ id: 'MSG-OTHER', conversationId: 'CONV-1', leadId: 99, customerId: '42' }),
      );
    });
  });

  it('filters lead history by leadId and only keeps referenced conversations', async () => {
    const history = await getCommunicationHistory('lead', 7);
    expect(history.messages.map((m) => m.id)).toEqual(['MSG-LEAD']);
    expect(history.conversations.map((c) => c.id)).toEqual(['CONV-LEAD']);
    expect(history.providers).toHaveLength(4);
  });

  it('filters customer history by customerId with string coercion of the entity id', async () => {
    const byString = await getCommunicationHistory('customer', '42');
    expect(byString.messages.map((m) => m.id)).toEqual(['MSG-CUST', 'MSG-OTHER']);
    expect(byString.conversations.map((c) => c.id)).toEqual(['CONV-CUST', 'CONV-1']);

    // A numeric entity id matches a string customerId ('42').
    const byNumber = await getCommunicationHistory('customer', 42);
    expect(byNumber.messages).toHaveLength(2);
  });

  it('ignores lead-scoped messages when querying customer history and vice versa', async () => {
    const leadHistory = await getCommunicationHistory('lead', 7);
    expect(leadHistory.messages.some((m) => m.customerId === '42' && m.leadId === undefined)).toBe(false);

    const customerHistory = await getCommunicationHistory('customer', '7');
    expect(customerHistory.messages).toEqual([]);
    expect(customerHistory.conversations).toEqual([]);
  });

  it('returns empty history for an entity with no messages', async () => {
    const history = await getCommunicationHistory('lead', 12345);
    expect(history.messages).toEqual([]);
    expect(history.conversations).toEqual([]);
  });
});

/* ------------------------------------------------------------------ */
/* Meta webhook replay window (audit blocker B5)                       */
/* ------------------------------------------------------------------ */

describe('processInboundWebhook — replay window', () => {
  it('rejects a message whose timestamp is older than the replay window', async () => {
    const staleSeconds = String(Math.floor(Date.now() / 1000) - 60 * 60); // 1h old
    const body = waInboundPayload();
    const entry = body.entry[0] as Record<string, unknown>;
    const change = (entry.changes as Array<Record<string, unknown>>)[0];
    const value = change.value as Record<string, unknown>;
    (value.messages as Array<Record<string, unknown>>)[0]['timestamp'] = staleSeconds;
    (value.messages as Array<Record<string, unknown>>)[0]['id'] = 'wamid.STALE';

    const result = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(result.error).toBe('Webhook rejected: message timestamp outside the replay window.');
    expect(result.message).toBeUndefined();
  });

  it('accepts a message just inside a widened replay window', async () => {
    const twoHoursAgo = String(Math.floor(Date.now() / 1000) - 2 * 60 * 60);
    const body = waInboundPayload();
    const entry = body.entry[0] as Record<string, unknown>;
    const change = (entry.changes as Array<Record<string, unknown>>)[0];
    const value = change.value as Record<string, unknown>;
    (value.messages as Array<Record<string, unknown>>)[0]['timestamp'] = twoHoursAgo;
    (value.messages as Array<Record<string, unknown>>)[0]['id'] = 'wamid.WIDE';

    const result = await processInboundWebhook(
      signedWebhookInput('whatsapp-meta', body),
      webhookEnv({ META_WEBHOOK_REPLAY_WINDOW_MINUTES: '180' }),
    );
    expect(result.error).toBeUndefined();
    expect(result.message?.providerMessageId).toBe('wamid.WIDE');
  });

  it('still deduplicates identical message ids (second line of defense)', async () => {
    const body = waInboundPayload();
    const first = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(first.message).toBeDefined();
    const second = await processInboundWebhook(signedWebhookInput('whatsapp-meta', body), webhookEnv());
    expect(second.error).toBeUndefined();
    expect(second.message).toBeUndefined(); // duplicate: no new message persisted
  });
});
