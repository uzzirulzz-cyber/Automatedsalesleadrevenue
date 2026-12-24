// server/salesflow/intake.ts — lead capture from forms, imports and integrations.
// Deduplicates on a stable key, preserves first-touch source/UTM, records consent
// and opt-out, and scores every lead with explainable rules.

import { appendAudit } from '../db.ts';
import type {
  ConsentRecord,
  EcosystemState,
  FlowDeal,
  Lead,
  LeadScoreResult,
  UtmParams,
} from '../../src/types.ts';
import { recordFunnelEvent } from './analytics.ts';
import { scoreLeadRules, stageForScore } from './scoring.ts';
import { findDealByLead, findLead } from './lookup.ts';
import { flow, nextId, normalizeCurrency, nowIso, round2 } from './state.ts';

export interface IntakeInput {
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
  country?: string;
  industry?: string;
  website?: string;
  notes?: string;
  source?: string;
  utm?: UtmParams;
  consent?: ConsentRecord;
  dealValue?: number;
  currency?: string;
  repId?: string;
  demo?: boolean;
  externalId?: string;
}

export type IntakeResult =
  | {
      ok: true;
      outcome: 'created' | 'duplicate';
      lead: Lead;
      deal: FlowDeal;
      score: LeadScoreResult;
      firstTouchPreserved: boolean;
      warnings: string[];
    }
  | { ok: false; error: string };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function clean(value: unknown, max = 160): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeEmail(value: unknown): string {
  return clean(value, 160).toLowerCase();
}

