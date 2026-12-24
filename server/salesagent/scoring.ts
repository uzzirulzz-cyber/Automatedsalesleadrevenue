// server/salesagent/scoring.ts — evidence-gated lead scoring
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Comp } from './types.ts';
import { MAXP } from './types.ts';

const LEVEL = { CLAIMED: 0, LOGGED: 1, OWNER: 2, VERIFIED: 3 } as const;
const LEVEL_NAME = ['C0 claimed', 'C1 logged', 'C2 owner-confirmed', 'C3 externally verified'];

export function scoreLead(lead: any, input: Record<keyof typeof MAXP, Comp>) {
  const warnings: string[] = [];
  const detail: any = {};
  let total = 0;
  for (const k of Object.keys(MAXP) as (keyof typeof MAXP)[]) {
    let p = Math.max(0, Math.min(MAXP[k], Number(input?.[k]?.points ?? 0)));
    const ev = input?.[k]?.evidence || '';
    if (p > 0 && !/^https?:\/\//i.test(ev)) {
      warnings.push(`${k}: ${p} pts dropped to 0 — no evidence URL`);
      p = 0;
    }
    if (k === 'authority' && p > 15 && !lead.decision_name) {
      warnings.push('authority capped at 15 — no NAMED decision-maker on lead');
      p = 15;
    }
    detail[k] = { points: p, evidence: ev };
    total += p;
  }
  const stage = total >= 80 ? 'Priority' : total >= 60 ? 'Qualified' : total >= 40 ? 'Nurture' : 'Archive';
  return { total, stage, detail, warnings };
}

export function firstName(lead: any): string {
  return lead.decision_name ? String(lead.decision_name).split(' ')[0] : 'there';
}

export { LEVEL, LEVEL_NAME };
