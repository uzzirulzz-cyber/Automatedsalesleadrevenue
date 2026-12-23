import { describe, expect, it } from 'vitest';
import {
  COMMUNICATION_CHANNELS,
  parseCampaign,
  parseCommunicationChannel,
  parseCreateLead,
  parseDomainEventIngest,
  parseDomainIntegrationInput,
  parseInboundWebhookProviderId,
  parseLeadUpdate,
  parsePointsAction,
  parsePositiveId,
  parseSendConversationMessageInput,
  parseSendMessageInput,
  parseSettingsPatch,
  parseTrade,
  parseWalletTransaction,
  parseWhatsAppMessage,
} from '../server/requestValidation.ts';

describe('request validation', () => {
  it('accepts wallet transactions with a default destination and rejects numeric strings', () => {
    expect(parseWalletTransaction({ kind: 'deposit', amount: 25 })).toEqual({
      ok: true,
      value: { kind: 'deposit', amount: 25, destination: 'Primary Account' },
    });
    expect(parseWalletTransaction({ kind: 'deposit', amount: '25' }).ok).toBe(false);
    expect(parseWalletTransaction({ kind: 'deposit', amount: Number.POSITIVE_INFINITY }).ok).toBe(false);
    expect(parseWalletTransaction({ kind: 'deposit', amount: 0.001 }).ok).toBe(false);
    expect(parseWalletTransaction([]).ok).toBe(false);
    expect(parseWalletTransaction({ kind: 'unknown', amount: 25 }).ok).toBe(false);
    expect(parseWalletTransaction({ kind: 'deposit', amount: 25, destination: ' '.repeat(121) }).ok).toBe(
      false,
    );
  });

  it('rejects unsupported trade symbols, unsafe totals, and non-positive prices', () => {
    expect(parseTrade({ side: 'sell', symbol: 'ETH', quantity: 0.5, unitPrice: 100 }).ok).toBe(true);
    expect(parseTrade({ side: 'buy', symbol: 'DOGE', quantity: 1, unitPrice: 1 }).ok).toBe(false);
    expect(parseTrade({ side: 'hold', symbol: 'BTC', quantity: 1, unitPrice: 1 }).ok).toBe(false);
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 0, unitPrice: 1 }).ok).toBe(false);
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 0 }).ok).toBe(false);
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 1_000_001, unitPrice: 1_000_000 }).ok).toBe(
      false,
    );
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 0.000001, unitPrice: 1 }).ok).toBe(false);
    expect(parseTrade(null).ok).toBe(false);
  });

  it('trims validated lead values and prevents updates with no supported fields', () => {
    expect(parseCreateLead({ name: ' Ada ', email: 'ada@example.com', stage: 'Qualified' })).toEqual({
      ok: true,
      value: { name: 'Ada', email: 'ada@example.com', stage: 'Qualified' },
    });
    expect(parseCreateLead({ name: 'Ada', email: 'not-an-email' }).ok).toBe(false);
    expect(parseCreateLead({ name: 'Ada', score: 101 }).ok).toBe(false);
    expect(parseLeadUpdate({ id: 5, createdAt: '2026-01-01' }).ok).toBe(false);
    expect(parseCreateLead({ name: '' }).ok).toBe(false);
    expect(parseCreateLead({ name: 'A'.repeat(121) }).ok).toBe(false);
    expect(
      parseLeadUpdate({
        name: ' Ada ',
        stage: 'Won',
        score: 0,
        dealValue: 0,
        enriched: false,
        whatsappVerified: true,
        website: 'https://example.com',
        source: 'manual',
      }),
    ).toEqual({
      ok: true,
      value: {
        name: 'Ada',
        stage: 'Won',
        score: 0,
        dealValue: 0,
        enriched: false,
        whatsappVerified: true,
        website: 'https://example.com',
        source: 'manual',
      },
    });
    expect(parseLeadUpdate({ stage: 'invalid' }).ok).toBe(false);
    expect(parseLeadUpdate({ notes: 12 }).ok).toBe(false);
  });

  it('accepts valid campaigns and rejects unsupported channels', () => {
    expect(parseCampaign({ name: ' Spring ', region: ' EU ' })).toEqual({
      ok: true,
      value: { name: 'Spring', industry: 'Fintech', region: 'EU' },
    });
    expect(parseCampaign({ name: 'Spring', channel: 'WhatsApp' }).ok).toBe(true);
    expect(parseCampaign({ name: 'Spring', channel: 'SMS' }).ok).toBe(false);
    expect(parseCampaign({ name: 'Spring', industry: 42 }).ok).toBe(false);
    expect(parseCampaign({ name: ' ' }).ok).toBe(false);
  });

  it('validates WhatsApp and points payloads without coercing types', () => {
    expect(parseWhatsAppMessage({ chatId: 3, text: ' Hello ' })).toEqual({
      ok: true,
      value: { chatId: 3, text: 'Hello' },
    });
    expect(parseWhatsAppMessage({ chatId: '3', text: 'Hello' }).ok).toBe(false);
    expect(parseWhatsAppMessage({ chatId: 0, text: 'Hello' }).ok).toBe(false);
    expect(parseWhatsAppMessage({ chatId: 3, text: '' }).ok).toBe(false);
    expect(parseWhatsAppMessage({ chatId: 3, text: 'x'.repeat(4097) }).ok).toBe(false);
    expect(parsePointsAction({ action: 'invalid', points: 2 }).ok).toBe(false);
    expect(parsePointsAction({ action: 'redeem', points: 2.5 }).ok).toBe(false);
    expect(parsePointsAction({ action: 'redeem', points: 1_000_001 }).ok).toBe(false);
    expect(parsePointsAction({ action: 'earn', points: 10, creditWallet: 'true' }).ok).toBe(false);
    expect(
      parsePointsAction({
        action: 'convert',
        points: 100,
        reason: ' Sale ',
        rewardName: ' Credit ',
        creditWallet: false,
      }),
    ).toEqual({
      ok: true,
      value: {
        action: 'convert',
        points: 100,
        reason: 'Sale',
        rewardName: 'Credit',
        creditWallet: false,
      },
    });
  });

  it('allows supported settings only and validates hostnames', () => {
    expect(parseSettingsPatch({ domain: ' Example.COM ', twoFactorRequired: true })).toEqual({
      ok: true,
      value: { domain: 'example.com', twoFactorRequired: true },
    });
    expect(parseSettingsPatch({ domain: 'https://example.com' }).ok).toBe(false);
    expect(parseSettingsPatch({ domain: 'bad..example.com' }).ok).toBe(false);
    expect(parseSettingsPatch({ organization: '' }).ok).toBe(false);
    expect(parseSettingsPatch({ plan: 'Unlimited' }).ok).toBe(false);
    expect(parseSettingsPatch({ baseCurrency: 'BTC' }).ok).toBe(false);
    expect(parseSettingsPatch({ amlAutoScreening: 'yes' }).ok).toBe(false);
    expect(parseSettingsPatch({ unknownSetting: true }).ok).toBe(false);
    expect(
      parseSettingsPatch({
        organization: 'Workspace',
        plan: 'Growth Scale',
        baseCurrency: 'EUR',
        amlAutoScreening: false,
      }).ok,
    ).toBe(true);
  });

  it('accepts only positive decimal identifiers', () => {
    expect(parsePositiveId('42')).toBe(42);
    expect(parsePositiveId('0')).toBeNull();
    expect(parsePositiveId('1.5')).toBeNull();
    expect(parsePositiveId('1e3')).toBeNull();
    expect(parsePositiveId('01')).toBeNull();
    expect(parsePositiveId('999999999999999999999')).toBeNull();
  });
});

