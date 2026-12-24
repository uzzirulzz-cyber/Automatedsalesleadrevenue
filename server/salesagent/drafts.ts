// server/salesagent/drafts.ts — outreach email draft building
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { bySku } from './catalog.ts';
import { firstName } from './scoring.ts';

export function senderBlock(env: Env): string {
  const n = env.SENDER_NAME || 'PlayBeat Digital';
  return n === 'PlayBeat Digital'
    ? 'PlayBeat Digital · playbeat.digital'
    : `${n}, PlayBeat Digital · playbeat.digital`;
}

export function footer(env: Env): string {
  return `\n\n—\n${env.SENDER_ADDRESS ? env.SENDER_ADDRESS + '\n' : ''}If this isn't relevant, reply STOP and I won't contact you again.`;
}

export function buildDraft(env: Env, lead: any, kind: 'first' | 'fu1' | 'fu2') {
  const p = bySku(lead.primary_sku);
  if (!p) return { error: `primary_sku '${lead.primary_sku}' not in catalog` };
  if (!lead.observation || String(lead.observation).trim().length < 20)
    return { error: 'lead has no verified specific observation (playbook rule 1)' };
  const name = firstName(lead);
  const obs = String(lead.observation).trim().replace(/\.$/, '');
  const benefit = p.outcome.replace(/\.$/, '');
  let subject: string;
  let text: string;
  if (kind === 'first') {
    subject = `${lead.business}: ${p.category.toLowerCase()} idea`;
    text = `Hello ${name},\n\nI came across ${lead.business} — ${obs}.\n\nWe build ready-to-deploy ${p.category.toLowerCase()} systems. For example, ${p.name}: ${benefit}. Delivery is ${p.delivery} end to end.\n\nWorth a 15-minute walkthrough? I can show the exact workflow on your use case.\n\n${senderBlock(env)}`;
  } else if (kind === 'fu1') {
    subject = `Re: ${lead.business}: ${p.category.toLowerCase()} idea`;
    text = `Hello ${name},\n\nQuick addition: I can send a one-page outline of how ${p.name} would map to ${lead.business}. No reply needed if the timing's off — I'll close the loop.\n\n${senderBlock(env)}`;
  } else {
    subject = `Re: ${lead.business}: ${p.category.toLowerCase()} idea`;
    text = `Hello ${name},\n\nLast note from me — if this isn't a priority this quarter I'll leave it here. If it ever moves up the list, ${p.name} takes ${p.delivery} end to end.\n\nGood luck with the year ahead.\n\n${senderBlock(env)}`;
  }
  return { subject, body: text + footer(env), sku: p.sku };
}
