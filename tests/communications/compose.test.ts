import { describe, expect, it, vi } from 'vitest';
import { composeApprovedEmail, validateApprovedEmail } from '../../server/communications/compose.ts';
import { loadDb } from '../../server/db.ts';
import { registerTestLifecycle } from './helpers.ts';
registerTestLifecycle();

const payload = {
  to: 'buyer@example.com',
  subject: 'Requested quotation',
  body: 'Here are the requested details.',
  approved: true,
};

describe('approved email composer', () => {
  it('requires exact single-recipient approval and prevents overriding sender or attachments', () => {
    expect(validateApprovedEmail({ ...payload, approved: false })).toHaveProperty('error');
    expect(validateApprovedEmail({ ...payload, to: 'buyer@example.com, other@example.com' })).toHaveProperty(
      'error',
    );
    expect(validateApprovedEmail({ ...payload, from: 'other@example.com' })).toHaveProperty('error');
    expect(validateApprovedEmail({ ...payload, attachments: [] })).toHaveProperty('error');
  });
  it('uses the existing configured sender, persists a provider-confirmed thread and does not resend identical approval', async () => {
    const mock = vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/domains')) return { ok: true, status: 200, json: async () => ({}) };
      expect(url.endsWith('/emails')).toBe(true);
      expect(JSON.parse(init!.body as string)).toMatchObject({
        from: 'business@playbeat.digital',
        to: ['buyer@example.com'],
        subject: payload.subject,
        text: payload.body,
      });
      return { ok: true, status: 200, json: async () => ({ id: 'provider-receipt-example' }) };
    });
    vi.stubGlobal('fetch', mock);
    const result = await composeApprovedEmail(payload, { RESEND_API_KEY: 'fake_test_key' });
    expect(result).toMatchObject({
      message: { status: 'sent', providerMessageId: 'provider-receipt-example' },
      conversation: { participantEmail: 'buyer@example.com' },
      duplicate: false,
    });
    const replay = await composeApprovedEmail(payload, { RESEND_API_KEY: 'fake_test_key' });
    expect(replay).toMatchObject({ duplicate: true });
    expect(mock.mock.calls.filter(([url]) => String(url).endsWith('/emails'))).toHaveLength(1);
    const state = await loadDb();
    expect(state.communications.conversations).toHaveLength(1);
    expect(state.communications.messages).toHaveLength(1);
    expect(state.communications.messages[0].conversationId).toBe(state.communications.conversations[0].id);
  });
  it('does not create a success thread when provider refuses or returns no receipt', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        String(input).endsWith('/domains')
          ? { ok: true, status: 200, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => ({}) },
      ),
    );
    expect(await composeApprovedEmail(payload, { RESEND_API_KEY: 'fake_test_key' })).toHaveProperty('error');
    expect((await loadDb()).communications.conversations).toHaveLength(0);
  });
});
