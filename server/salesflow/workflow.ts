// server/salesflow/workflow.ts — rep ownership, next actions, deal-term approvals,
// outreach drafts (reusing the sales-agent templates).

import { appendAudit } from '../db.ts';
import { buildDraft, footer, senderBlock } from '../salesagent/drafts.ts';
import type {
  DealStage,
  EcosystemState,
  FlowDeal,
  Lead,
  OutreachDraft,
  OutreachKind,
  SalesRep,
} from '../../src/types.ts';
import { DEAL_STAGES } from '../../src/types.ts';
import { logActivity } from './intake.ts';
import { findDeal, findLead } from './lookup.ts';
import { flow, nextId, normalizeCurrency, nowIso, round2 } from './state.ts';

import { dealForDraft } from './repQueue.ts';
export { buildRepQueue } from './repQueue.ts';
export type WorkflowResult<T> = { ok: true; value: T } | { ok: false; error: string };

export function upsertRep(state: EcosystemState, raw: unknown, actor: string): WorkflowResult<SalesRep> {
  if (typeof raw !== 'object' || raw === null) return { ok: false, error: 'Rep body must be a JSON object.' };
  const body = raw as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  if (!name) return { ok: false, error: 'Rep name is required.' };
  const store = flow(state);
  const id =
    typeof body.id === 'string' && body.id.trim()
      ? body.id.trim().slice(0, 40)
      : `rep-${nextId(store.reps.map((r) => ({ id: Number(r.id.replace(/\D/g, '')) || 0 })))}`;
  const existing = store.reps.find((rep) => rep.id === id);
  if (existing) {
    existing.name = name;
    if (typeof body.email === 'string') existing.email = body.email.trim().slice(0, 160);
    if (typeof body.region === 'string') existing.region = body.region.trim().slice(0, 80);
    if (body.active !== undefined) existing.active = Boolean(body.active);
    appendAudit(state, actor, `Sales rep updated: ${existing.name}`);
    return { ok: true, value: existing };
  }
  const rep: SalesRep = {
    id,
    name,
    active: body.active === undefined ? true : Boolean(body.active),
    demo: Boolean(body.demo),
    createdAt: nowIso(),
  };
  if (typeof body.email === 'string' && body.email.trim()) rep.email = body.email.trim().slice(0, 160);
  if (typeof body.region === 'string' && body.region.trim()) rep.region = body.region.trim().slice(0, 80);
  store.reps.push(rep);
  appendAudit(state, actor, `Sales rep added: ${rep.name}${rep.demo ? ' (demo)' : ''}`);
  return { ok: true, value: rep };
}

export function assignDeal(
  state: EcosystemState,
  dealId: number,
  repId: string,
  actor: string,
): WorkflowResult<FlowDeal> {
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };
  const rep = flow(state).reps.find((row) => row.id === repId);
  if (!rep) return { ok: false, error: `Rep ${repId} not found.` };
  if (!rep.active)
    return { ok: false, error: `Rep ${rep.name} is inactive; reactivate or pick another owner.` };
  deal.repId = rep.id;
  const lead = findLead(state, deal.leadId);
  if (lead) lead.repId = rep.id;
  if (!deal.nextAction) {
    const due = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    deal.nextAction = { text: `First touch by ${rep.name}`, dueAt: due };
  }
  logActivity(state, deal, 'assigned', `Assigned to ${rep.name}`, actor);
  appendAudit(state, actor, `Deal #${deal.id} assigned to ${rep.name}`);
  return { ok: true, value: deal };
}

