import { describe, expect, it } from 'vitest';
import { metaCapiEventBody, metaWhatsappSendBody } from '../server/schemas/meta.ts';

describe('meta CAPI event schema', () => {
  it('accepts a complete CAPI event', () => {
    const result = metaCapiEventBody.safeParse({
      datasetId: '123456789',
      eventName: 'Lead',
      value: 99.99,
      currency: 'USD',
      email: 'user@example.com',
      phone: '+15550001234',
      externalId: 'ext-123',
      eventSourceUrl: 'https://example.com/page',
      actionSource: 'website',
      testEventCode: 'TEST123',
      eventTime: 1700000000,
      customData: { foo: 'bar' },
      leadId: 'lead-456',
    });
    expect(result.success).toBe(true);
  });

  it('accepts minimal required fields', () => {
    const result = metaCapiEventBody.safeParse({ datasetId: '123456789' });
    expect(result.success).toBe(true);
  });

  it('rejects missing datasetId', () => {
    const result = metaCapiEventBody.safeParse({ eventName: 'Lead' });
    expect(result.success).toBe(false);
  });

  it('rejects invalid currency length', () => {
    const result = metaCapiEventBody.safeParse({
      datasetId: '123456789',
      currency: 'US',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid email', () => {
    const result = metaCapiEventBody.safeParse({
      datasetId: '123456789',
      email: 'not-an-email',
    });
    expect(result.success).toBe(false);
  });

  it('rejects invalid event source URL', () => {
    const result = metaCapiEventBody.safeParse({
      datasetId: '123456789',
      eventSourceUrl: 'not-a-url',
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = metaCapiEventBody.safeParse({
      datasetId: '123456789',
      extra: 'nope',
    });
    expect(result.success).toBe(false);
  });
});

describe('meta WhatsApp send schema', () => {
  it('accepts a text message', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '+15550001234',
      mode: 'text',
      body: 'Hello world',
    });
    expect(result.success).toBe(true);
  });

  it('accepts a template message', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '+15550001234',
      mode: 'template',
      templateName: 'welcome_template',
      languageCode: 'en_US',
    });
    expect(result.success).toBe(true);
  });

  it('rejects missing phoneNumberId', () => {
    const result = metaWhatsappSendBody.safeParse({ to: '+15550001234', body: 'Hello' });
    expect(result.success).toBe(false);
  });

  it('rejects missing recipient phone', () => {
    const result = metaWhatsappSendBody.safeParse({ phoneNumberId: '123456789', body: 'Hello' });
    expect(result.success).toBe(false);
  });

  it('rejects text mode without body', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '+15550001234',
      mode: 'text',
    });
    expect(result.success).toBe(false);
  });

  it('rejects template mode without templateName', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '+15550001234',
      mode: 'template',
      body: 'Hello',
    });
    expect(result.success).toBe(false);
  });

  it('rejects empty to', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '',
      body: 'Hello',
    });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = metaWhatsappSendBody.safeParse({
      phoneNumberId: '123456789',
      to: '+15550001234',
      body: 'Hello',
      extra: 'nope',
    });
    expect(result.success).toBe(false);
  });
});
