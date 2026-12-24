// tests/meta/client.test.ts — meta env config + Conversions API + WhatsApp Cloud
// messaging tests, extracted verbatim from tests/metaGcp.test.ts.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getMetaEnvConfig,
  sendMetaConversionsEvent,
  sendWhatsAppCloudMessage,
} from '../../server/meta/index.ts';
import { META_TOKEN, makeCfWhatsApp, sha256Hex, stubMetaEnv, stubUrlFetch } from './helpers.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/* ------------------------------------------------------------------ */
/* getMetaEnvConfig                                                    */
/* ------------------------------------------------------------------ */

describe('getMetaEnvConfig', () => {
  it('falls back to defaults and the pending source when nothing is configured', () => {
    stubMetaEnv();
    const cfg = getMetaEnvConfig(null);
    expect(cfg).toMatchObject({
      accessToken: '',
      systemUserId: '61594692800841',
      businessId: '',
      wabaId: '',
      waPhoneNumberId: '',
      datasetId: '',
      pixelId: '',
      pageId: '',
      igAccountId: '',
      catalogId: '',
      source: 'Pending Server Env / KV IDs',
    });
  });

  it('prefers server env secrets over the Cloudflare KV slice', () => {
    stubMetaEnv({
      META_ACCESS_TOKEN: META_TOKEN,
      META_WABA_ID: '111111',
      META_DATASET_ID: '222222',
      META_WA_PHONE_NUMBER_ID: '333333',
    });
    const cfg = getMetaEnvConfig(
      makeCfWhatsApp({ wabaId: '444444', datasetId: '555555', waPhoneNumberId: '666666' }),
    );
    expect(cfg.wabaId).toBe('111111');
    expect(cfg.datasetId).toBe('222222');
    expect(cfg.waPhoneNumberId).toBe('333333');
    expect(cfg.source).toBe('Server Env Secrets + Cloudflare KV (pb:meta:config:v1)');
  });

  it('uses the KV slice and metaDatasetId fallback when env ids are empty', () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const cfg = getMetaEnvConfig(
      makeCfWhatsApp({
        wabaId: '444444',
        waPhoneNumberId: '666666',
        datasetId: '',
        metaDatasetId: '777777',
      }),
    );
    expect(cfg.wabaId).toBe('444444');
    expect(cfg.waPhoneNumberId).toBe('666666');
    expect(cfg.datasetId).toBe('777777'); // metaDatasetId fallback
    expect(cfg.source).toBe('Cloudflare KV (pb:meta:config:v1)');
  });
});
/* ------------------------------------------------------------------ */
/* sendMetaConversionsEvent                                            */
/* ------------------------------------------------------------------ */

