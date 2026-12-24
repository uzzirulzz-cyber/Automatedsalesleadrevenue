import { describe, expect, it } from 'vitest';
import { loadDb } from '../../server/db.ts';
import { processInboundWebhook } from '../../server/communications.ts';
import {
  EMPTY_ENV,
  makeConversation,
  NOW_SECONDS,
  registerTestLifecycle,
  seedCommunications,
  signBody,
  signedWebhookInput,
  waInboundPayload,
  webhookEnv,
} from './helpers.ts';

registerTestLifecycle();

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