/** Stable identity key: email first, then company+domain for email-less imports. */
export function dedupeKeyFor(input: { email?: string; company?: string; website?: string }): string {
  const email = normalizeEmail(input.email);
  if (email && EMAIL_RE.test(email)) return `email:${email}`;
  const company = clean(input.company)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  const domain = clean(input.website)
    .replace(/^https?:\/\//i, '')
    .replace(/^www\./i, '')
    .split('/')[0]
    .toLowerCase();
  if (company && domain) return `company:${company}|domain:${domain}`;
  if (email) return `email:${email}`;
  return company ? `company:${company}` : '';
}

function sanitizeUtm(raw: unknown): UtmParams | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const out: UtmParams = {};
  for (const key of ['source', 'medium', 'campaign', 'term', 'content', 'landingPath'] as const) {
    const value = clean(r[key], 120);
    if (value) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function sanitizeConsent(raw: unknown): ConsentRecord | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  const status = clean(r.status).toLowerCase();
  if (status !== 'granted' && status !== 'denied') return undefined;
  return {
    status,
    at: clean(r.at, 40) || nowIso(),
    evidence: clean(r.evidence, 240) || undefined,
  };
}

export function logActivity(
  state: EcosystemState,
  deal: FlowDeal,
  kind: string,
  summary: string,
  actor = 'PlayBeat Admin',
): void {
  const ts = nowIso();
  deal.activities.push({ at: ts, kind, summary, actor });
  if (deal.activities.length > 40) deal.activities.splice(0, deal.activities.length - 40);
  deal.lastActivityAt = ts;
  deal.lastActivity = summary;
  deal.updatedAt = ts;
}

function createDeal(state: EcosystemState, lead: Lead, currency: string): FlowDeal {
  const store = flow(state);
  const ts = nowIso();
  const deal: FlowDeal = {
    id: nextId(store.flowDeals),
    leadId: lead.id,
    stage: 'prospecting',
    currency,
    pipelineValue: round2(lead.dealValue || 0),
    source: lead.source || 'unknown',
    createdAt: ts,
    updatedAt: ts,
    lastActivityAt: ts,
    lastActivity: `Lead captured from ${lead.source || 'unknown source'}`,
    activities: [
      { at: ts, kind: 'created', summary: `Lead captured from ${lead.source || 'unknown source'}` },
    ],
    refundedAmount: 0,
    demo: Boolean(lead.demo),
  };
  if (lead.utm) deal.utm = lead.utm;
  if (lead.repId) deal.repId = lead.repId;
  store.flowDeals.push(deal);
  lead.dealId = deal.id;
  return deal;
}

export function captureLead(state: EcosystemState, raw: unknown, actor = 'PlayBeat Admin'): IntakeResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'Intake body must be a JSON object.' };
  }
  const input = raw as IntakeInput;
  const email = normalizeEmail(input.email);
  const company = clean(input.company, 120);
  const name = clean(input.name, 120);
  if (email && !EMAIL_RE.test(email)) return { ok: false, error: 'Email address is not valid.' };
  if (!email && !company) return { ok: false, error: 'Intake needs an email address or a company name.' };

  const key = dedupeKeyFor({ email, company, website: input.website });
  if (!key) return { ok: false, error: 'Could not derive a stable identity for this lead.' };

  const demo = Boolean(input.demo);
  const utm = sanitizeUtm(input.utm);
  const consent = sanitizeConsent(input.consent);
  const existing =
    state.leads.find((lead) => lead.dedupeKey === key) ||
    (email ? state.leads.find((lead) => normalizeEmail(lead.email) === email) : undefined) ||
    findLeadByExactCompany(state, company);

  if (existing) {
    return touchExisting(
      state,
      existing,
      { email, name, company, consent, notes: clean(input.notes, 2000), utm },
      actor,
    );
  }

  const currency = normalizeCurrency(input.currency);
  const leadRow: Lead = {
    id: nextId(state.leads),
    name: name || company || email,
    company: company || '—',
    email,
    phone: clean(input.phone, 40) || '—',
    country: clean(input.country, 80) || 'Global',
    industry: clean(input.industry, 80) || 'Technology',
    stage: 'New',
    score: 0,
    dealValue: Math.max(0, round2(Number(input.dealValue || 0))),
    enriched: false,
    whatsappVerified: false,
    notes: clean(input.notes, 2000),
    followUp: '',
    createdAt: new Date().toISOString().slice(0, 10),
    source: clean(input.source, 60) || utm?.source || 'website-form',
    website: clean(input.website, 160) || undefined,
    dedupeKey: key,
    utm,
    consent: consent || { status: 'unknown' },
    optOut: consent?.status === 'denied',
    demo,
    lastActivityAt: nowIso(),
    currency,
  };
  if (input.repId && flow(state).reps.some((rep) => rep.id === input.repId)) leadRow.repId = input.repId;
  if (input.externalId) leadRow.externalId = clean(input.externalId, 80);

  const score = scoreLeadRules(leadRow);
  leadRow.score = score.total;
  leadRow.scoreSignals = score.signals;
  leadRow.scoreTier = score.tier;
  leadRow.scoreMethod = score.method;
  leadRow.stage = stageForScore(score.total);

  state.leads.unshift(leadRow);
  const deal = createDeal(state, leadRow, currency);
  if (deal.repId === undefined && leadRow.repId) deal.repId = leadRow.repId;
  recordFunnelEvent(state, {
    event: 'lead_submitted',
    source: leadRow.source,
    campaign: leadRow.utm?.campaign,
    currency,
    value: deal.pipelineValue,
    demo,
  });
  const warnings = consentWarnings(leadRow.consent);
  appendAudit(state, actor, `Lead captured: ${leadRow.company || leadRow.name} (${leadRow.source})`);
  return { ok: true, outcome: 'created', lead: leadRow, deal, score, firstTouchPreserved: false, warnings };
}

function findLeadByExactCompany(state: EcosystemState, company: string): Lead | undefined {
  if (!company) return undefined;
  const target = company.toLowerCase();
  return state.leads.find(
    (lead) =>
      lead.dedupeKey && lead.dedupeKey.startsWith('company:') && lead.company.toLowerCase() === target,
  );
}