describe('sendMetaConversionsEvent', () => {
  it('throws when META_ACCESS_TOKEN is not configured', async () => {
    stubMetaEnv();
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Purchase' }),
    ).rejects.toThrow('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  });

  it('rejects unsafe dataset ids, event names and currencies', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(sendMetaConversionsEvent({ datasetId: 'abc', eventName: 'Purchase' })).rejects.toThrow(
      'Valid numeric Meta Dataset / Pixel ID is required',
    );
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Subscribe' }),
    ).rejects.toThrow('Unsupported Conversions API event name "Subscribe".');
    await expect(
      sendMetaConversionsEvent({ datasetId: '8000000099', eventName: 'Purchase', currency: 'USDD' }),
    ).rejects.toThrow('Currency must be a valid 3-letter ISO code');
  });

  it('hashes user_data with sha256(trim+lowercase) and sends a normalized CAPI payload', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': {
        payload: { events_received: 2, fbtrace_id: 'trace-9' },
      },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
      value: 25.5,
      currency: 'pkr', // lower-case input → upper-cased
      email: '  Buyer@Example.COM  ',
      phone: '+92 (300) 123-4567',
      externalId: ' Ext-001 ',
      eventSourceUrl: 'http://insecure.example/landing', // not https → default
      actionSource: 'not-a-real-source', // not allowed → website fallback
      testEventCode: `  ${'T'.repeat(45)}  `, // trimmed, sliced to 40
    });

    expect(result.ok).toBe(true);
    expect(result.datasetId).toBe('8000000099');
    expect(result.eventName).toBe('Purchase');
    expect(result.eventsReceived).toBe(2);
    expect(result.fbtraceId).toBe('trace-9');
    expect(result.eventId).toMatch(/^pb-capi-[a-z0-9]+-[a-f0-9]{6}$/);

    const init = fetchMock.mock.calls.find(([u]) => String(u).includes('/8000000099/events'))![1] as any;
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${META_TOKEN}`);
    expect(init.headers['Content-Type']).toBe('application/json');

    const body = JSON.parse(init.body);
    expect(body.test_event_code).toBe('T'.repeat(40));
    const [event] = body.data;
    expect(event.event_name).toBe('Purchase');
    expect(event.action_source).toBe('website');
    expect(event.event_source_url).toBe('https://playbeat.digital');
    expect(event.event_id).toBe(result.eventId);
    expect(event.user_data).toEqual({
      em: [sha256Hex('buyer@example.com')], // trim + lowercase before hashing
      ph: [sha256Hex('923001234567')], // digits only before hashing
      external_id: [sha256Hex('ext-001')],
    });
    expect(event.custom_data).toEqual({ currency: 'PKR', value: 25.5 });
    expect(event.event_time).toBeGreaterThan(Math.floor(Date.now() / 1000) - 60);
  });

  it('omits custom_data when the value is not a positive finite number', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': { payload: {} }, // events_received missing → defaults to 1
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Lead',
      value: 0,
      actionSource: 'business_messaging',
    });
    expect(result.ok).toBe(true);
    expect(result.eventsReceived).toBe(1); // events_received missing → 1
    expect(result.fbtraceId).toBeUndefined();

    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.custom_data).toBeUndefined(); // value 0 → omitted
    expect(event.action_source).toBe('business_messaging');
    expect(event.user_data).toEqual({}); // no email/phone/externalId → empty
  });

  it('includes lead_id when a leadId is provided', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000099/events': { payload: { events_received: 1 } },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Lead',
      leadId: 'lead-123',
    });
    expect(result.ok).toBe(true);

    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.user_data).toEqual({ lead_id: ['lead-123'] });
  });

  it('falls back to the configured dataset id and keeps a valid event source url', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/8000000004/events': { payload: { events_received: 1 } },
    });

    const result = await sendMetaConversionsEvent(
      {
        eventName: 'ViewContent',
        eventSourceUrl: 'https://playbeat.digital/pricing',
      },
      makeCfWhatsApp({ datasetId: '8000000004' }),
    );
    expect(result.datasetId).toBe('8000000004');
    const init = fetchMock.mock.calls[0][1] as any;
    const [event] = JSON.parse(init.body).data;
    expect(event.event_source_url).toBe('https://playbeat.digital/pricing');
  });

  it('maps Graph error payloads to a failed dispatch result', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/8000000099/events': {
        ok: false,
        status: 400,
        payload: { error: { message: 'Invalid parameter', type: 'OAuthException', code: 190 } },
      },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
    });
    expect(result.ok).toBe(false);
    expect(result.eventsReceived).toBe(0);
    expect(result.error).toEqual({
      endpoint: '/8000000099/events',
      message: 'Invalid parameter',
      type: 'OAuthException',
      code: 190,
      subcode: null,
    });
  });

  it('falls back to an HTTP status message when the error body is unreadable', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/8000000099/events': { ok: false, status: 500, badJson: true },
    });

    const result = await sendMetaConversionsEvent({
      datasetId: '8000000099',
      eventName: 'Purchase',
    });
    expect(result.ok).toBe(false);
    expect(result.error).toEqual({
      endpoint: '/8000000099/events',
      message: 'Meta Graph API HTTP 500',
      type: 'GraphException',
      code: 500,
      subcode: null,
    });
  });
});
/* ------------------------------------------------------------------ */
/* sendWhatsAppCloudMessage                                            */
/* ------------------------------------------------------------------ */

describe('sendWhatsAppCloudMessage', () => {
  it('throws when META_ACCESS_TOKEN is not configured', async () => {
    stubMetaEnv();
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: 'hi' }),
    ).rejects.toThrow('META_ACCESS_TOKEN is not configured in Settings > Secrets.');
  });

  it('rejects unsafe phone number ids and malformed recipients', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: 'abc', to: '923001234567', body: 'hi' }),
    ).rejects.toThrow('Valid numeric WhatsApp Phone Number ID is required');
    await expect(
      sendWhatsAppCloudMessage({ to: '923001234567', body: 'hi' }), // no id configured
    ).rejects.toThrow('Valid numeric WhatsApp Phone Number ID is required');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '12345', body: 'hi' }),
    ).rejects.toThrow('Recipient phone number must contain 7–16 digits');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '12345678901234567', body: 'hi' }),
    ).rejects.toThrow('Recipient phone number must contain 7–16 digits');
  });

  it('sends a normalized text message and captures the message id', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': {
        payload: { contacts: [{ wa_id: '923001234567' }], messages: [{ id: 'wamid.abc123' }] },
      },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '+92 (300) 123-4567', // punctuation stripped → E.164 digits
      body: 'Hello from Playbeat',
    });

    expect(result).toEqual({
      ok: true,
      phoneNumberId: '3000000011',
      to: '923001234567',
      messageId: 'wamid.abc123',
      waId: '923001234567',
    });

    const init = fetchMock.mock.calls[0][1] as any;
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe(`Bearer ${META_TOKEN}`);
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '923001234567',
      type: 'text',
      text: { preview_url: false, body: 'Hello from Playbeat' },
    });
  });

  it('sends a template message with defaults and explicit language codes', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': { payload: { contacts: [{ wa_id: '923001234567' }] } },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '923001234567',
      mode: 'template',
      templateName: 'order_update',
      languageCode: 'en',
    });
    expect(result.ok).toBe(true);
    expect(result.messageId).toBeUndefined(); // messages array missing

    const init = fetchMock.mock.calls[0][1] as any;
    expect(JSON.parse(init.body)).toEqual({
      messaging_product: 'whatsapp',
      to: '923001234567',
      type: 'template',
      template: { name: 'order_update', language: { code: 'en' } },
    });
  });

  it('defaults the template to hello_world / en_US', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000011/messages': { payload: {} },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '923001234567',
      mode: 'template',
    });
    expect(result.ok).toBe(true);
    const init = fetchMock.mock.calls[0][1] as any;
    expect(JSON.parse(init.body).template).toEqual({ name: 'hello_world', language: { code: 'en_US' } });
  });

  it('rejects invalid template names and text bodies', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    await expect(
      sendWhatsAppCloudMessage({
        phoneNumberId: '3000000011',
        to: '923001234567',
        mode: 'template',
        templateName: 'Bad-Name',
      }),
    ).rejects.toThrow('Template name must contain lowercase letters, digits, or underscores.');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: '   ' }),
    ).rejects.toThrow('Message text must be 1–1024 characters.');
    await expect(
      sendWhatsAppCloudMessage({ phoneNumberId: '3000000011', to: '923001234567', body: 'x'.repeat(1025) }),
    ).rejects.toThrow('Message text must be 1–1024 characters.');
  });

  it('uses the phone number id from the Cloudflare KV slice when env/input omit it', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    const fetchMock = stubUrlFetch({
      '/3000000012/messages': { payload: { messages: [{ id: 'wamid.kv' }] } },
    });

    const result = await sendWhatsAppCloudMessage(
      { to: '923001234567', body: 'hi' },
      makeCfWhatsApp({ waPhoneNumberId: '3000000012' }),
    );
    expect(result).toMatchObject({ ok: true, phoneNumberId: '3000000012', messageId: 'wamid.kv' });
    expect(String(fetchMock.mock.calls[0][0])).toContain('/3000000012/messages');
  });

  it('maps Graph error payloads to a failed send result', async () => {
    stubMetaEnv({ META_ACCESS_TOKEN: META_TOKEN });
    stubUrlFetch({
      '/3000000011/messages': {
        ok: false,
        status: 403,
        payload: { error: { message: 'Recipient not on WhatsApp', type: 'OAuthException', code: 131047 } },
      },
    });

    const result = await sendWhatsAppCloudMessage({
      phoneNumberId: '3000000011',
      to: '+92 300 123-4567',
      body: 'hi',
    });
    expect(result.ok).toBe(false);
    expect(result.to).toBe('923001234567'); // still normalized
    expect(result.error).toEqual({
      endpoint: '/3000000011/messages',
      message: 'Recipient not on WhatsApp',
      type: 'OAuthException',
      code: 131047,
      subcode: null,
    });
  });
});
