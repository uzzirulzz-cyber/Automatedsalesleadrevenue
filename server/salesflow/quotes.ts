// server/salesflow/quotes.ts — quote lifecycle with an operator approval gate.
// A quote is a pricing commitment, so it can never reach a customer without an
// explicit approval reference; revising terms revokes that approval.

import { appendAudit } from '../db.ts';
import type { EcosystemState, FlowQuote, QuoteLineItem } from '../../src/types.ts';
import { recordFunnelEvent } from './analytics.ts';
import { logActivity } from './intake.ts';
import { findDeal, findLead } from './lookup.ts';
import { dayOf, flow, nextId, normalizeCurrency, nowIso, round2 } from './state.ts';

export type QuoteResult = { ok: true; quote: FlowQuote } | { ok: false; error: string };

function makeReference(state: EcosystemState): string {
  const day = dayOf().replace(/-/g, '');
  const prefix = `PF-${day}-`;
  const used = flow(state).flowQuotes.filter((quote) => quote.reference.startsWith(prefix)).length;
  return `${prefix}${String(used + 1).padStart(3, '0')}`;
}

export function quoteTotals(
  items: QuoteLineItem[],
  discountPct: number,
): { subtotal: number; total: number } {
  const subtotal = round2(items.reduce((sum, item) => sum + item.qty * item.unitPrice, 0));
  const total = round2(subtotal * (1 - discountPct / 100));
  return { subtotal, total };
}

function parseItems(raw: unknown): { items?: QuoteLineItem[]; error?: string } {
  if (!Array.isArray(raw) || !raw.length) return { error: 'Quote needs at least one line item.' };
  if (raw.length > 50) return { error: 'Quote line items are capped at 50.' };
  const items: QuoteLineItem[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) return { error: 'Each line item must be an object.' };
    const row = entry as Record<string, unknown>;
    const label = typeof row.label === 'string' ? row.label.trim().slice(0, 160) : '';
    const qty = Number(row.qty);
    const unitPrice = Number(row.unitPrice);
    if (!label) return { error: 'Each line item needs a label.' };
    if (!Number.isFinite(qty) || qty <= 0 || qty > 10000)
      return { error: 'Line item qty must be between 1 and 10,000.' };
    if (!Number.isFinite(unitPrice) || unitPrice < 0 || unitPrice > 1e9)
      return { error: 'Line item unitPrice must be a finite non-negative number.' };
    const item: QuoteLineItem = { label, qty: Math.round(qty), unitPrice: round2(unitPrice) };
    if (typeof row.sku === 'string' && row.sku.trim()) item.sku = row.sku.trim().slice(0, 60);
    items.push(item);
  }
  return { items };
}

function isoDay(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^\d{4}-\d{2}-\d{2}/.test(trimmed) ? trimmed.slice(0, 10) : undefined;
}

