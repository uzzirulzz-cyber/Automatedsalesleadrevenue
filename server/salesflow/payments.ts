// server/salesflow/payments.ts — payment and refund capture with strict
// idempotency. Replayed webhook deliveries return the original row and never
// add revenue a second time.

import { appendAudit } from '../db.ts';
import type { EcosystemState, FlowDeal, FlowPayment, FlowRefund } from '../../src/types.ts';
import { recordFunnelEvent } from './analytics.ts';
import { logActivity } from './intake.ts';
import { findDeal, findLead, findPayment, findQuote } from './lookup.ts';
import { flow, nextId, normalizeCurrency, nowIso, round2 } from './state.ts';

const PROVIDERS = new Set(['demo', 'manual', 'polar', 'tron']);
const STATUSES = new Set(['confirmed', 'pending', 'failed']);

/**
 * Statuses whose money was actually collected. A refund never erases the
 * collection: it is reported as a separate refund so collected and refunded
 * stay distinguishable and netting happens exactly once.
 */
export const COLLECTED_STATUSES = new Set(['confirmed', 'partially_refunded', 'refunded']);

export type PaymentResult =
  | { ok: true; outcome: 'recorded' | 'duplicate'; payment: FlowPayment; deal: FlowDeal }
  | { ok: false; error: string };

export type RefundResult =
  | { ok: true; outcome: 'recorded' | 'duplicate'; refund: FlowRefund; payment: FlowPayment }
  | { ok: false; error: string };

export function latestCollectionQuote(state: EcosystemState, deal: FlowDeal) {
  return flow(state)
    .flowQuotes.filter(
      (quote) =>
        quote.dealId === deal.id &&
        quote.currency === deal.currency &&
        Boolean(quote.demo) === Boolean(deal.demo) &&
        (quote.status === 'sent' || quote.status === 'approved'),
    )
    .sort((a, b) => b.id - a.id)[0];
}

/** A contract balance is not necessarily due today; later milestones may have future due dates. */
export function dealCollectionBalance(state: EcosystemState, deal: FlowDeal) {
  const quote = latestCollectionQuote(state, deal);
  const total = round2(Math.max(0, quote?.total ?? deal.pipelineValue));
  const net = dealNetCollected(state, deal.id).net;
  return { quote, total, net, remaining: round2(Math.max(0, total - net)) };
}

function applyConfirmedPayment(state: EcosystemState, deal: FlowDeal, payment: FlowPayment, actor: string) {
  const { provider, currency, amount, demo } = payment;
  const lead = findLead(state, deal.leadId);
  // Synthetic money may be logged, but never advances a real deal.
  if (Boolean(deal.demo) === demo && deal.stage !== 'closed_lost') {
    const balance = dealCollectionBalance(state, deal);
    if (balance.total > 0 && balance.remaining === 0) {
      deal.stage = 'closed_won';
      deal.closedAt = deal.closedAt || payment.receivedAt;
      if (lead && lead.stage !== 'Won') lead.stage = 'Won';
    } else if (deal.stage !== 'closed_won') {
      deal.stage = 'awaiting_payment';
    }
  }
  logActivity(
    state,
    deal,
    'payment_confirmed',
    `Payment ${amount} ${currency} confirmed via ${provider}${demo ? ' (synthetic)' : ''}`,
    actor,
  );
  recordFunnelEvent(state, {
    event: 'payment_confirmed',
    source: deal.source,
    campaign: deal.utm?.campaign,
    currency,
    value: amount,
    demo,
  });
  appendAudit(state, actor, `Payment recorded: ${amount} ${currency} on deal #${deal.id}`);
}

function refundedSoFar(state: EcosystemState, paymentId: number): number {
  return flow(state)
    .flowRefunds.filter((refund) => refund.paymentId === paymentId)
    .reduce((sum, refund) => sum + refund.amount, 0);
}