describe('requestValidation extended: positive ids', () => {
  it('accepts safe positive integers and rejects unsafe, signed, or malformed values', () => {
    expect(parsePositiveId('1')).toBe(1);
    expect(parsePositiveId('10')).toBe(10);
    expect(parsePositiveId('9007199254740991')).toBe(9007199254740991);
    expect(parsePositiveId('9007199254740992')).toBeNull();
    expect(parsePositiveId('-1')).toBeNull();
    expect(parsePositiveId('abc')).toBeNull();
    expect(parsePositiveId('')).toBeNull();
    expect(parsePositiveId(' 7')).toBeNull();
    expect(parsePositiveId('7 ')).toBeNull();
    expect(parsePositiveId('+5')).toBeNull();
    expect(parsePositiveId('1.0')).toBeNull();
    expect(parsePositiveId('0x10')).toBeNull();
  });
});

describe('requestValidation extended: wallet transactions', () => {
  it('accepts withdraw and transfer kinds plus amount and destination boundaries', () => {
    expect(parseWalletTransaction({ kind: 'withdraw', amount: 0.01, destination: 'Savings' })).toEqual({
      ok: true,
      value: { kind: 'withdraw', amount: 0.01, destination: 'Savings' },
    });
    expect(parseWalletTransaction({ kind: 'transfer', amount: 1_000_000_000 })).toEqual({
      ok: true,
      value: { kind: 'transfer', amount: 1_000_000_000, destination: 'Primary Account' },
    });
    expect(parseWalletTransaction({ kind: 'deposit', amount: 0.01, destination: '  Vault  ' })).toEqual({
      ok: true,
      value: { kind: 'deposit', amount: 0.01, destination: 'Vault' },
    });
    expect(parseWalletTransaction({ kind: 'deposit', amount: 25, destination: 'x'.repeat(120) }).ok).toBe(
      true,
    );
  });

  it('rejects every invalid wallet transaction shape', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      { kind: undefined, amount: 1 },
      { kind: null, amount: 1 },
      { kind: 'Deposit', amount: 1 },
      { kind: 'deposit' },
      { kind: 'deposit', amount: 0 },
      { kind: 'deposit', amount: -1 },
      { kind: 'deposit', amount: 1_000_000_001 },
      { kind: 'deposit', amount: Number.NaN },
      { kind: 'deposit', amount: Number.NEGATIVE_INFINITY },
      { kind: 'deposit', amount: 25, destination: '' },
      { kind: 'deposit', amount: 25, destination: ' ' },
      { kind: 'deposit', amount: 25, destination: 42 },
      { kind: 'deposit', amount: 25, destination: ['Vault'] },
      { kind: 'deposit', amount: 25, destination: { account: 'Vault' } },
    ];
    for (const input of invalid) {
      const result = parseWalletTransaction(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error).toBe('string');
    }
  });
});

