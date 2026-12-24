import { describe, expect, it } from 'vitest';
import type { LeadStage } from '../../src/types.ts';
import {
  isProbeOrDummyRecord,
  mapAgentStageToLeadStage,
  stableNumericId,
} from '../../server/providers/cloudflare/mapping.ts';

/* ------------------------------------------------------------------ */
/* Cloudflare mapping helpers                                          */
/* ------------------------------------------------------------------ */

describe('isProbeOrDummyRecord', () => {
  it.each([
    ['probe record'],
    ['PENTEST scan'],
    ['exploit attempt'],
    ['validateAgent run'],
    ['verifyProbe entry'],
    ['user@example.com'],
    ['user@mailinator.com'],
    ['flood42@corp.example'],
    ['pb-demo lead'],
  ])('flags %s as a probe/dummy record', (value) => {
    expect(isProbeOrDummyRecord([value])).toBe(true);
  });

  it('flags a probe value anywhere in the fields list and ignores non-strings', () => {
    expect(
      isProbeOrDummyRecord([null, undefined, 123, 'Acme Corp', 'probe'] as unknown as Array<
        string | null | undefined
      >),
    ).toBe(true);
  });

  it('accepts normal business fields', () => {
    expect(isProbeOrDummyRecord([])).toBe(false);
    expect(
      isProbeOrDummyRecord([null, undefined, 123, ''] as unknown as Array<string | null | undefined>),
    ).toBe(false);
    expect(
      isProbeOrDummyRecord([
        'Acme Industrial',
        'ops@playbeat.digital',
        '+923001234567',
        'Karachi',
        'Industrial Automation',
      ]),
    ).toBe(false);
  });
});

describe('mapAgentStageToLeadStage', () => {
  it.each<[string | null | undefined, LeadStage]>([
    ['Deal Won', 'Won'],
    ['fully paid', 'Won'],
    ['payment pending', 'Proposal'],
    ['Quote Generated', 'Proposal'],
    ['proposal sent', 'Proposal'],
    ['qualified', 'Qualified'],
    ['Qualification', 'Qualified'],
    ['Contacted', 'Contacted'],
    ['outreach done', 'Contacted'],
    ['nurture sequence', 'Contacted'],
    ['lost', 'Lost'],
    ['rejected', 'Lost'],
    ['some unknown stage', 'New'],
    ['', 'New'],
    [null, 'New'],
    [undefined, 'New'],
  ])('maps %p to %s', (raw, expected) => {
    expect(mapAgentStageToLeadStage(raw)).toBe(expected);
  });
});

describe('stableNumericId', () => {
  it('passes through positive, safe, numeric ids', () => {
    expect(stableNumericId('PB-L-12345')).toBe(12345);
    expect(stableNumericId('123')).toBe(123);
  });

  it('falls back to the hash path when digits are zero or unsafe', () => {
    // 'PB-L-0' → digits '0' is not > 0
    const zeroish = stableNumericId('PB-L-0');
    expect(zeroish).toBeGreaterThanOrEqual(100000);
    expect(zeroish).toBeLessThanOrEqual(999999);
    // 20-digit number is not a safe integer
    const huge = stableNumericId('99999999999999999999');
    expect(huge).toBeGreaterThanOrEqual(100000);
    expect(huge).toBeLessThanOrEqual(999999);
  });

  it('hashes non-numeric ids deterministically into the 100000–999999 range', () => {
    const first = stableNumericId('lead-alpha-no-digits');
    const second = stableNumericId('lead-alpha-no-digits');
    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(100000);
    expect(first).toBeLessThanOrEqual(999999);
    expect(Number.isInteger(first)).toBe(true);
  });

  it('produces different ids for different inputs (sanity)', () => {
    const a = stableNumericId('alpha');
    const b = stableNumericId('beta');
    // Not strictly guaranteed by the contract, but sha1-based ids differ in practice.
    expect(a === b).toBe(false);
  });
});