export function recordPayment(state: EcosystemState, raw: unknown, actor: string): PaymentResult {
  if (typeof raw !== 'object' || raw === null)
    return { ok: false, error: 'Payment body must be a JSON object.' };
  const body = raw as Record<string, unknown>;

  const quote = body.quoteId !== undefined ? findQuote(state, Number(body.quoteId)) : undefined;
  const dealId = Number(body.dealId ?? quote?.dealId);
  const deal = findDeal(state, dealId);
  if (!deal) return { ok: false, error: 'Deal not found.' };
  if (quote && quote.dealId !== deal.id) return { ok: false, error: 'Quote belongs to a different deal.' };

  const amount = Number(body.amount ?? quote?.total);
  if (!Number.isFinite(amount) || amount <= 0)
    return { ok: false, error: 'Payment amount must be a positive number.' };

  const currency = normalizeCurrency(body.currency ?? quote?.currency ?? deal.currency);
  const declared = body.currency ?? quote?.currency;
  if (!declared) return { ok: false, error: 'Currency must be stated explicitly for every payment.' };
  if (currency !== deal.currency) {
    return { ok: false, error: `Deal currency is ${deal.currency}; refusing silent currency conversion.` };
  }

  const provider = String(body.provider || 'manual').toLowerCase();
  if (!PROVIDERS.has(provider)) return { ok: false, error: `Unknown payment provider "${provider}".` };
  const status = String(body.status || 'confirmed').toLowerCase();
  if (!STATUSES.has(status)) return { ok: false, error: `Unknown payment status "${status}".` };

  const demo = Boolean(body.demo);
  if (provider === 'demo' && !demo)
    return { ok: false, error: 'Synthetic payments must be marked demo:true.' };

  const externalId = typeof body.externalId === 'string' ? body.externalId.trim().slice(0, 120) : '';
  const idempotencyKey =
    typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim().slice(0, 120) : externalId;

  const payments = flow(state).flowPayments;
  const replay = payments.find(
    (row) =>
      (idempotencyKey && row.idempotencyKey === idempotencyKey) ||
      (externalId && row.externalId === externalId && row.dealId === deal.id),
  );
  if (replay) {
    if (
      replay.dealId !== deal.id ||
      replay.currency !== currency ||
      replay.provider !== provider ||
      replay.amount !== round2(amount) ||
      Boolean(replay.demo) !== demo ||
      (quote && replay.quoteId !== quote.id)
    ) {
      return {
        ok: false,
        error: 'Payment reference already belongs to a different amount, currency, deal or provider.',
      };
    }
    // One verified pending deposit can be promoted to confirmed using its same reference.
    // A later repeat remains idempotent, and an older delivery cannot advance the state.
    if (replay.status === 'pending' && status === 'confirmed') {
      const receivedAt = typeof body.receivedAt === 'string' ? body.receivedAt : nowIso();
      if (receivedAt < replay.receivedAt) return { ok: true, outcome: 'duplicate', payment: replay, deal };
      replay.status = 'confirmed';
      replay.receivedAt = receivedAt;
      replay.recordedAt = nowIso();
      if (typeof body.note === 'string' && body.note.trim()) replay.note = body.note.trim().slice(0, 300);
      applyConfirmedPayment(state, deal, replay, actor);
      return { ok: true, outcome: 'recorded', payment: replay, deal };
    }
    return { ok: true, outcome: 'duplicate', payment: replay, deal };
  }

  const payment: FlowPayment = {
    id: nextId(payments),
    dealId: deal.id,
    provider: provider as FlowPayment['provider'],
    currency,
    amount: round2(amount),
    status: status as FlowPayment['status'],
    receivedAt: typeof body.receivedAt === 'string' ? body.receivedAt : nowIso(),
    recordedAt: nowIso(),
    demo,
  };
  if (quote) {
    payment.quoteId = quote.id;
    payment.reference = quote.reference;
  }
  if (externalId) payment.externalId = externalId;
  if (idempotencyKey) payment.idempotencyKey = idempotencyKey;
  if (typeof body.note === 'string' && body.note.trim()) payment.note = body.note.trim().slice(0, 300);
  payments.push(payment);

  if (status === 'confirmed') {
    applyConfirmedPayment(state, deal, payment, actor);
  } else {
    if (Boolean(deal.demo) === demo && deal.stage !== 'closed_won' && deal.stage !== 'closed_lost') {
      deal.stage = 'awaiting_payment';
    }
    logActivity(
      state,
      deal,
      `payment_${status}`,
      `Payment ${payment.amount} ${currency} ${status} via ${provider}`,
      actor,
    );
    appendAudit(
      state,
      actor,
      `Payment ${status}: ${payment.amount} ${currency} on deal #${deal.id}`,
      'warning',
    );
  }
  return { ok: true, outcome: 'recorded', payment, deal };
}