describe('requestValidation extended: trades', () => {
  it('accepts every side and symbol combination', () => {
    const sides = ['buy', 'sell'] as const;
    const symbols = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'] as const;
    for (const side of sides) {
      for (const symbol of symbols) {
        expect(parseTrade({ side, symbol, quantity: 2, unitPrice: 3 })).toEqual({
          ok: true,
          value: { side, symbol, quantity: 2, unitPrice: 3 },
        });
      }
    }
  });

  it('accepts quantity, price, and total boundaries', () => {
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 1_000_000_000, unitPrice: 1_000 }).ok).toBe(
      true,
    );
    expect(parseTrade({ side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 1_000_000_000 }).ok).toBe(true);
    expect(parseTrade({ side: 'sell', symbol: 'BTC', quantity: 0.01, unitPrice: 1 }).ok).toBe(true);
  });

  it('rejects invalid trades', () => {
    const invalid: unknown[] = [
      'trade',
      42,
      undefined,
      null,
      [],
      { symbol: 'BTC', quantity: 1, unitPrice: 1 },
      { side: 'BUY', symbol: 'BTC', quantity: 1, unitPrice: 1 },
      { side: 1, symbol: 'BTC', quantity: 1, unitPrice: 1 },
      { side: 'buy', symbol: 'btc', quantity: 1, unitPrice: 1 },
      { side: 'buy', symbol: 42, quantity: 1, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: -1, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: Number.NaN, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: Number.POSITIVE_INFINITY, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: 1_000_000_001, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: Number.NaN },
      { side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 1_000_000_001 },
      { side: 'buy', symbol: 'BTC', quantity: 1_000_000_000, unitPrice: 1001 },
      { side: 'buy', symbol: 'BTC', quantity: 0.001, unitPrice: 1 },
      { side: 'buy', symbol: 'BTC', quantity: 1, unitPrice: 0.001 },
    ];
    for (const input of invalid) {
      const result = parseTrade(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error).toBe('string');
    }
  });
});

