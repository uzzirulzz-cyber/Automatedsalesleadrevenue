import crypto from 'node:crypto';
import type { LeadStage } from '../../../src/types.ts';

/**
 * Probe/dummy-record detection and stable ID/stage mapping helpers for the
 * Cloudflare ecosystem extraction. Extracted verbatim from the former
 * monolithic server/cloudflare.ts.
 */
export const PROBE_TEST_PATTERN =
  /(probe|pentest|exploit|validateagent|verifyprobe|flood\d*@|matrix\d*@|@example\.com|@maildrop\.cc|@mailinator\.com|sandbox-verify|^pb-demo)/i;

export function isProbeOrDummyRecord(fields: Array<string | null | undefined>): boolean {
  return fields.some((f) => typeof f === 'string' && PROBE_TEST_PATTERN.test(f));
}

export function mapAgentStageToLeadStage(rawStage: string | null | undefined): LeadStage {
  const s = (rawStage || '').toLowerCase();
  if (s.includes('won') || s.includes('paid')) return 'Won';
  if (s.includes('payment') || s.includes('quote') || s.includes('proposal')) return 'Proposal';
  if (s.includes('qualif')) return 'Qualified';
  if (s.includes('contact') || s.includes('outreach') || s.includes('nurture')) return 'Contacted';
  if (s.includes('lost') || s.includes('reject')) return 'Lost';
  return 'New';
}

export function stableNumericId(externalId: string): number {
  const digits = externalId.replace(/\D/g, '');
  if (digits) {
    const n = Number(digits);
    if (Number.isSafeInteger(n) && n > 0) return n;
  }
  const hash = crypto.createHash('sha1').update(externalId).digest().readUInt32BE(0);
  return 100000 + (hash % 899999);
}
