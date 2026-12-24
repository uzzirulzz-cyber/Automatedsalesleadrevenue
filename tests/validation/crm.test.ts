import { describe, expect, it } from 'vitest';
import {
  parseCreateLead,
  parseLeadUpdate,
  parseCampaign,
  parseWhatsAppMessage,
  parsePointsAction,
  parseSettingsPatch,
} from '../../server/requestValidation';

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
    ['contactRole', 120, ' CTO '],
    ['whatsapp', 50, ' +1 555 0100 '],
    ['city', 160, ' Dubai '],
    ['need', 1000, ' Website modernization '],
    ['needEvidence', 2000, ' https://example.com/brief '],
    ['sourceUrl', 2048, ' https://maps.google.com/example '],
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

  it('validates email and WhatsApp contact verification states', () => {
    expect(parseLeadUpdate({ emailStatus: 'verified', whatsappStatus: 'unverified' })).toEqual({ ok: true, value: { emailStatus: 'verified', whatsappStatus: 'unverified' } });
    expect(parseLeadUpdate({ emailStatus: 'bounced' }).ok).toBe(true);
    expect(parseLeadUpdate({ whatsappStatus: 'opted_out' }).ok).toBe(true);
    expect(parseLeadUpdate({ emailStatus: 'guessed' }).ok).toBe(false);
    expect(parseLeadUpdate({ whatsappStatus: 'active' }).ok).toBe(false);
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

  it('accepts persisted lead generation preferences and rejects invalid limits', () => {
    const leadGeneration = { region: 'Dubai, UAE', industry: 'Technology', maxResults: 20, requireEmail: false, requireWhatsApp: true };
    expect(parseSettingsPatch({ leadGeneration })).toEqual({ ok: true, value: { leadGeneration } });
    expect(parseSettingsPatch({ leadGeneration: { ...leadGeneration, maxResults: 21 } }).ok).toBe(false);
    expect(parseSettingsPatch({ leadGeneration: { ...leadGeneration, requireEmail: 'yes' } }).ok).toBe(false);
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