export function setNextAction(
  state: EcosystemState,
  dealId: number,
  raw: unknown,
  actor: string,
): WorkflowResult<FlowDeal> {
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };
  const body = (raw || {}) as Record<string, unknown>;
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 200) : '';
  if (!text) return { ok: false, error: 'nextAction.text is required.' };
  const dueAt =
    typeof body.dueAt === 'string' && /^\d{4}-\d{2}-\d{2}/.test(body.dueAt)
      ? body.dueAt.slice(0, 10)
      : undefined;
  deal.nextAction = { text, dueAt };
  logActivity(state, deal, 'next_action', `Next action: ${text}${dueAt ? ` (due ${dueAt})` : ''}`, actor);
  return { ok: true, value: deal };
}

export function changeDealStage(
  state: EcosystemState,
  dealId: number,
  raw: unknown,
  actor: string,
): WorkflowResult<FlowDeal> {
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };
  const body = (raw || {}) as Record<string, unknown>;
  const stage = String(body.stage || '') as DealStage;
  if (!DEAL_STAGES.includes(stage)) return { ok: false, error: `Unknown deal stage "${stage}".` };
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 240) : '';
  // Marking a deal won books revenue, so it needs the same approval as term edits.
  if (stage === 'closed_won' && deal.stage !== 'closed_won') {
    const approvalRef = typeof body.approvalRef === 'string' ? body.approvalRef.trim() : '';
    if (!approvalRef) {
      return {
        ok: false,
        error:
          'Closing a deal as won requires an approvalRef (or record the payment via POST /api/flow/payments).',
      };
    }
    deal.termsApproval = { required: true, approvedBy: actor, approvedAt: nowIso(), approvalRef };
  }
  deal.stage = stage;
  if (stage === 'closed_won') deal.closedAt = deal.closedAt || nowIso();
  if (stage === 'closed_lost') {
    deal.lostAt = nowIso();
    deal.lostReason = reason || 'not recorded';
  }
  const lead = findLead(state, deal.leadId);
  if (lead) {
    if (stage === 'closed_won') lead.stage = 'Won';
    else if (stage === 'closed_lost') lead.stage = 'Lost';
    else if (stage === 'qualified') lead.stage = 'Qualified';
    else if (stage === 'quoted' || stage === 'awaiting_payment') lead.stage = 'Proposal';
  }
  logActivity(state, deal, 'stage_change', `Stage → ${stage}${reason ? ` (${reason})` : ''}`, actor);
  appendAudit(state, actor, `Deal #${deal.id} stage → ${stage}`);
  return { ok: true, value: deal };
}

/** Value and currency are deal terms: an approval reference is mandatory. */
export function changeDealTerms(
  state: EcosystemState,
  dealId: number,
  raw: unknown,
  actor: string,
): WorkflowResult<FlowDeal> {
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };
  const body = (raw || {}) as Record<string, unknown>;
  const approvalRef = typeof body.approvalRef === 'string' ? body.approvalRef.trim().slice(0, 120) : '';
  if (!approvalRef)
    return { ok: false, error: 'Changing deal terms requires operator approval (approvalRef).' };
  if (deal.stage === 'closed_won')
    return { ok: false, error: 'Closed-won terms are locked; refund or amend via a new deal.' };

  if (body.pipelineValue !== undefined) {
    const value = Number(body.pipelineValue);
    if (!Number.isFinite(value) || value < 0 || value > 1e12)
      return { ok: false, error: 'pipelineValue must be a non-negative number.' };
    deal.pipelineValue = round2(value);
  }
  if (body.currency !== undefined) {
    const currency = normalizeCurrency(body.currency);
    const paid = flow(state).flowPayments.filter(
      (payment) => payment.dealId === deal.id && payment.status === 'confirmed',
    );
    if (paid.length && paid.some((payment) => payment.currency !== currency)) {
      return {
        ok: false,
        error: `Deal already has ${paid[0].currency} revenue; currency cannot be switched.`,
      };
    }
    deal.currency = currency;
  }
  deal.termsApproval = {
    required: true,
    approvedBy: actor,
    approvedAt: nowIso(),
    approvalRef,
    note: typeof body.note === 'string' ? body.note.slice(0, 300) : undefined,
  };
  logActivity(
    state,
    deal,
    'terms_change',
    `Terms updated to ${deal.pipelineValue} ${deal.currency} (approved ${approvalRef})`,
    actor,
  );
  appendAudit(state, actor, `Deal #${deal.id} terms changed (${approvalRef})`, 'warning');
  return { ok: true, value: deal };
}