export function createQuote(state: EcosystemState, raw: unknown, actor: string): QuoteResult {
  if (typeof raw !== 'object' || raw === null)
    return { ok: false, error: 'Quote body must be a JSON object.' };
  const body = raw as Record<string, unknown>;
  const deal = findDeal(state, Number(body.dealId));
  if (!deal) return { ok: false, error: 'Deal not found.' };
  if (deal.stage === 'closed_won') return { ok: false, error: 'Deal is already closed won.' };
  if (deal.stage === 'closed_lost')
    return { ok: false, error: 'Deal is closed lost; reopen it before quoting.' };

  const { items, error } = parseItems(body.items);
  if (!items) return { ok: false, error: error || 'Invalid line items.' };

  const discountPct = Number(body.discountPct || 0);
  if (!Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {
    return { ok: false, error: 'discountPct must be between 0 and 100.' };
  }
  const currency = normalizeCurrency(body.currency || deal.currency);
  if (body.currency && normalizeCurrency(body.currency) !== deal.currency) {
    return { ok: false, error: `Deal currency is ${deal.currency}; quote currency must match.` };
  }
  const { subtotal, total } = quoteTotals(items, discountPct);
  const ts = nowIso();
  const quote: FlowQuote = {
    id: nextId(flow(state).flowQuotes),
    reference: makeReference(state),
    dealId: deal.id,
    leadId: deal.leadId,
    currency,
    items,
    subtotal,
    discountPct,
    total,
    status: 'pending_approval',
    approvalRequired: true,
    createdBy: actor,
    createdAt: ts,
    demo: Boolean(deal.demo),
  };
  const validUntil = isoDay(body.validUntil);
  if (validUntil) quote.validUntil = validUntil;
  const dueAt = isoDay(body.dueAt);
  if (dueAt) quote.dueAt = dueAt;

  flow(state).flowQuotes.push(quote);
  deal.stage = 'quoted';
  deal.pipelineValue = total;
  logActivity(
    state,
    deal,
    'quote_created',
    `Quote ${quote.reference} drafted for ${total} ${currency} — awaiting operator approval`,
    actor,
  );
  appendAudit(state, actor, `Quote ${quote.reference} created (pending approval)`);
  return { ok: true, quote };
}

export function approveQuote(state: EcosystemState, id: number, raw: unknown): QuoteResult {
  const body = (raw || {}) as Record<string, unknown>;
  const quote = flow(state).flowQuotes.find((row) => row.id === id);
  if (!quote) return { ok: false, error: 'Quote not found.' };
  if (quote.status === 'approved' || quote.status === 'sent') return { ok: true, quote };
  if (quote.status !== 'pending_approval')
    return { ok: false, error: `Quote is ${quote.status}; only pending_approval quotes can be approved.` };
  const approvalRef = typeof body.approvalRef === 'string' ? body.approvalRef.trim().slice(0, 120) : '';
  if (!approvalRef)
    return {
      ok: false,
      error: 'Approval requires a reference (approvalRef) naming who approved the pricing.',
    };
  const actor =
    typeof body.approvedBy === 'string' && body.approvedBy.trim()
      ? body.approvedBy.trim().slice(0, 80)
      : 'PlayBeat Admin';

  quote.status = 'approved';
  quote.approvedBy = actor;
  quote.approvedAt = nowIso();
  quote.approvalRef = approvalRef;

  const deal = findDeal(state, quote.dealId);
  if (deal) {
    deal.termsApproval = {
      required: true,
      approvedBy: actor,
      approvedAt: quote.approvedAt,
      approvalRef,
      note: typeof body.note === 'string' ? body.note.slice(0, 300) : undefined,
    };
    logActivity(
      state,
      deal,
      'quote_approved',
      `Quote ${quote.reference} approved by ${actor} (${approvalRef})`,
      actor,
    );
  }
  appendAudit(state, actor, `Quote ${quote.reference} approved (${approvalRef})`);
  return { ok: true, quote };
}

export function sendQuote(state: EcosystemState, id: number, actor: string): QuoteResult {
  const quote = flow(state).flowQuotes.find((row) => row.id === id);
  if (!quote) return { ok: false, error: 'Quote not found.' };
  if (quote.status === 'sent') return { ok: true, quote };
  if (quote.status !== 'approved') {
    return {
      ok: false,
      error: 'Operator approval is required before a quote (a pricing commitment) can be sent.',
    };
  }
  quote.status = 'sent';
  quote.sentAt = nowIso();
  const deal = findDeal(state, quote.dealId);
  if (deal) {
    deal.stage = 'awaiting_payment';
    deal.pipelineValue = quote.total;
    logActivity(
      state,
      deal,
      'quote_sent',
      `Quote ${quote.reference} sent (${quote.total} ${quote.currency})`,
      actor,
    );
  }
  const lead = deal ? findLead(state, deal.leadId) : findLead(state, quote.leadId);
  if (lead) lead.stage = 'Proposal';
  recordFunnelEvent(state, {
    event: 'quote_sent',
    source: deal?.source,
    campaign: deal?.utm?.campaign,
    currency: quote.currency,
    value: quote.total,
    demo: quote.demo,
  });
  appendAudit(state, actor, `Quote ${quote.reference} sent`);
  return { ok: true, quote };
}

/** Term edits revoke any standing approval so the new price needs a fresh sign-off. */
export function reviseQuote(state: EcosystemState, id: number, raw: unknown, actor: string): QuoteResult {
  const quote = flow(state).flowQuotes.find((row) => row.id === id);
  if (!quote) return { ok: false, error: 'Quote not found.' };
  if (quote.status === 'sent')
    return { ok: false, error: 'Sent quotes are immutable; issue a revision quote instead.' };
  const body = (raw || {}) as Record<string, unknown>;
  if (body.items !== undefined) {
    const parsed = parseItems(body.items);
    if (!parsed.items) return { ok: false, error: parsed.error || 'Invalid line items.' };
    quote.items = parsed.items;
  }
  if (body.discountPct !== undefined) {
    const discount = Number(body.discountPct);
    if (!Number.isFinite(discount) || discount < 0 || discount > 100)
      return { ok: false, error: 'discountPct must be between 0 and 100.' };
    quote.discountPct = discount;
  }
  if (body.dueAt !== undefined) {
    const dueAt = isoDay(body.dueAt);
    if (dueAt) quote.dueAt = dueAt;
  }
  if (body.validUntil !== undefined) {
    const validUntil = isoDay(body.validUntil);
    if (validUntil) quote.validUntil = validUntil;
  }
  const totals = quoteTotals(quote.items, quote.discountPct);
  quote.subtotal = totals.subtotal;
  quote.total = totals.total;
  quote.status = 'pending_approval';
  delete quote.approvedBy;
  delete quote.approvedAt;
  delete quote.approvalRef;
  const deal = findDeal(state, quote.dealId);
  if (deal) {
    deal.termsApproval = { required: true };
    deal.pipelineValue = quote.total;
    logActivity(
      state,
      deal,
      'quote_revised',
      `Quote ${quote.reference} revised to ${quote.total} ${quote.currency}; approval reset`,
      actor,
    );
  }
  appendAudit(state, actor, `Quote ${quote.reference} revised (approval reset)`);
  return { ok: true, quote };
}

/** Expands quotes whose validity date passed; returns the affected references. */
export function expireDueQuotes(state: EcosystemState, today: string = dayOf()): string[] {
  const expired: string[] = [];
  for (const quote of flow(state).flowQuotes) {
    if (
      (quote.status === 'approved' || quote.status === 'sent') &&
      quote.validUntil &&
      quote.validUntil < today
    ) {
      quote.status = 'expired';
      const deal = findDeal(state, quote.dealId);
      if (deal && deal.stage === 'awaiting_payment') {
        deal.stage = 'quoted';
        logActivity(state, deal, 'quote_expired', `Quote ${quote.reference} expired on ${quote.validUntil}`);
      }
      expired.push(quote.reference);
    }
  }
  return expired;
}
