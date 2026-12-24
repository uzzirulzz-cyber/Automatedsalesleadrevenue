import crypto from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDb, saveDb } from '../server/db.ts';

/**
 * HTTP-level integration tests for the thin delegating route modules
 * server/routes/communications.ts, meta.ts, polar.ts and ai.ts (status-code
 * mapping, request parsing, audit persistence and exact response shapes).
 *
 * Hermetic by design: every outbound `fetch` is stubbed via vi.stubGlobal
 * behind a URL/method router, every provider credential comes from
 * vi.stubEnv (restored after each test), and DATABASE_URL stays unset.
 * server/ai.ts captures NVIDIA_API_KEY at module scope, so it is installed on
 * process.env BEFORE the dynamic `import('../server.ts')` below (and removed
 * again in afterAll so nothing leaks to sibling test files in this worker).
 * The Express app singleton is created once per file; this file issues ~50
 * /api requests — far below the 300 req / 15 min rate-limit budget.
 * Inbound webhooks are signed: every POST to /api/communications/webhooks/*
 * carries an x-hub-signature-256 HMAC (keyed by the stubbed META_APP_SECRET)
 * computed over the exact JSON bytes sent.
 */

const previousNvidiaKey = process.env.NVIDIA_API_KEY;
process.env.NVIDIA_API_KEY = 'nvidia-route-layer-key';
const { getExpressApp } = await import('../server.ts');

afterAll(() => {
  if (previousNvidiaKey === undefined) delete process.env.NVIDIA_API_KEY;
  else process.env.NVIDIA_API_KEY = previousNvidiaKey;
});

/* ------------------------------------------------------------------ */
/* Fetch stub                                                          */
/* ------------------------------------------------------------------ */

type SimpleReply = { status?: number; body?: unknown; text?: string };
type FetchHandler = (url: string, init: any) => SimpleReply;

function makeRes(reply: SimpleReply) {
  const status = reply.status ?? 200;
  const text =
    reply.text !== undefined
      ? reply.text
      : typeof reply.body === 'string'
        ? reply.body
        : JSON.stringify(reply.body ?? '');
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (typeof reply.body === 'string' ? JSON.parse(reply.body) : (reply.body ?? {})),
    text: async () => text,
  };
}