export function recordRefund(state: EcosystemState, raw: unknown, actor: string): RefundResult {
  if (typeof raw !== 'object' || raw === null)
    return { ok: false, error: 'Refund body must be a JSON object.' };
  const body = raw as Record<string, unknown>;
  const payment = findPayment(state, Number(body.paymentId));
  if (!payment) return { ok: false, error: 'Payment not found.' };
  if (payment.status !== 'confirmed' && payment.status !== 'partially_refunded') {
    return { ok: false, error: `Only confirmed payments can be refunded (status: ${payment.status}).` };
  }

  const externalId = typeof body.externalId === 'string' ? body.externalId.trim().slice(0, 120) : '';
  const idempotencyKey =
    typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim().slice(0, 120) : externalId;
  const refunds = flow(state).flowRefunds;
  const replay = refunds.find(
    (row) =>
      (idempotencyKey && row.idempotencyKey === idempotencyKey) ||
      (externalId && row.externalId === externalId && row.paymentId === payment.id),
  );
  if (replay) return { ok: true, outcome: 'duplicate', refund: replay, payment };

  const currency = normalizeCurrency(body.currency ?? payment.currency);
  if (currency !== payment.currency)
    return { ok: false, error: `Payment currency is ${payment.currency}; refund must match.` };
  const already = refundedSoFar(state, payment.id);
  const amount = Number(body.amount ?? payment.amount - already);
  if (!Number.isFinite(amount) || amount <= 0)
    return { ok: false, error: 'Refund amount must be a positive number.' };
  if (amount + already > payment.amount) {
    return {
      ok: false,
      error: `Refund exceeds the payment: ${already + amount} > ${payment.amount} ${currency}.`,
    };
  }

  const refund: FlowRefund = {
    id: nextId(refunds),
    paymentId: payment.id,
    dealId: payment.dealId,
    currency,
    amount: round2(amount),
    refundedAt: typeof body.refundedAt === 'string' ? body.refundedAt : nowIso(),
    demo: payment.demo,
  };
  if (typeof body.reason === 'string' && body.reason.trim()) refund.reason = body.reason.trim().slice(0, 300);
  if (externalId) refund.externalId = externalId;
  if (idempotencyKey) refund.idempotencyKey = idempotencyKey;
  refunds.push(refund);

  payment.status = refund.amount + already >= payment.amount ? 'refunded' : 'partially_refunded';
  const deal = findDeal(state, payment.dealId);
  if (deal) {
    deal.refundedAmount = round2(deal.refundedAmount + refund.amount);
    logActivity(
      state,
      deal,
      'refund_recorded',
      `Refund ${refund.amount} ${currency} recorded${refund.reason ? ` (${refund.reason})` : ''}`,
      actor,
    );
  }
  recordFunnelEvent(state, {
    event: 'refund_recorded',
    source: deal?.source,
    campaign: deal?.utm?.campaign,
    currency,
    value: refund.amount,
    demo: refund.demo,
  });
  appendAudit(state, actor, `Refund ${refund.amount} ${currency} on payment #${payment.id}`, 'warning');
  return { ok: true, outcome: 'recorded', refund, payment };
}

/** Collected revenue for one deal, net of refunds — the single source of truth for tests. */
export function dealNetCollected(
  state: EcosystemState,
  dealId: number,
): { gross: number; refunded: number; net: number; currency: string } {
  const deal = findDeal(state, dealId);
  const currency = deal?.currency || 'USD';
  const gross = flow(state)
    .flowPayments.filter(
      (payment) =>
        payment.dealId === dealId &&
        payment.currency === currency &&
        Boolean(payment.demo) === Boolean(deal?.demo) &&
        COLLECTED_STATUSES.has(payment.status),
    )
    .reduce((sum, payment) => sum + payment.amount, 0);
  const refunded = flow(state)
    .flowRefunds.filter(
      (refund) =>
        refund.dealId === dealId &&
        refund.currency === currency &&
        Boolean(refund.demo) === Boolean(deal?.demo),
    )
    .reduce((sum, refund) => sum + refund.amount, 0);
  return { gross: round2(gross), refunded: round2(refunded), net: round2(gross - refunded), currency };
}