describe('requestValidation extended: leads', () => {
  const LEAD_STRING_FIELDS = [
    ['name', 120, ' Ada '],
    ['company', 160, ' Acme '],
    ['email', 254, ' ada@example.com '],
    ['phone', 50, ' +1 555 0100 '],
    ['country', 100, ' Poland '],
    ['industry', 120, ' SaaS '],
    ['notes', 2000, ' Notes here '],
    ['followUp', 120, ' Next week '],
    ['externalId', 256, ' ext-9 '],
    ['website', 2048, ' https://example.com '],
    ['source', 120, ' Referral '],
  ] as const;

  it('accepts and trims every supported lead string field', () => {
    for (const [field, maxLength, sample] of LEAD_STRING_FIELDS) {
      expect(parseLeadUpdate({ [field]: sample })).toEqual({
        ok: true,
        value: { [field]: sample.trim() },
      });
      const maxLengthSample = field === 'email' ? 'a'.repeat(248) + '@a.co' : 'x'.repeat(maxLength);
      expect(parseLeadUpdate({ [field]: maxLengthSample }).ok).toBe(true);
      expect(parseLeadUpdate({ [field]: 'x'.repeat(maxLength + 1) }).ok).toBe(false);
      expect(parseLeadUpdate({ [field]: 12345 }).ok).toBe(false);
      expect(parseLeadUpdate({ [field]: ['x'] }).ok).toBe(false);
      expect(parseCreateLead({ name: 'Ada', [field]: sample }).ok).toBe(true);
    }
  });

  it('accepts every stage, boundary scores, deal values, and flags', () => {
    for (const stage of ['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'] as const) {
      expect(parseLeadUpdate({ stage })).toEqual({ ok: true, value: { stage } });
    }
    expect(parseLeadUpdate({ score: 100, dealValue: 1_000_000_000_000 })).toEqual({
      ok: true,
      value: { score: 100, dealValue: 1_000_000_000_000 },
    });
    expect(parseLeadUpdate({ enriched: true, whatsappVerified: false })).toEqual({
      ok: true,
      value: { enriched: true, whatsappVerified: false },
    });
    expect(parseLeadUpdate({ email: '   ' })).toEqual({ ok: true, value: { email: '' } });
  });

  it('rejects invalid lead payloads field by field', () => {
    const invalid: unknown[] = [
      null,
      undefined,
      'lead',
      42,
      [],
      {},
      { name: '   ' },
      { name: 'Ada', stage: 'Pigeon' },
      { name: 'Ada', score: -1 },
      { name: 'Ada', score: 101 },
      { name: 'Ada', score: 'high' },
      { name: 'Ada', score: Number.NaN },
      { name: 'Ada', dealValue: -0.01 },
      { name: 'Ada', dealValue: 1_000_000_000_001 },
      { name: 'Ada', dealValue: 'rich' },
      { name: 'Ada', enriched: 'yes' },
      { name: 'Ada', whatsappVerified: 0 },
      { name: 'Ada', email: 'a@b' },
      { name: 'Ada', email: 'a b@b.com' },
    ];
    for (const input of invalid) {
      expect(parseCreateLead(input).ok).toBe(false);
      expect(parseLeadUpdate(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: campaigns', () => {
  it('accepts every supported channel and trims fields', () => {
    expect(parseCampaign({ name: ' Spring ', industry: ' Retail ', region: ' EU ' })).toEqual({
      ok: true,
      value: { name: 'Spring', industry: 'Retail', region: 'EU' },
    });
    for (const channel of ['WhatsApp', 'Multi-Channel', 'Email + WhatsApp'] as const) {
      expect(parseCampaign({ name: 'Spring', channel })).toEqual({
        ok: true,
        value: { name: 'Spring', industry: 'Fintech', region: 'Global', channel },
      });
    }
    expect(parseCampaign({ name: 'Spring', region: 'x'.repeat(120), industry: 'y'.repeat(120) }).ok).toBe(
      true,
    );
  });

  it('rejects invalid campaign payloads', () => {
    const invalid: unknown[] = [
      'campaign',
      null,
      undefined,
      42,
      {},
      { name: 42 },
      { name: 'x'.repeat(121) },
      { name: 'Spring', industry: '' },
      { name: 'Spring', industry: 'x'.repeat(121) },
      { name: 'Spring', region: 42 },
      { name: 'Spring', region: 'x'.repeat(121) },
      { name: 'Spring', channel: '' },
      { name: 'Spring', channel: 'SMS' },
      { name: 'Spring', channel: 42 },
    ];
    for (const input of invalid) {
      expect(parseCampaign(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: whatsapp messages', () => {
  it('accepts boundary chat ids and text lengths', () => {
    expect(parseWhatsAppMessage({ chatId: 1, text: 'x'.repeat(4096) })).toEqual({
      ok: true,
      value: { chatId: 1, text: 'x'.repeat(4096) },
    });
    expect(parseWhatsAppMessage({ chatId: Number.MAX_SAFE_INTEGER, text: ' hi ' })).toEqual({
      ok: true,
      value: { chatId: Number.MAX_SAFE_INTEGER, text: 'hi' },
    });
  });

  it('rejects invalid chat ids and text payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      { text: 'Hello' },
      { chatId: 1.5, text: 'Hello' },
      { chatId: Number.NaN, text: 'Hello' },
      { chatId: -3, text: 'Hello' },
      { chatId: Number.POSITIVE_INFINITY, text: 'Hello' },
      { chatId: true, text: 'Hello' },
      { chatId: 1, text: 42 },
      { chatId: 1, text: null },
      { chatId: 1, text: ['hi'] },
      { chatId: 1, text: { text: 'hi' } },
    ];
    for (const input of invalid) {
      expect(parseWhatsAppMessage(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: points actions', () => {
  it('accepts each action with boundary points and optional fields', () => {
    expect(parsePointsAction({ action: 'earn', points: 1_000_000 })).toEqual({
      ok: true,
      value: { action: 'earn', points: 1_000_000 },
    });
    expect(parsePointsAction({ action: 'redeem', points: 1 })).toEqual({
      ok: true,
      value: { action: 'redeem', points: 1 },
    });
    expect(parsePointsAction({ action: 'earn', points: 5, reason: ' Sale ' })).toEqual({
      ok: true,
      value: { action: 'earn', points: 5, reason: 'Sale' },
    });
    expect(parsePointsAction({ action: 'earn', points: 5, reason: 'y'.repeat(300) }).ok).toBe(true);
    expect(parsePointsAction({ action: 'redeem', points: 5, rewardName: ' Gift ' })).toEqual({
      ok: true,
      value: { action: 'redeem', points: 5, rewardName: 'Gift' },
    });
    expect(parsePointsAction({ action: 'redeem', points: 5, rewardName: 'z'.repeat(120) }).ok).toBe(true);
    expect(parsePointsAction({ action: 'convert', points: 5, creditWallet: true })).toEqual({
      ok: true,
      value: { action: 'convert', points: 5, creditWallet: true },
    });
  });

  it('rejects invalid points payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      { action: 'earn' },
      { action: 'earn', points: 0 },
      { action: 'earn', points: -3 },
      { action: 'earn', points: '5' },
      { action: 'earn', points: Number.NaN },
      { action: 'earn', points: Number.POSITIVE_INFINITY },
      { action: 'earn', points: 5, reason: 'x'.repeat(301) },
      { action: 'earn', points: 5, reason: 42 },
      { action: 'earn', points: 5, rewardName: 'x'.repeat(121) },
      { action: 'earn', points: 5, rewardName: 42 },
      { action: 'earn', points: 5, creditWallet: 1 },
    ];
    for (const input of invalid) {
      const result = parsePointsAction(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(typeof result.error).toBe('string');
    }
  });
});

describe('requestValidation extended: settings patches', () => {
  it('accepts every supported setting key', () => {
    expect(parseSettingsPatch({ organization: 'x'.repeat(160) }).ok).toBe(true);
    expect(parseSettingsPatch({ domain: 'a'.repeat(253) }).ok).toBe(true);
    expect(parseSettingsPatch({ domain: 'a' }).ok).toBe(true);
    for (const plan of ['Enterprise Global', 'Growth Scale', 'Starter'] as const) {
      expect(parseSettingsPatch({ plan })).toEqual({ ok: true, value: { plan } });
    }
    for (const baseCurrency of ['USD', 'EUR', 'PKR'] as const) {
      expect(parseSettingsPatch({ baseCurrency })).toEqual({ ok: true, value: { baseCurrency } });
    }
    expect(parseSettingsPatch({ twoFactorRequired: false, amlAutoScreening: true })).toEqual({
      ok: true,
      value: { twoFactorRequired: false, amlAutoScreening: true },
    });
  });

  it('rejects unsupported or malformed settings', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      {},
      { organization: 'x'.repeat(161) },
      { organization: 42 },
      { organization: null },
      { domain: '' },
      { domain: null },
      { domain: 'x'.repeat(254) },
      { domain: 'exa mple.com' },
      { domain: '-example.com' },
      { domain: 'example.com-' },
      { plan: 'Free' },
      { plan: 42 },
      { baseCurrency: 'usd' },
      { baseCurrency: null },
      { twoFactorRequired: 1 },
      { amlAutoScreening: 'no' },
    ];
    for (const input of invalid) {
      expect(parseSettingsPatch(input).ok).toBe(false);
    }
  });
});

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

describe('requestValidation extended: trade total boundaries', () => {
  it('rejects trades whose total exceeds 1 trillion', () => {
    expect(
      parseTrade({ side: 'buy', symbol: 'BTC', quantity: 1_000_000, unitPrice: 1_000_001 }),
    ).toEqual({ ok: false, error: expect.any(String) });
  });

  it('rejects trades whose rounded total is below 0.01', () => {
    expect(
      parseTrade({ side: 'buy', symbol: 'BTC', quantity: 0.0000001, unitPrice: 0.0000001 }),
    ).toEqual({ ok: false, error: expect.any(String) });
  });
});

describe('requestValidation extended: lead email validation', () => {
  it('rejects lead with malformed email that passes length checks', () => {
    expect(parseCreateLead({ name: 'Ada', email: 'a@b' }).ok).toBe(false);
    expect(parseCreateLead({ name: 'Ada', email: 'a b@b.com' }).ok).toBe(false);
    expect(parseLeadUpdate({ name: 'Ada', email: 'not-an-email' }).ok).toBe(false);
  });

  it('accepts valid email with leading/trailing whitespace', () => {
    expect(parseCreateLead({ name: ' Ada ', email: ' ada@example.com ' })).toEqual({
      ok: true,
      value: { name: 'Ada', email: 'ada@example.com' },
    });
  });
});

describe('requestValidation extended: settings domain edge cases', () => {
  it('rejects domains with spaces, leading/trailing hyphens, and double dots', () => {
    expect(parseSettingsPatch({ domain: 'exa mple.com' }).ok).toBe(false);
    expect(parseSettingsPatch({ domain: '-example.com' }).ok).toBe(false);
    expect(parseSettingsPatch({ domain: 'example.com-' }).ok).toBe(false);
    expect(parseSettingsPatch({ domain: 'bad..example.com' }).ok).toBe(false);
    expect(parseSettingsPatch({ domain: 'a'.repeat(254) }).ok).toBe(false);
  });

  it('accepts single-character and max-length domains', () => {
    expect(parseSettingsPatch({ domain: 'a' }).ok).toBe(true);
    expect(parseSettingsPatch({ domain: 'a'.repeat(253) }).ok).toBe(true);
  });
});

describe('requestValidation extended: inbound webhook provider id', () => {
  it('accepts and trims a provider id', () => {
    expect(parseInboundWebhookProviderId({ providerId: ' meta ' })).toEqual({
      ok: true,
      value: 'meta',
    });
    expect(parseInboundWebhookProviderId({ providerId: 'x'.repeat(120) }).ok).toBe(true);
  });

  it('rejects invalid provider id payloads', () => {
    const invalid: unknown[] = [
      'nope',
      null,
      undefined,
      42,
      [],
      {},
      { providerId: '' },
      { providerId: ' ' },
      { providerId: 'x'.repeat(121) },
      { providerId: 42 },
      { providerId: ['meta'] },
      { providerId: { id: 'meta' } },
    ];
    for (const input of invalid) {
      expect(parseInboundWebhookProviderId(input).ok).toBe(false);
    }
  });
});

describe('requestValidation extended: domain integration input', () => {
  const base = {
    source_id: 'my-site',
    name: 'My Site',
    active: true,
    permitted_event_types: ['lead.created', 'order.created'],
    secret: 'x'.repeat(64),
  };

  it('accepts a full domain integration payload', () => {
    expect(parseDomainIntegrationInput(base)).toEqual({ ok: true, value: base });
  });

  it('accepts a minimal payload with source_id and name', () => {
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: 'My Site' })).toEqual({
      ok: true,
      value: { source_id: 'my-site', name: 'My Site' },
    });
  });

  it('trims name but validates source_id as-is', () => {
    expect(
      parseDomainIntegrationInput({ source_id: '  my-site  ', name: 'x' }).ok,
    ).toBe(false);
    const result = parseDomainIntegrationInput({
      source_id: 'my-site',
      name: '  My Site  ',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name).toBe('My Site');
    }
  });

  it('rejects non-object inputs', () => {
    expect(parseDomainIntegrationInput('nope').ok).toBe(false);
    expect(parseDomainIntegrationInput(null).ok).toBe(false);
    expect(parseDomainIntegrationInput(undefined).ok).toBe(false);
    expect(parseDomainIntegrationInput(42).ok).toBe(false);
    expect(parseDomainIntegrationInput([]).ok).toBe(false);
  });

  it('rejects missing source_id and name', () => {
    expect(parseDomainIntegrationInput({ name: 'My Site' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site' }).ok).toBe(false);
  });

  it('rejects invalid source_ids', () => {
    expect(parseDomainIntegrationInput({ source_id: '', name: 'x' }).ok).toBe(false);
    expect(
      parseDomainIntegrationInput({ source_id: 'x'.repeat(65), name: 'x' }).ok,
    ).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: '-my-site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site-', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my__site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my.site', name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 42, name: 'x' }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'My-Site', name: 'x' }).ok).toBe(false);
  });

  it('rejects invalid names', () => {
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: '' }).ok).toBe(false);
    expect(
      parseDomainIntegrationInput({ source_id: 'my-site', name: 'x'.repeat(121) }).ok,
    ).toBe(false);
    expect(parseDomainIntegrationInput({ source_id: 'my-site', name: 42 }).ok).toBe(false);
  });

  it('accepts and rejects optional active as boolean only', () => {
    expect(parseDomainIntegrationInput({ ...base, active: false })).toEqual({
      ok: true,
      value: { ...base, active: false },
    });
    expect(parseDomainIntegrationInput({ ...base, active: 1 }).ok).toBe(false);
    expect(parseDomainIntegrationInput({ ...base, active: 'true' }).ok).toBe(false);
  });

  it('accepts valid permitted_event_types and rejects unknown ones', () => {
    expect(
      parseDomainIntegrationInput({ ...base, permitted_event_types: ['payment.completed'] }).ok,
    ).toBe(true);
    expect(
      parseDomainIntegrationInput({ ...base, permitted_event_types: ['bogus.event'] }).ok,
    ).toBe(false);
    expect(
      parseDomainIntegrationInput({ ...base, permitted_event_types: 'lead.created' }).ok,
    ).toBe(false);
  });

  it('rejects secret longer than 256 characters', () => {
    expect(
      parseDomainIntegrationInput({ ...base, secret: 'x'.repeat(257) }).ok,
    ).toBe(false);
  });

  it('accepts and trims optional business_identity', () => {
    expect(
      parseDomainIntegrationInput({ ...base, business_identity: '  Acme Corp  ' }),
    ).toEqual({
      ok: true,
      value: { ...base, business_identity: 'Acme Corp' },
    });
  });

  it('rejects business_identity over 200 characters', () => {
    expect(
      parseDomainIntegrationInput({ ...base, business_identity: 'x'.repeat(201) }).ok,
    ).toBe(false);
  });

  it('rejects source_site over 500 characters', () => {
    expect(
      parseDomainEventIngest({ ...base, source_site: 'x'.repeat(501) }).ok,
    ).toBe(false);
  });
});

describe('requestValidation extended: domain event ingest input', () => {
  const base = {
    event_id: 'evt-550e8400',
    event_type: 'lead.created',
    source_domain: 'examplecom',
    occurred_at: '2026-01-01T00:00:00.000Z',
    payload: { page: '/' },
  };

  it('accepts a full domain event ingest payload', () => {
    expect(parseDomainEventIngest(base)).toEqual({ ok: true, value: base });
  });

  it('accepts a minimal payload and defaults occurred_at', () => {
    const result = parseDomainEventIngest({
      event_id: 'evt-550e8400',
      event_type: 'order.created',
      source_domain: 'examplecom',
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.event_id).toBe('evt-550e8400');
      expect(result.value.event_type).toBe('order.created');
      expect(result.value.source_domain).toBe('examplecom');
      expect(typeof new Date(result.value.occurred_at).getTime()).toBe('number');
      expect(result.value.payload).toBeUndefined();
    }
  });

  it('rejects non-object inputs', () => {
    expect(parseDomainEventIngest('nope').ok).toBe(false);
    expect(parseDomainEventIngest(null).ok).toBe(false);
    expect(parseDomainEventIngest(undefined).ok).toBe(false);
    expect(parseDomainEventIngest(42).ok).toBe(false);
    expect(parseDomainEventIngest([]).ok).toBe(false);
  });

  it('rejects missing or invalid event_id', () => {
    expect(parseDomainEventIngest({ event_type: 'lead.created', source_domain: 'x.com' }).ok).toBe(
      false,
    );
    expect(
      parseDomainEventIngest({ event_id: '', event_type: 'lead.created', source_domain: 'x.com' })
        .ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ event_id: 42, event_type: 'lead.created', source_domain: 'x.com' })
        .ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({
        event_id: 'x'.repeat(129),
        event_type: 'lead.created',
        source_domain: 'x.com',
      }).ok,
    ).toBe(false);
  });

  it('rejects unsupported event types', () => {
    expect(
      parseDomainEventIngest({ ...base, event_type: 'invalid_event' }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, event_type: '' }).ok,
    ).toBe(false);
  });

  it('rejects missing or invalid source_domain', () => {
    expect(
      parseDomainEventIngest({ ...base, source_domain: undefined }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, source_domain: 'exa mple.com' }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, source_domain: '-example.com' }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, source_domain: 42 }).ok,
    ).toBe(false);
  });

  it('accepts any bounded string occurred_at and defaults when omitted', () => {
    expect(
      parseDomainEventIngest({ ...base, occurred_at: '2026-06-15T12:30:00Z' }).ok,
    ).toBe(true);
    expect(
      parseDomainEventIngest({ ...base, occurred_at: 'not-a-date' }).ok,
    ).toBe(true);
    expect(parseDomainEventIngest({ ...base, occurred_at: '' }).ok).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, occurred_at: 'x'.repeat(65) }).ok,
    ).toBe(false);
    expect(parseDomainEventIngest({ ...base, occurred_at: 42 }).ok).toBe(false);
  });

  it('accepts optional customer_id, lead_id, source_site and rejects oversized ones', () => {
    expect(
      parseDomainEventIngest({
        ...base,
        customer_id: 'cust-1',
        lead_id: 'lead-1',
        source_site: '  https://example.com/page  ',
      }).ok,
    ).toBe(true);
    expect(
      parseDomainEventIngest({ ...base, customer_id: 'x'.repeat(129) }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, lead_id: 'x'.repeat(129) }).ok,
    ).toBe(false);
    expect(
      parseDomainEventIngest({ ...base, source_site: 'x'.repeat(501) }).ok,
    ).toBe(false);
  });

  it('rejects invalid payload', () => {
    expect(parseDomainEventIngest({ ...base, payload: 'nope' }).ok).toBe(false);
    expect(parseDomainEventIngest({ ...base, payload: [1, 2] }).ok).toBe(false);
  });
});