function agentDraft(env: unknown, lead: Lead, kind: OutreachKind) {
  if (kind === 'manual') return null;
  try {
    const mapped = {
      business: lead.company && lead.company !== '—' ? lead.company : lead.name,
      observation: lead.notes || '',
      decision_name: lead.name,
      primary_sku: (lead as { primarySku?: string }).primarySku,
    };
    const result = buildDraft(env as never, mapped, kind);
    return 'error' in result ? null : result;
  } catch {
    return null;
  }
}

function fallbackDraft(env: unknown, lead: Lead, kind: OutreachKind): { subject: string; body: string } {
  const target = lead.company && lead.company !== '—' ? lead.company : lead.name;
  const who = lead.name ? String(lead.name).split(' ')[0] : 'there';
  const observation = (lead.notes || '').trim().replace(/\.$/, '');
  const opener = observation
    ? `I noticed ${observation.slice(0, 240)}.`
    : `I have been looking at ${target} and see a fit with what we build.`;
  const subject =
    kind === 'first'
      ? `${target}: quick idea`
      : kind === 'manual'
        ? `${target}: follow-up`
        : `Re: ${target}: quick idea`;
  const ask =
    kind === 'fu2'
      ? 'If the timing is off I will stop here — happy to pick it up later.'
      : 'Worth a 15-minute walkthrough on your use case?';
  const body = `Hello ${who},\n\n${opener}\n\n${ask}\n\n${senderBlock(env as never)}${footer(env as never)}`;
  return { subject, body };
}

export function createOutreachDraft(
  state: EcosystemState,
  raw: unknown,
  env: unknown,
  actor: string,
): WorkflowResult<{ draft: OutreachDraft; warning?: string }> {
  const body = (raw || {}) as Record<string, unknown>;
  const lead = findLead(state, Number(body.leadId));
  if (!lead) return { ok: false, error: 'Lead not found.' };
  if (lead.optOut || lead.consent?.status === 'denied') {
    return { ok: false, error: 'This contact has opted out; outreach drafts are not allowed.' };
  }
  const kind = (['first', 'fu1', 'fu2', 'manual'] as const).includes(body.kind as OutreachKind)
    ? (body.kind as OutreachKind)
    : 'first';

  let subject: string;
  let text: string;
  let aiGenerated = false;
  const agent = agentDraft(env, lead, kind);
  if (agent) {
    subject = agent.subject;
    text = agent.body;
    aiGenerated = true;
  } else if (kind === 'manual') {
    subject = typeof body.subject === 'string' ? body.subject.trim().slice(0, 200) : '';
    text = typeof body.body === 'string' ? body.body.trim().slice(0, 8000) : '';
    if (!subject || !text) return { ok: false, error: 'Manual drafts need both subject and body.' };
  } else {
    const draft = fallbackDraft(env, lead, kind);
    subject = draft.subject;
    text = draft.body;
  }

  const store = flow(state);
  const draft: OutreachDraft = {
    id: nextId(store.outreachDrafts),
    leadId: lead.id,
    kind,
    channel: typeof body.channel === 'string' ? body.channel.trim().slice(0, 40) || 'email' : 'email',
    subject,
    body: text,
    status: 'draft',
    aiGenerated,
    createdBy: actor,
    createdAt: nowIso(),
    demo: Boolean(lead.demo),
  };
  const deal = findDeal(state, lead.dealId || 0);
  if (deal) {
    draft.dealId = deal.id;
    logActivity(
      state,
      deal,
      'draft_created',
      `Outreach draft "${subject}" awaiting operator approval`,
      actor,
    );
  }
  store.outreachDrafts.push(draft);
  appendAudit(state, actor, `Outreach draft ${draft.id} created (awaiting approval)`);
  const warning =
    lead.consent?.status === 'granted'
      ? undefined
      : 'Consent is not recorded — the draft can be approved but never marked sent.';
  return { ok: true, value: { draft, warning } };
}

