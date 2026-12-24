import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDb, saveDb } from '../../server/db.ts';
import { getExpressApp, installFetch, masterFetch, postSignedWebhook, WEBHOOK_SECRET } from './helpersB.ts';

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
    vi.stubEnv('SENDER_FROM', 'ops@example.org');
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
    vi.stubEnv('SENDER_FROM', 'ops@example.org');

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
    vi.stubEnv('SENDER_FROM', 'ops@example.org');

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
      `Sent email message ${sent.body.message.id} via Email (Resend)`,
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
    vi.stubEnv('SENDER_FROM', 'ops@example.org');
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