function installFetch(handler: FetchHandler, override?: (url: string, init: any) => SimpleReply | undefined) {
  const mock = vi.fn(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    return makeRes(override?.(url, init) ?? handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const GRAPH_SYSTEM_USER = '61594692800841';
const WABA_ID = '98765432109876';
const DATASET_ID = '123456789012345';
const WA_PHONE_ID = '555444333222111';
const WEBHOOK_SECRET = 'test-app-secret';

/** HMAC-SHA256 `x-hub-signature-256` value over the exact raw request bytes,
 *  keyed by the stubbed META_APP_SECRET (mirrors the server's helper). */
function signBody(raw: string) {
  return 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw, 'utf8').digest('hex');
}

/** POST a webhook whose signature is computed over the exact JSON bytes sent
 *  (pre-stringified body + explicit Content-Type so the bytes are stable). */
function postSignedWebhook(app: Express, provider: string, raw: string) {
  return request(app)
    .post(`/api/communications/webhooks/${provider}`)
    .set('Content-Type', 'application/json')
    .set('x-hub-signature-256', signBody(raw))
    .send(raw);
}

const masterFetch: FetchHandler = (url, init) => {
  const method = String(init?.method || 'GET');

  // Meta Graph API (graph.facebook.com/v23.0).
  if (url.includes('graph.facebook.com')) {
    if (url.includes('me/permissions')) {
      return {
        body: {
          data: [
            { permission: 'pages_show_list', status: 'granted' },
            { permission: 'business_management', status: 'granted' },
          ],
        },
      };
    }
    if (url.includes('me/accounts')) {
      return {
        body: {
          data: [
            {
              id: '112233445566',
              name: 'Playbeat Digital',
              category: 'Company',
              fan_count: 1200,
              instagram_business_account: {
                id: '998877665544',
                username: 'playbeatdigital0',
                followers_count: 540,
                media_count: 42,
              },
            },
          ],
        },
      };
    }
    if (url.includes('assigned_whatsapp_business_accounts')) {
      return {
        body: {
          data: [
            {
              id: WABA_ID,
              name: 'PlayBeat Digital',
              currency: 'USD',
              account_review_status: 'APPROVED',
              phone_numbers: {
                data: [
                  {
                    id: WA_PHONE_ID,
                    display_phone_number: '+44 7700 900123',
                    verified_name: 'PlayBeat Digital',
                    quality_rating: 'GREEN',
                    code_verification_status: 'VERIFIED',
                  },
                ],
              },
            },
          ],
        },
      };
    }
    if (url.includes('assigned_product_catalogs')) {
      return {
        body: { data: [{ id: '445566778899', name: 'WhatsApp Product Catalog (#1)', product_count: 3 }] },
      };
    }
    if (url.endsWith('/events')) {
      return { body: { events_received: 1, fbtrace_id: 'TRACE-ROUTE-1' } };
    }
    if (url.endsWith('/messages')) {
      return { body: { messages: [{ id: 'wamid.ROUTE1' }], contacts: [{ wa_id: '447700900123' }] } };
    }
    if (url.includes(WABA_ID)) {
      return {
        body: {
          id: WABA_ID,
          name: 'PlayBeat Digital',
          currency: 'USD',
          account_review_status: 'APPROVED',
          phone_numbers: {
            data: [
              {
                id: WA_PHONE_ID,
                display_phone_number: '+44 7700 900123',
                verified_name: 'PlayBeat Digital',
                quality_rating: 'GREEN',
                code_verification_status: 'VERIFIED',
              },
            ],
          },
        },
      };
    }
    if (url.includes(DATASET_ID)) {
      return {
        body: {
          id: DATASET_ID,
          name: 'WhatsApp Marketing Message Event Sharing',
          last_fired_time: '2025-06-01T00:00:00Z',
        },
      };
    }
    if (url.includes(GRAPH_SYSTEM_USER)) {
      return { body: { id: GRAPH_SYSTEM_USER, name: 'PlayBeat System User' } };
    }
    if (url.includes('/me?fields=')) {
      return { body: { id: GRAPH_SYSTEM_USER, name: 'PlayBeat System User' } };
    }
    return { status: 404, body: {} };
  }

  // Resend (email).
  if (url.includes('api.resend.com/domains')) return { body: { data: [] } };
  if (url.includes('api.resend.com/emails')) return { body: { id: 're-route-0001' } };

  // Polar.sh verified gateway (api.polar.sh/v1).
  if (url.includes('api.polar.sh')) {
    if (url.includes('/organizations')) {
      return {
        body: {
          items: [
            {
              id: 'org-uuid-1234',
              name: 'PlayBeat Digital',
              slug: 'playbeat-digital',
              email: 'billing@playbeat.digital',
              status: 'active',
              default_presentment_currency: 'usd',
              created_at: '2025-01-01T00:00:00Z',
              details_submitted_at: '2025-01-02T00:00:00Z',
            },
          ],
        },
      };
    }
    if (method === 'POST' && url.includes('/products')) {
      return {
        body: {
          id: 'prod-route-5678',
          name: 'Route Layer Product',
          description: 'Created by the route test',
          is_recurring: true,
          is_archived: false,
          organization_id: 'org-uuid-1234',
          created_at: '2025-06-01T00:00:00Z',
          prices: [
            {
              id: 'price-route-1',
              amount_type: 'fixed',
              price_amount: 1500,
              price_currency: 'usd',
              recurring_interval: 'month',
            },
          ],
        },
      };
    }
    if (url.includes('/products')) {
      return {
        body: {
          items: [
            {
              id: 'prod-uuid-1234',
              name: 'PlayBeat Complete',
              description: 'Complete ecosystem license',
              is_recurring: false,
              is_archived: false,
              organization_id: 'org-uuid-1234',
              created_at: '2025-05-01T00:00:00Z',
              prices: [{ id: 'price-1', amount_type: 'fixed', price_amount: 500, price_currency: 'usd' }],
            },
          ],
        },
      };
    }
    if (url.includes('/orders')) {
      return {
        body: {
          items: [
            {
              id: 'ord-route-0001',
              total_amount: 500,
              currency: 'usd',
              status: 'confirmed',
              product_id: 'prod-uuid-1234',
              customer: { email: 'buyer@example.org' },
              created_at: '2025-06-01T00:00:00Z',
            },
          ],
        },
      };
    }
    if (method === 'POST' && url.includes('/checkouts')) {
      return {
        body: { id: 'co-route-0001', url: 'https://checkout.polar.example/c/co-route-0001', status: 'open' },
      };
    }
    return { status: 404, body: {} };
  }

  // NVIDIA chat completions (server/ai.ts).
  if (url.includes('integrate.api.nvidia.com')) {
    return { body: { choices: [{ message: { content: '{"summary":"Default insights."}' } }] } };
  }

  return { status: 404, body: {} };
};

/** Stubs only the NVIDIA chat-completions endpoint with the given content. */
function stubNvidia(content: string) {
  installFetch(() => ({ status: 200, body: { choices: [{ message: { content } }] } }));
}

/* ------------------------------------------------------------------ */
/* Suite                                                               */
/* ------------------------------------------------------------------ */

describe('Communications route module (server/routes/communications.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/communications/providers reports awaiting_configuration without credentials', async () => {
    const response = await request(app).get('/api/communications/providers');

    expect(response.status).toBe(200);
    expect(response.body.providers).toHaveLength(4);
    const email = response.body.providers.find((p: any) => p.id === 'email-resend');
    expect(email.status).toBe('awaiting_configuration');
    expect(email.configured).toBe(false);
    expect(email.lastError).toBe('Missing required credentials: RESEND_API_KEY');
  }, 10_000);

  it('GET /api/communications/providers probes configured email/WhatsApp providers', async () => {
    vi.stubEnv('RESEND_API_KEY', 'resend-route-key');
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const response = await request(app).get('/api/communications/providers');

    expect(response.status).toBe(200);
    const email = response.body.providers.find((p: any) => p.id === 'email-resend');
    expect(email.status).toBe('authenticated');
    expect(email.authenticated).toBe(true);
    expect(email.operational).toBe(true);
    expect(email.lastError).toBeUndefined();
    const whatsapp = response.body.providers.find((p: any) => p.id === 'whatsapp-meta');
    expect(whatsapp.status).toBe('authenticated');
    const sms = response.body.providers.find((p: any) => p.id === 'sms-twilio');
    expect(sms.status).toBe('awaiting_configuration');
    expect(sms.lastError).toBe(
      'Missing required credentials: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_MESSAGING_SERVICE_SID',
    );
  }, 10_000);

  it('POST /api/communications/providers/:id/test resolves known and unknown providers', async () => {
    const known = await request(app).post('/api/communications/providers/email-resend/test');
    expect(known.status).toBe(200);
    expect(known.body.provider.id).toBe('email-resend');
    expect(known.body.provider.channel).toBe('email');

    const unknown = await request(app).post('/api/communications/providers/nope/test');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('Communication provider not found.');
  }, 10_000);

  it('POST /api/communications/webhooks/:provider verifies signatures, validates payloads and records inbound WhatsApp', async () => {
    // Fail closed: without META_APP_SECRET every webhook is rejected (400),
    // even one carrying a correctly-computed signature.
    vi.stubEnv('META_APP_SECRET', '');
    const noSecret = await postSignedWebhook(app, 'whatsapp-meta', '{}');
    expect(noSecret.status).toBe(400);
    expect(noSecret.body.error).toBe(
      'Webhook rejected: META_APP_SECRET is not configured for signature verification.',
    );

    // Missing signature header → 400.
    vi.stubEnv('META_APP_SECRET', WEBHOOK_SECRET);
    const unsigned = await request(app)
      .post('/api/communications/webhooks/whatsapp-meta')
      .set('Content-Type', 'application/json')
      .send('{}');
    expect(unsigned.status).toBe(400);
    expect(unsigned.body.error).toBe('Webhook rejected: missing x-hub-signature-256 signature header.');

    // Forged signature over the posted bytes → 400.
    const forged = await request(app)
      .post('/api/communications/webhooks/whatsapp-meta')
      .set('Content-Type', 'application/json')
      .set('x-hub-signature-256', 'sha256=' + '0'.repeat(64))
      .send('{}');
    expect(forged.status).toBe(400);
    expect(forged.body.error).toBe('Webhook rejected: invalid webhook signature.');

    // Signature verification runs BEFORE provider lookup: a correctly-signed
    // request for an unknown provider still 400s with the provider error.
    const unknownProvider = await postSignedWebhook(app, 'unknown-prov', JSON.stringify({}));
    expect(unknownProvider.status).toBe(400);
    expect(unknownProvider.body.error).toBe('Communication provider not found.');

    const invalidPayloadRaw = JSON.stringify({ foo: 1 });
    const invalidPayload = await postSignedWebhook(app, 'whatsapp-meta', invalidPayloadRaw);
    expect(invalidPayload.status).toBe(400);
    expect(invalidPayload.body.error).toBe('Invalid WhatsApp webhook payload: missing entry.');

    const inboundRaw = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                messages: [
                  {
                    from: '447700900555',
                    id: 'wamid.ROUTE-INBOUND-1',
                    timestamp: '2025-06-01T10:00:00Z',
                    text: { body: 'Do you have Steam keys in stock?' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const inbound = await postSignedWebhook(app, 'whatsapp-meta', inboundRaw);

    expect(inbound.status).toBe(200);
    expect(inbound.body.received).toBe(true);
    expect(inbound.body.message).toMatchObject({
      direction: 'in',
      channel: 'whatsapp',
      from: '447700900555',
      body: 'Do you have Steam keys in stock?',
      status: 'delivered',
      providerMessageId: 'wamid.ROUTE-INBOUND-1',
    });
    expect(inbound.body.conversation).toMatchObject({
      channel: 'whatsapp',
      participantPhone: '447700900555',
      status: 'open',
      unreadCount: 1,
    });
  }, 10_000);

  it('GET conversations lists the webhook conversation and 404s on unknown ids', async () => {
    const listed = await request(app).get('/api/communications/conversations');
    expect(listed.status).toBe(200);
    expect(listed.body.conversations).toHaveLength(1);
    const conversationId: string = listed.body.conversations[0].id;

    const fetched = await request(app).get(`/api/communications/conversations/${conversationId}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.conversation.id).toBe(conversationId);
    expect(fetched.body.conversation.unreadCount).toBe(0);
    expect(fetched.body.messages).toHaveLength(1);
    expect(fetched.body.messages[0].direction).toBe('in');

    const missing = await request(app).get('/api/communications/conversations/CONV-DOES-NOT-EXIST');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Conversation not found.');
  }, 10_000);

  it('POST conversations/:id/messages validates input and sends through an operational provider', async () => {
    const listed = await request(app).get('/api/communications/conversations');
    const conversationId: string = listed.body.conversations[0].id;

    const badChannel = await request(app)
      .post(`/api/communications/conversations/${conversationId}/messages`)
      .send({
        conversationId,
        channel: 'fax',
        providerId: 'email-resend',
        to: 'ops@buyer.example',
        body: 'hi',
      });
    expect(badChannel.status).toBe(400);
    expect(badChannel.body.error).toBe('channel must be one of: email, whatsapp, sms, voice.');

    const unknownConversation = await request(app)
      .post('/api/communications/conversations/CONV-NOT-THERE/messages')
      .send({
        conversationId: 'CONV-NOT-THERE',
        channel: 'email',
        providerId: 'email-resend',
        to: 'ops@buyer.example',
        body: 'hi',
      });
    expect(unknownConversation.status).toBe(400);
    expect(unknownConversation.body.error).toBe('Conversation not found.');

    // The persisted provider must be operational for the send to succeed.
    const db = await loadDb();
    const emailProvider = db.communications.providers.find((p) => p.id === 'email-resend')!;
    emailProvider.status = 'authenticated';
    emailProvider.configured = true;
    emailProvider.authenticated = true;
    emailProvider.operational = true;
    await saveDb(db);
    vi.stubEnv('RESEND_API_KEY', 'resend-route-key');

    const sent = await request(app)
      .post(`/api/communications/conversations/${conversationId}/messages`)
      .send({
        conversationId,
        channel: 'email',
        providerId: 'email-resend',
        to: 'ops@buyer.example',
        body: 'Quote attached as discussed.',
      });
    expect(sent.status).toBe(200);
    expect(sent.body.message).toMatchObject({
      channel: 'email',
      direction: 'out',
      status: 'sent',
      to: 'ops@buyer.example',
      providerMessageId: 're-route-0001',
      conversationId,
    });
    expect(sent.body.conversation.id).toBe(conversationId);
    expect(sent.body.conversation.unreadCount).toBe(0);
  }, 10_000);

  it('POST /api/communications/send validates input and sends a tracked email message', async () => {
    vi.stubEnv('RESEND_API_KEY', 'resend-route-key');

    const invalid = await request(app)
      .post('/api/communications/send')
      .send({ channel: 'email', providerId: 'email-resend', body: 'hi' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('to must be a non-empty string of at most 200 characters.');

    const unknownProvider = await request(app)
      .post('/api/communications/send')
      .send({ channel: 'email', providerId: 'nope', to: 'ops@buyer.example', body: 'hi' });
    expect(unknownProvider.status).toBe(400);
    expect(unknownProvider.body.error).toBe('Communication provider not found.');

    const sent = await request(app).post('/api/communications/send').send({
      channel: 'email',
      providerId: 'email-resend',
      to: 'ops@buyer.example',
      subject: 'PlayBeat quote follow-up',
      body: 'Here is the verified quote you requested.',
      leadId: 5,
    });
    expect(sent.status).toBe(200);
    expect(sent.body.message).toMatchObject({
      channel: 'email',
      direction: 'out',
      status: 'sent',
      to: 'ops@buyer.example',
      providerMessageId: 're-route-0001',
      leadId: 5,
    });
    expect(sent.body.state.audits[0].actor).toBe('PlayBeat Communications');
    expect(sent.body.state.audits[0].action).toContain(
      'Sent email message to ops@buyer.example via Email (Resend)',
    );
  }, 10_000);

  it('GET /api/communications/messages filters by channel and direction', async () => {
    const all = await request(app).get('/api/communications/messages');
    expect(all.status).toBe(200);
    expect(all.body.messages.length).toBeGreaterThanOrEqual(2);
    expect(all.body.messages.some((m: any) => m.direction === 'in')).toBe(true);
    expect(all.body.messages.some((m: any) => m.direction === 'out')).toBe(true);

    const whatsappOnly = await request(app).get('/api/communications/messages?channel=whatsapp');
    expect(whatsappOnly.body.messages).toHaveLength(1);
    expect(whatsappOnly.body.messages[0].channel).toBe('whatsapp');
    expect(whatsappOnly.body.messages[0].direction).toBe('in');

    const inboundOnly = await request(app).get('/api/communications/messages?direction=in');
    expect(inboundOnly.body.messages).toHaveLength(1);
    expect(inboundOnly.body.messages[0].direction).toBe('in');

    const emailOnly = await request(app).get('/api/communications/messages?channel=email');
    expect(emailOnly.body.messages.every((m: any) => m.channel === 'email')).toBe(true);
    expect(emailOnly.body.messages.length).toBeGreaterThanOrEqual(1);
  }, 10_000);

  it('GET /api/communications/history/:entityType/:entityId filters by entity and 400s on bad type', async () => {
    vi.stubEnv('RESEND_API_KEY', 'resend-route-key');
    // Customer history matches the string path param against customerId.
    const customerMessage = await request(app).post('/api/communications/send').send({
      channel: 'email',
      providerId: 'email-resend',
      to: 'ops@buyer.example',
      body: 'Customer copy of the verified quote.',
      customerId: 'cust-route-9',
    });
    expect(customerMessage.status).toBe(200);
    expect(customerMessage.body.message.customerId).toBe('cust-route-9');

    const customerHistory = await request(app).get('/api/communications/history/customer/cust-route-9');
    expect(customerHistory.status).toBe(200);
    expect(customerHistory.body.messages).toHaveLength(1);
    expect(customerHistory.body.messages[0].customerId).toBe('cust-route-9');
    expect(customerHistory.body.messages[0].providerMessageId).toBe('re-route-0001');
    expect(customerHistory.body.conversations).toEqual([]);

    const leadHistory = await request(app).get('/api/communications/history/lead/5');
    expect(leadHistory.status).toBe(200);
    // String()-coercion fix: the numeric leadId 5 message now matches the
    // string '5' path param instead of being silently dropped.
    expect(leadHistory.body.messages).toHaveLength(1);
    expect(leadHistory.body.messages[0].leadId).toBe(5);
    expect(leadHistory.body.messages[0].providerMessageId).toBe('re-route-0001');

    const badType = await request(app).get('/api/communications/history/vendor/5');
    expect(badType.status).toBe(400);
    expect(badType.body.error).toBe('entityType must be lead or customer.');
  }, 10_000);
});

describe('Meta route module (server/routes/meta.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/meta/overview returns the unconfigured shape without META_ACCESS_TOKEN', async () => {
    const response = await request(app).get('/api/meta/overview');

    expect(response.status).toBe(200);
    expect(response.body.tokenConfigured).toBe(false);
    expect(response.body.tokenHashPrefix).toBeNull();
    expect(response.body.graphStatus).toBe('unconfigured');
    expect(response.body.graphError).toBeNull();
    expect(response.body.systemUser).toMatchObject({
      id: '61594692800841',
      name: 'Admin',
      verifiedLive: false,
    });
    expect(response.body.configuredIds.source).toBe('Pending Server Env / KV IDs');
    expect(response.body.declaredPortfolioAssets.length).toBeGreaterThan(10);
    expect(response.body.verifiedPages).toEqual([]);
  }, 10_000);

  it('GET /api/meta/overview verifies the stubbed Graph portfolio', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');
    vi.stubEnv('META_WABA_ID', WABA_ID);
    vi.stubEnv('META_WA_PHONE_NUMBER_ID', WA_PHONE_ID);
    vi.stubEnv('META_DATASET_ID', DATASET_ID);

    const response = await request(app).get('/api/meta/overview');

    expect(response.status).toBe(200);
    expect(response.body.tokenConfigured).toBe(true);
    expect(response.body.tokenHashPrefix).toMatch(/^sha256:[0-9a-f]{12}…$/);
    expect(response.body.graphStatus).toBe('verified');
    expect(response.body.systemUser).toMatchObject({
      id: GRAPH_SYSTEM_USER,
      verifiedLive: true,
      liveName: 'PlayBeat System User',
    });
    expect(response.body.verifiedPages[0]).toMatchObject({
      id: '112233445566',
      name: 'Playbeat Digital',
      fanCount: 1200,
    });
    expect(response.body.verifiedPages[0].instagramAccount).toMatchObject({
      username: 'playbeatdigital0',
      followersCount: 540,
    });
    expect(response.body.verifiedWabas).toHaveLength(1);
    expect(response.body.verifiedWabas[0].phoneNumbers[0]).toMatchObject({
      id: WA_PHONE_ID,
      qualityRating: 'GREEN',
    });
    expect(response.body.verifiedCatalogs).toEqual([
      { id: '445566778899', name: 'WhatsApp Product Catalog (#1)', productCount: 3 },
    ]);
    expect(response.body.verifiedDataset).toMatchObject({
      id: DATASET_ID,
      name: 'WhatsApp Marketing Message Event Sharing',
    });
    expect(response.body.configuredIds.wabaId).toBe(WABA_ID);
    expect(
      response.body.declaredPortfolioAssets.some((a: any) => a.verificationStatus === 'verified_live'),
    ).toBe(true);
  }, 10_000);

  it('POST /api/meta/sync persists the verified-system-user audit entry', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const response = await request(app).post('/api/meta/sync');

    expect(response.status).toBe(200);
    expect(response.body.overview.graphStatus).toBe('verified');
    expect(response.body.state.audits[0].actor).toBe('Meta Graph API');
    expect(response.body.state.audits[0].action).toContain(`Verified System User ${GRAPH_SYSTEM_USER}`);
    expect(response.body.state.audits[0].severity).toBe('info');
  }, 10_000);

  it('POST /api/meta/capi/event dispatches to the stubbed Graph (200) and maps blocked dispatches to 502', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const dispatched = await request(app).post('/api/meta/capi/event').send({
      datasetId: DATASET_ID,
      eventName: 'Lead',
      value: 49.99,
      email: 'buyer@example.org',
      externalId: 'lead-5',
      eventSourceUrl: 'https://playbeat.digital/pricing',
      actionSource: 'website',
    });

    expect(dispatched.status).toBe(200);
    expect(dispatched.body.ok).toBe(true);
    expect(dispatched.body.datasetId).toBe(DATASET_ID);
    expect(dispatched.body.eventName).toBe('Lead');
    expect(dispatched.body.eventId).toMatch(/^pb-capi-/);
    expect(dispatched.body.eventsReceived).toBe(1);
    expect(dispatched.body.fbtraceId).toBe('TRACE-ROUTE-1');

    installFetch(masterFetch, (url) =>
      url.endsWith('/events')
        ? {
            body: {
              error: { message: 'Request was blocked by data policy', type: 'GraphException', code: 200 },
            },
          }
        : undefined,
    );
    const blocked = await request(app)
      .post('/api/meta/capi/event')
      .send({ datasetId: DATASET_ID, eventName: 'Lead' });

    expect(blocked.status).toBe(502);
    expect(blocked.body.ok).toBe(false);
    expect(blocked.body.eventsReceived).toBe(0);
    expect(blocked.body.error).toMatchObject({ message: 'Request was blocked by data policy', code: 200 });
  }, 10_000);

  it('POST /api/meta/whatsapp/send maps send success (200), Graph failure (502) and 400 without token', async () => {
    vi.stubEnv('META_ACCESS_TOKEN', 'meta-route-token');

    const sent = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'Route layer WhatsApp test',
    });

    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({
      ok: true,
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      messageId: 'wamid.ROUTE1',
      waId: '447700900123',
    });

    installFetch(masterFetch, (url) =>
      url.endsWith('/messages')
        ? { body: { error: { message: 'recipient phone number is not on the WABA', code: 131030 } } }
        : undefined,
    );
    const failed = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'This will be rejected',
    });

    expect(failed.status).toBe(502);
    expect(failed.body.ok).toBe(false);
    expect(failed.body.error).toMatchObject({
      message: 'recipient phone number is not on the WABA',
      code: 131030,
    });

    vi.stubEnv('META_ACCESS_TOKEN', '');
    const unconfigured = await request(app).post('/api/meta/whatsapp/send').send({
      phoneNumberId: WA_PHONE_ID,
      to: '447700900123',
      body: 'No token configured',
    });
    expect(unconfigured.status).toBe(400);
    expect(unconfigured.body.error).toBe('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  }, 10_000);
});

describe('Polar route module (server/routes/polar.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/polar/overview degrades to the unconfigured shape and verifies when configured', async () => {
    const unconfigured = await request(app).get('/api/polar/overview');
    expect(unconfigured.status).toBe(200);
    expect(unconfigured.body.configured).toBe(false);
    expect(unconfigured.body.verifiedAt).toBeNull();
    expect(unconfigured.body.sourceEndpoint).toBe('https://api.polar.sh/v1');
    expect(unconfigured.body.organizations).toEqual([]);

    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');
    const configured = await request(app).get('/api/polar/overview');
    expect(configured.status).toBe(200);
    expect(configured.body.configured).toBe(true);
    expect(typeof configured.body.verifiedAt).toBe('string');
    expect(configured.body.organizations[0]).toMatchObject({
      id: 'org-uuid-1234',
      name: 'PlayBeat Digital',
      slug: 'playbeat-digital',
      currency: 'USD',
      source: 'api.polar.sh/v1/organizations',
    });
    expect(configured.body.products[0]).toMatchObject({
      id: 'prod-uuid-1234',
      name: 'PlayBeat Complete',
      isRecurring: false,
    });
    expect(configured.body.products[0].prices[0]).toMatchObject({
      amountType: 'fixed',
      priceAmount: 500,
      priceCurrency: 'USD',
      recurringInterval: null,
    });
    expect(configured.body.orders[0]).toMatchObject({
      id: 'ord-route-0001',
      amount: 500,
      customerEmail: 'buyer@example.org',
    });
  }, 10_000);

  it('POST /api/polar/products publishes a product (201) and rejects invalid names (400)', async () => {
    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');

    const created = await request(app).post('/api/polar/products').send({
      organizationId: 'org-uuid-1234',
      name: 'Route Layer Product',
      description: 'Created by the route test',
      priceUsdCents: 1500,
      recurringInterval: 'month',
    });

    expect(created.status).toBe(201);
    expect(created.body.product).toMatchObject({
      id: 'prod-route-5678',
      name: 'Route Layer Product',
      isRecurring: true,
      organizationId: 'org-uuid-1234',
      prices: [
        {
          id: 'price-route-1',
          amountType: 'fixed',
          priceAmount: 1500,
          priceCurrency: 'USD',
          recurringInterval: 'month',
        },
      ],
    });
    expect(created.body.overview.configured).toBe(true);

    const rejected = await request(app).post('/api/polar/products').send({
      organizationId: 'org-uuid-1234',
      name: 'ab',
      priceUsdCents: 1500,
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Product name must be 3-100 characters.');
  }, 10_000);

  it('POST /api/polar/checkout maps success (201), bad email / unconfirmed product / Polar errors to 400', async () => {
    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');

    const badEmail = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'not-an-email' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error).toBe('Invalid request.');
    expect(
      badEmail.body.issues.some(
        (i: { path: string; message: string }) => i.path === 'customerEmail' && /email/i.test(i.message),
      ),
    ).toBe(true);

    const unconfirmed = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-unknown-9999' });
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.error).toBe('Checkout blocked: product ID is not confirmed on Polar.');

    const created = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'buyer@example.org' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: 'co-route-0001',
      url: 'https://checkout.polar.example/c/co-route-0001',
      status: 'open',
    });

    installFetch(masterFetch, (url) =>
      url.includes('/checkouts')
        ? { status: 422, body: { detail: [{ msg: 'Product unavailable in this region.' }] } }
        : undefined,
    );
    const polarError = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'buyer@example.org' });
    expect(polarError.status).toBe(400);
    expect(polarError.body.error).toBe('Product unavailable in this region.');
  }, 10_000);
});

describe('AI route module (server/routes/ai.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('POST /api/ai/insights returns the parsed NVIDIA report and persisted audit', async () => {
    stubNvidia(
      JSON.stringify({
        summary: 'Pipeline velocity is up across all verified channels.',
        leadQualityPct: 81,
        campaignRoiPct: 34,
        projectedGrowthPct: 12.5,
        recommendations: [{ title: 'Scale WhatsApp outreach', impact: 'high', module: 'CRM' }],
      }),
    );

    const response = await request(app).post('/api/ai/insights');

    expect(response.status).toBe(200);
    expect(response.body.report).toMatchObject({
      summary: 'Pipeline velocity is up across all verified channels.',
      leadQualityPct: 81,
      campaignRoiPct: 34,
      projectedGrowthPct: 12.5,
      recommendations: [{ title: 'Scale WhatsApp outreach', impact: 'high', module: 'CRM' }],
    });
    expect(typeof response.body.report.generatedAt).toBe('string');
    expect(response.body.state.audits[0].actor).toBe('PlayBeat AI');
    expect(response.body.state.audits[0].action).toBe('Generated live Gemini executive intelligence report');
  }, 10_000);

  it('POST /api/ai/score-lead/:id validates the id, 404s unknown leads and scores seeded leads', async () => {
    const badId = await request(app).post('/api/ai/score-lead/abc');
    expect(badId.status).toBe(400);
    expect(badId.body.error).toBe('Invalid request.');
    expect(badId.body.issues.some((i: { path: string }) => i.path === 'id')).toBe(true);
    expect(badId.body.issues.some((i: { message: string }) => /pattern|integer/i.test(i.message))).toBe(true);

    const unknown = await request(app).post('/api/ai/score-lead/999999');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('Lead not found.');

    const createdLead = await request(app).post('/api/leads').send({
      name: 'Ada Route',
      company: 'Route Industries',
      email: 'ada@routeindustries.pk',
      phone: '+15550007777',
      country: 'US',
      industry: 'Manufacturing',
    });
    expect(createdLead.status).toBe(201);
    const leadId: number = createdLead.body.lead.id;

    stubNvidia(
      JSON.stringify({
        score: 87,
        rationale: 'Strong enterprise fit with budget signals.',
        nextAction: 'Book a Thursday demo',
      }),
    );

    const scored = await request(app).post(`/api/ai/score-lead/${leadId}`);
    expect(scored.status).toBe(200);
    expect(scored.body.score).toBe(87);
    expect(scored.body.rationale).toBe('Strong enterprise fit with budget signals.');
    expect(scored.body.nextAction).toBe('Book a Thursday demo');
    const updated = scored.body.state.leads.find((l: any) => l.id === leadId);
    expect(updated.enriched).toBe(true);
    expect(updated.notes).toContain('AI Next Action: Book a Thursday demo');
    expect(scored.body.state.audits[0].action).toBe('Scored lead Ada Route: 87/100');
  }, 10_000);

  it('POST /api/ai/draft-reply 404s unknown chats and drafts replies for seeded chats', async () => {
    const missing = await request(app).post('/api/ai/draft-reply').send({ chatId: 555001 });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Chat not found.');

    const db = await loadDb();
    db.chats.push({
      id: 777001,
      from: '+15550002222',
      company: 'Route AI Industries',
      phone: '+15550002222',
      country: 'US',
      avatarIndex: 0,
      unread: 0,
      msgs: [
        {
          id: 'm-1',
          direction: 'in',
          text: 'Can you quote the AI automation package?',
          time: '10:00',
          status: 'delivered',
        },
      ],
    });
    await saveDb(db);

    stubNvidia('Sure — quoting the AI Automation Package now; shall I hold Thursday 10am?');

    const response = await request(app).post('/api/ai/draft-reply').send({ chatId: 777001 });
    expect(response.status).toBe(200);
    expect(response.body.reply).toBe(
      'Sure — quoting the AI Automation Package now; shall I hold Thursday 10am?',
    );
  }, 10_000);
});