export function approveOutreachDraft(
  state: EcosystemState,
  id: number,
  raw: unknown,
  actor: string,
): WorkflowResult<OutreachDraft> {
  const draft = flow(state).outreachDrafts.find((row) => row.id === id);
  if (!draft) return { ok: false, error: 'Draft not found.' };
  if (draft.status === 'approved' || draft.status === 'sent') return { ok: true, value: draft };
  if (draft.status === 'rejected') return { ok: false, error: 'Rejected drafts must be recreated.' };
  const body = (raw || {}) as Record<string, unknown>;
  const approvalRef = typeof body.approvalRef === 'string' ? body.approvalRef.trim().slice(0, 120) : '';
  if (!approvalRef) return { ok: false, error: 'Approving outreach requires an approvalRef.' };
  draft.status = 'approved';
  draft.approvedBy = actor;
  draft.approvedAt = nowIso();
  draft.approvalRef = approvalRef;
  const deal = dealForDraft(state, draft);
  if (deal) logActivity(state, deal, 'draft_approved', `Draft ${draft.id} approved (${approvalRef})`, actor);
  appendAudit(state, actor, `Outreach draft ${draft.id} approved (${approvalRef})`);
  return { ok: true, value: draft };
}

export function rejectOutreachDraft(
  state: EcosystemState,
  id: number,
  actor: string,
): WorkflowResult<OutreachDraft> {
  const draft = flow(state).outreachDrafts.find((row) => row.id === id);
  if (!draft) return { ok: false, error: 'Draft not found.' };
  draft.status = 'rejected';
  const deal = draft.dealId ? findDeal(state, draft.dealId) : undefined;
  if (deal) logActivity(state, deal, 'draft_rejected', `Draft ${draft.id} rejected`, actor);
  return { ok: true, value: draft };
}

/**
 * Records that an approved draft went out. Nothing is transmitted here: live
 * outreach stays behind the existing /api/sales rails and needs explicit approval.
 */
export function markOutreachSent(
  state: EcosystemState,
  id: number,
  actor: string,
): WorkflowResult<OutreachDraft> {
  const draft = flow(state).outreachDrafts.find((row) => row.id === id);
  if (!draft) return { ok: false, error: 'Draft not found.' };
  if (draft.status === 'sent') return { ok: true, value: draft };
  if (draft.status !== 'approved')
    return { ok: false, error: 'Only operator-approved drafts can be marked sent.' };
  const lead = findLead(state, draft.leadId);
  if (!lead) return { ok: false, error: 'Lead not found.' };
  if (lead.optOut) return { ok: false, error: 'Contact opted out — sending is blocked.' };
  if (lead.consent?.status !== 'granted') {
    return { ok: false, error: 'Outreach requires recorded consent (consent.status must be "granted").' };
  }
  draft.status = 'sent';
  draft.sentAt = nowIso();
  lead.lastActivityAt = nowIso();
  if (lead.stage === 'New') lead.stage = 'Contacted';
  const deal = draft.dealId ? findDeal(state, draft.dealId) : undefined;
  if (deal) {
    if (deal.stage === 'prospecting') deal.stage = 'qualified';
    deal.nextAction = {
      text: 'Follow up on sent outreach',
      dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
    };
    logActivity(state, deal, 'outreach_sent', `Draft ${draft.id} marked sent by ${actor}`, actor);
  }
  appendAudit(state, actor, `Outreach draft ${draft.id} marked sent (manual confirmation)`);
  return { ok: true, value: draft };
}
