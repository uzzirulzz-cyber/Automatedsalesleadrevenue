import { describe, expect, it } from 'vitest';
import {
  COMMUNICATION_CHANNELS,
  parseCommunicationChannel,
  parseSendMessageInput,
  parseSendConversationMessageInput,
} from '../../server/requestValidation.ts';

describe('requestValidation extended: communication channels', () => {
  it('exposes the supported channels', () => {
    expect(COMMUNICATION_CHANNELS).toEqual(['email', 'whatsapp', 'sms', 'voice']);
  });

  it('accepts each channel and rejects anything else', () => {
    for (const channel of COMMUNICATION_CHANNELS) {
      expect(parseCommunicationChannel(channel)).toEqual({ ok: true, value: channel });
    }
    const invalid: unknown[] = ['Email', 'fax', '', 42, null, undefined, true, []];
    for (const input of invalid) {
      expect(parseCommunicationChannel(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: send message input', () => {
  it('accepts and trims fully populated and minimal payloads', () => {
    expect(
      parseSendMessageInput({
        channel: 'whatsapp',
        providerId: ' twilio ',
        to: ' +15550001 ',
        from: ' sender ',
        subject: ' Hello ',
        body: ' Body text ',
        leadId: 7,
        customerId: ' cust-1 ',
        idempotencyKey: ' key-1 ',
      }),
    ).toEqual({
      ok: true,
      value: {
        channel: 'whatsapp',
        providerId: 'twilio',
        to: '+15550001',
        from: 'sender',
        subject: 'Hello',
        body: 'Body text',
        leadId: 7,
        customerId: 'cust-1',
        idempotencyKey: 'key-1',
      },
    });
    expect(parseSendMessageInput({ channel: 'sms', providerId: 'p', to: 't', body: 'b' })).toEqual({
      ok: true,
      value: { channel: 'sms', providerId: 'p', to: 't', body: 'b' },
    });
    expect(
      parseSendMessageInput({
        channel: 'email',
        providerId: 'p',
        to: 't',
        from: '  ',
        subject: '',
        body: 'b',
      }),
    ).toEqual({
      ok: true,
      value: { channel: 'email', providerId: 'p', to: 't', from: '', subject: '', body: 'b' },
    });
    expect(
      parseSendMessageInput({
        channel: 'voice',
        providerId: 'p',
        to: 't',
        body: 'b',
        leadId: Number.MAX_SAFE_INTEGER,
      }),
    ).toEqual({
      ok: true,
      value: { channel: 'voice', providerId: 'p', to: 't', body: 'b', leadId: Number.MAX_SAFE_INTEGER },
    });
  });

  it('rejects invalid send message payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      { providerId: 'p', to: 't', body: 'b' },
      { channel: 'fax', providerId: 'p', to: 't', body: 'b' },
      { channel: 42, providerId: 'p', to: 't', body: 'b' },
      { channel: 'email', to: 't', body: 'b' },
      { channel: 'email', providerId: '', to: 't', body: 'b' },
      { channel: 'email', providerId: 'x'.repeat(121), to: 't', body: 'b' },
      { channel: 'email', providerId: 42, to: 't', body: 'b' },
      { channel: 'email', providerId: 'p', body: 'b' },
      { channel: 'email', providerId: 'p', to: 'x'.repeat(201), body: 'b' },
      { channel: 'email', providerId: 'p', to: 42, body: 'b' },
      { channel: 'email', providerId: 'p', to: 't', from: 'x'.repeat(201), body: 'b' },
      { channel: 'email', providerId: 'p', to: 't', from: 42, body: 'b' },
      { channel: 'email', providerId: 'p', to: 't', subject: 'x'.repeat(201), body: 'b' },
      { channel: 'email', providerId: 'p', to: 't', subject: 42, body: 'b' },
      { channel: 'email', providerId: 'p', to: 't' },
      { channel: 'email', providerId: 'p', to: 't', body: '' },
      { channel: 'email', providerId: 'p', to: 't', body: 'x'.repeat(4097) },
      { channel: 'email', providerId: 'p', to: 't', body: 42 },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', leadId: 0 },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', leadId: -1 },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', leadId: 1.5 },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', leadId: '7' },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', leadId: Number.NaN },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', customerId: '' },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', customerId: 'x'.repeat(121) },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', customerId: 42 },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', idempotencyKey: ' ' },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', idempotencyKey: 'x'.repeat(121) },
      { channel: 'email', providerId: 'p', to: 't', body: 'b', idempotencyKey: 42 },
    ];
    for (const input of invalid) {
      const result = parseSendMessageInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error).toBe('string');
    }
  });
});

describe('requestValidation extended: send conversation message input', () => {
  it('accepts and trims full and minimal conversation payloads', () => {
    expect(
      parseSendConversationMessageInput({
        conversationId: ' conv-1 ',
        channel: 'sms',
        providerId: ' twilio ',
        to: ' +1555 ',
        from: ' sender ',
        body: ' Hello ',
      }),
    ).toEqual({
      ok: true,
      value: {
        conversationId: 'conv-1',
        channel: 'sms',
        providerId: 'twilio',
        to: '+1555',
        from: 'sender',
        body: 'Hello',
      },
    });
    expect(
      parseSendConversationMessageInput({
        conversationId: 'c',
        channel: 'email',
        providerId: 'p',
        to: 't',
        body: 'b',
      }),
    ).toEqual({
      ok: true,
      value: { conversationId: 'c', channel: 'email', providerId: 'p', to: 't', body: 'b' },
    });
  });

  it('rejects invalid conversation payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      { channel: 'sms', providerId: 'p', to: 't', body: 'b' },
      { conversationId: 'c', channel: 'pigeon', providerId: 'p', to: 't', body: 'b' },
      { conversationId: 'c', providerId: 'p', to: 't', body: 'b' },
      { conversationId: '', channel: 'sms', providerId: 'p', to: 't', body: 'b' },
      { conversationId: ' '.repeat(10), channel: 'sms', providerId: 'p', to: 't', body: 'b' },
      { conversationId: 'x'.repeat(121), channel: 'sms', providerId: 'p', to: 't', body: 'b' },
      { conversationId: 42, channel: 'sms', providerId: 'p', to: 't', body: 'b' },
      { conversationId: 'c', channel: 'sms', to: 't', body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: '', to: 't', body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'x'.repeat(121), to: 't', body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 42, to: 't', body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 'x'.repeat(201), body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 42, body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't', from: 'x'.repeat(201), body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't', from: 42, body: 'b' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't', body: '' },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't', body: 'x'.repeat(4097) },
      { conversationId: 'c', channel: 'sms', providerId: 'p', to: 't', body: 42 },
    ];
    for (const input of invalid) {
      const result = parseSendConversationMessageInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error).toBe('string');
    }
  });
});