function touchExisting(
  state: EcosystemState,
  lead: Lead,
  incoming: {
    email: string;
    name: string;
    company: string;
    consent?: ConsentRecord;
    notes: string;
    utm?: UtmParams;
  },
  actor: string,
): IntakeResult {
  const warnings: string[] = [];
  // First-touch attribution wins: source and UTM are never overwritten by a later form post.
  const firstTouchPreserved = Boolean(
    (incoming.utm && (incoming.utm.campaign || incoming.utm.source)) || incoming.company || incoming.email,
  );
  if (incoming.notes && !lead.notes.includes(incoming.notes)) {
    lead.notes = `${lead.notes} | ${incoming.notes}`.slice(0, 4000);
  }
  if (!lead.email && incoming.email) lead.email = incoming.email;
  if (incoming.consent) {
    if (incoming.consent.status === 'denied') {
      lead.consent = incoming.consent;
      lead.optOut = true;
      warnings.push('Consent withdrawn — outreach drafts for this lead are blocked.');
    } else if (lead.consent?.status !== 'granted') {
      lead.consent = incoming.consent;
    } else if (lead.consent.status === 'granted' && incoming.consent.status === 'granted') {
      lead.consent = { ...lead.consent, at: incoming.consent.at || lead.consent.at };
    }
  }
  lead.lastActivityAt = nowIso();

  const deal = findDealByLead(state, lead.id) || createDeal(state, lead, lead.currency || 'USD');
  if (lead.optOut) {
    deal.nextAction = { text: 'Do not contact (opt-out recorded)' };
    flow(state)
      .outreachDrafts.filter(
        (draft) => draft.leadId === lead.id && (draft.status === 'draft' || draft.status === 'approved'),
      )
      .forEach((draft) => {
        draft.status = 'rejected';
      });
  }
  recordFunnelEvent(state, {
    event: 'lead_deduped',
    source: deal.source,
    campaign: deal.utm?.campaign,
    currency: deal.currency,
    demo: Boolean(lead.demo),
  });
  logActivity(
    state,
    deal,
    'duplicate_capture',
    'Repeat intake merged; first-touch source and UTM preserved.',
    actor,
  );
  const score = scoreLeadRules(lead);
  lead.score = score.total;
  lead.scoreSignals = score.signals;
  lead.scoreTier = score.tier;
  lead.scoreMethod = score.method;
  warnings.push(...consentWarnings(lead.consent));
  appendAudit(state, actor, `Duplicate lead merged: ${lead.company || lead.name}`);
  return { ok: true, outcome: 'duplicate', lead, deal, score, firstTouchPreserved, warnings };
}

function consentWarnings(consent?: ConsentRecord): string[] {
  if (!consent || consent.status === 'unknown') {
    return ['Consent not recorded — outreach needs an explicit grant before sending.'];
  }
  return [];
}

export interface ImportOptions {
  requireConsent?: boolean;
  source?: string;
  demo?: boolean;
}

export interface ImportResult {
  created: number;
  duplicates: number;
  rejected: Array<{ index: number; error: string }>;
  leads: Array<{ leadId: number; dealId: number; outcome: string }>;
}

export function importLeads(
  state: EcosystemState,
  rawItems: unknown,
  options: ImportOptions,
  actor: string,
): ImportResult {
  const items = Array.isArray(rawItems) ? rawItems : [rawItems];
  const result: ImportResult = { created: 0, duplicates: 0, rejected: [], leads: [] };
  for (const [index, item] of items.entries()) {
    if (typeof item !== 'object' || item === null) {
      result.rejected.push({ index, error: 'Item must be an object.' });
      continue;
    }
    const record = item as IntakeInput;
    const consent = sanitizeConsent(record.consent);
    if (options.requireConsent && consent?.status !== 'granted') {
      result.rejected.push({
        index,
        error: 'Authorized import requires recorded consent (consent.status must be "granted").',
      });
      continue;
    }
    const payload: IntakeInput = {
      ...record,
      source: clean(record.source, 60) || options.source || 'import',
      consent,
      demo: options.demo ?? record.demo,
    };
    const captured = captureLead(state, payload, actor);
    if (!captured.ok) {
      result.rejected.push({ index, error: captured.error });
      continue;
    }
    if (captured.outcome === 'created') result.created += 1;
    else result.duplicates += 1;
    result.leads.push({ leadId: captured.lead.id, dealId: captured.deal.id, outcome: captured.outcome });
  }
  return result;
}

export function recordOptOut(
  state: EcosystemState,
  leadId: number,
  reason: string,
  actor: string,
): { ok: boolean; error?: string } {
  const lead = findLead(state, leadId);
  if (!lead) return { ok: false, error: 'Lead not found.' };
  lead.optOut = true;
  lead.consent = { status: 'denied', at: nowIso(), evidence: reason.slice(0, 240) };
  lead.lastActivityAt = nowIso();
  const deal = findDealByLead(state, lead.id);
  if (deal) {
    deal.nextAction = { text: 'Do not contact (opt-out recorded)' };
    logActivity(state, deal, 'opt_out', reason || 'Opt-out recorded', actor);
  }
  flow(state)
    .outreachDrafts.filter(
      (draft) => draft.leadId === leadId && (draft.status === 'draft' || draft.status === 'approved'),
    )
    .forEach((draft) => {
      draft.status = 'rejected';
    });
  appendAudit(state, actor, `Opt-out recorded for lead #${leadId}`, 'warning');
  return { ok: true };
}
