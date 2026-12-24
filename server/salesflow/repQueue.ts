import type {
  DealStage,
  EcosystemState,
  FlowDeal,
  OutreachDraft,
  RepQueue,
  RepQueueItem,
} from '../../src/types.ts';
import { COLLECTED_STATUSES } from './payments.ts';
import { findDeal, findLead, repName } from './lookup.ts';
import { flow, nowIso, round2 } from './state.ts';

export function dealForDraft(state: EcosystemState, draft: OutreachDraft): FlowDeal | undefined {
  if (draft.dealId) return findDeal(state, draft.dealId);
  const lead = findLead(state, draft.leadId);
  return lead?.dealId ? findDeal(state, lead.dealId) : undefined;
}

function toQueueItem(state: EcosystemState, deal: FlowDeal, reason: string, now = nowIso()): RepQueueItem {
  const lead = findLead(state, deal.leadId);
  const due = deal.nextAction?.dueAt;
  return {
    dealId: deal.id,
    leadId: deal.leadId,
    leadName: lead?.name || `Lead #${deal.leadId}`,
    company: lead?.company || '—',
    owner: { repId: deal.repId, name: repName(state, deal.repId) },
    stage: deal.stage,
    source: deal.source,
    currency: deal.currency,
    pipelineValue: deal.pipelineValue,
    score: lead?.score,
    scoreTier: lead?.scoreTier,
    lastActivityAt: deal.lastActivityAt,
    lastActivity: deal.lastActivity,
    nextAction: deal.nextAction,
    reason,
    overdue: Boolean(due && due < now.slice(0, 10)),
    demo: Boolean(deal.demo),
  };
}

const OPEN_STAGES: DealStage[] = ['prospecting', 'qualified', 'quoted', 'awaiting_payment'];

export function buildRepQueue(
  state: EcosystemState,
  options: { repId?: string; now?: string; horizonDays?: number } = {},
): RepQueue {
  const now = options.now || nowIso();
  const today = now.slice(0, 10);
  const horizon = new Date(Date.now() + (options.horizonDays ?? 7) * 86_400_000).toISOString().slice(0, 10);
  const store = flow(state);
  const matchesRep = (deal: FlowDeal) => !options.repId || deal.repId === options.repId;
  const paidDealIds = new Set(
    store.flowPayments
      .filter((payment) => COLLECTED_STATUSES.has(payment.status))
      .map((payment) => payment.dealId),
  );

  const assigned = store.flowDeals.filter((deal) => (options.repId ? deal.repId === options.repId : true));
  const assignedLeads = assigned
    .filter((deal) => OPEN_STAGES.includes(deal.stage))
    .map((deal) => toQueueItem(state, deal, deal.repId ? 'Assigned to you' : 'Unassigned pool', now))
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  const overdueFollowUps = store.flowDeals
    .filter(
      (deal) =>
        matchesRep(deal) &&
        OPEN_STAGES.includes(deal.stage) &&
        deal.nextAction?.dueAt &&
        deal.nextAction.dueAt < today,
    )
    .map((deal) => toQueueItem(state, deal, `Follow-up was due ${deal.nextAction?.dueAt}`, now))
    .sort((a, b) => (a.nextAction?.dueAt || '').localeCompare(b.nextAction?.dueAt || ''));

  const quotesDue = store.flowQuotes
    .filter((quote) => {
      const deal = findDeal(state, quote.dealId);
      return (
        (quote.status === 'approved' || quote.status === 'sent') &&
        !paidDealIds.has(quote.dealId) &&
        (!options.repId || deal?.repId === options.repId) &&
        Boolean((quote.dueAt && quote.dueAt <= horizon) || (quote.validUntil && quote.validUntil <= horizon))
      );
    })
    .map((quote) => {
      const deal = findDeal(state, quote.dealId);
      const base = deal
        ? toQueueItem(state, deal, `Quote ${quote.reference} due ${quote.dueAt || quote.validUntil}`)
        : null;
      return {
        ...(base || ({} as RepQueueItem)),
        dealId: quote.dealId,
        leadId: quote.leadId,
        leadName: base?.leadName || `Lead #${quote.leadId}`,
        company: base?.company || '—',
        owner: base?.owner || { name: 'Unassigned' },
        stage: base?.stage || 'quoted',
        source: base?.source || quote.reference,
        currency: quote.currency,
        pipelineValue: quote.total,
        lastActivityAt: base?.lastActivityAt || quote.createdAt,
        lastActivity: base?.lastActivity || `Quote ${quote.reference} awaiting reply`,
        reason: base?.reason || `Quote ${quote.reference} awaiting reply`,
        overdue: Boolean((quote.dueAt || quote.validUntil) && (quote.dueAt || quote.validUntil)! < today),
        demo: quote.demo,
        quoteId: quote.id,
        reference: quote.reference,
        quoteTotal: quote.total,
        dueAt: quote.dueAt || quote.validUntil,
      };
    });

  const awaitingPayment = store.flowDeals
    .filter((deal) => matchesRep(deal) && deal.stage === 'awaiting_payment' && !paidDealIds.has(deal.id))
    .map((deal) => {
      const openQuote = store.flowQuotes
        .filter(
          (quote) => quote.dealId === deal.id && (quote.status === 'sent' || quote.status === 'approved'),
        )
        .sort((a, b) => b.id - a.id)[0];
      const received = store.flowPayments
        .filter((payment) => payment.dealId === deal.id && COLLECTED_STATUSES.has(payment.status))
        .reduce((sum, payment) => sum + payment.amount, 0);
      return {
        ...toQueueItem(state, deal, 'Awaiting payment'),
        quoteId: openQuote?.id,
        reference: openQuote?.reference,
        amountDue: round2((openQuote?.total ?? deal.pipelineValue) - received),
      };
    });

  const drafts = store.outreachDrafts
    .filter((draft) => draft.status === 'draft')
    .filter((draft) => {
      if (!options.repId) return true;
      const deal = dealForDraft(state, draft);
      return deal?.repId === options.repId;
    })
    .map((draft) => ({
      draftId: draft.id,
      leadId: draft.leadId,
      kind: draft.kind,
      subject: draft.subject,
      createdAt: draft.createdAt,
      demo: draft.demo,
    }));

  return {
    repId: options.repId,
    generatedAt: now,
    assignedLeads,
    overdueFollowUps,
    quotesDue,
    awaitingPayment,
    draftsAwaitingApproval: drafts,
    counts: {
      assignedLeads: assignedLeads.length,
      overdueFollowUps: overdueFollowUps.length,
      quotesDue: quotesDue.length,
      awaitingPayment: awaitingPayment.length,
      draftsAwaitingApproval: drafts.length,
    },
  };
}
