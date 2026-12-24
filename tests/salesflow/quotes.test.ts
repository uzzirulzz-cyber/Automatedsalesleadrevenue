// tests/salesflow/quotes.test.ts — quote lifecycle and the operator approval gate.
import { describe, expect, it } from 'vitest';
import {
  approveQuote,
  createQuote,
  expireDueQuotes,
  flow,
  reviseQuote,
  sendQuote,
} from '../../server/salesflow/index.ts';
import { freshState, seedLead } from './helpers.ts';

function dealWithQuote(options: { currency?: string } = {}) {
  const state = freshState();
  const { deal } = seedLead(state, { currency: options.currency || 'USD', company: 'Quote Works' });
  return { state, deal };
}

const items = [{ label: 'Site rebuild', qty: 1, unitPrice: 2500 }];

describe('salesflow quotes', () => {
  it('computes totals from line items and starts every quote awaiting approval', () => {
    const { state, deal } = dealWithQuote();
    const result = createQuote(
      state,
      {
        dealId: deal.id,
        items: [...items, { label: 'Support retainer', qty: 3, unitPrice: 500 }],
        discountPct: 10,
      },
      'Test Rep',
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.quote.status).toBe('pending_approval');
    expect(result.quote.approvalRequired).toBe(true);
    expect(result.quote.subtotal).toBe(4000);
    expect(result.quote.total).toBe(3600);
    expect(result.quote.currency).toBe('USD');
    expect(result.quote.reference).toMatch(/^PF-\d{8}-\d{3}$/);
    expect(deal.stage).toBe('quoted');
    expect(deal.pipelineValue).toBe(3600);
    expect(deal.activities.at(-1)?.summary).toMatch(/awaiting operator approval/);
  });

  it('references stay sequential within a day', () => {
    const { state, deal } = dealWithQuote();
    const first = createQuote(state, { dealId: deal.id, items }, 'Test Rep');
    const second = createQuote(state, { dealId: deal.id, items }, 'Test Rep');

    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.quote.reference).not.toBe(first.quote.reference);
    expect(second.quote.reference.endsWith('-002')).toBe(true);
  });

  it('rejects malformed quotes, unknown deals and currency mismatches', () => {
    const { state, deal } = dealWithQuote();

    expect(createQuote(state, { dealId: deal.id, items: [] }, 'Test Rep')).toEqual({
      ok: false,
      error: 'Quote needs at least one line item.',
    });
    expect(
      createQuote(state, { dealId: deal.id, items: [{ label: '', qty: 1, unitPrice: 1 }] }, 'Test Rep'),
    ).toEqual({
      ok: false,
      error: 'Each line item needs a label.',
    });
    expect(
      createQuote(state, { dealId: deal.id, items: [{ label: 'x', qty: 0, unitPrice: 1 }] }, 'Test Rep'),
    ).toEqual({
      ok: false,
      error: 'Line item qty must be between 1 and 10,000.',
    });
    expect(createQuote(state, { dealId: deal.id, items, discountPct: 130 }, 'Test Rep').ok).toBe(false);
    expect(createQuote(state, { dealId: 4242, items }, 'Test Rep')).toEqual({
      ok: false,
      error: 'Deal not found.',
    });
    expect(createQuote(state, { dealId: deal.id, items, currency: 'EUR' }, 'Test Rep')).toEqual({
      ok: false,
      error: 'Deal currency is USD; quote currency must match.',
    });
    expect(createQuote(state, null, 'Test Rep').ok).toBe(false);
  });

  it('blocks sending until an operator approves with a reference', () => {
    const { state, deal } = dealWithQuote();
    const created = createQuote(state, { dealId: deal.id, items }, 'Test Rep');
    if (!created.ok) throw new Error('setup failed');
    const quote = created.quote;

    expect(approveQuote(state, quote.id, {})).toEqual({
      ok: false,
      error: 'Approval requires a reference (approvalRef) naming who approved the pricing.',
    });
    expect(sendQuote(state, quote.id, 'Test Rep')).toEqual({
      ok: false,
      error: 'Operator approval is required before a quote (a pricing commitment) can be sent.',
    });

    const approved = approveQuote(state, quote.id, { approvalRef: 'OWNER-42', approvedBy: 'Owner' });
    expect(approved.ok && approved.quote.status).toBe('approved');
    expect(approved.ok && approved.quote.approvedBy).toBe('Owner');
    expect(deal.termsApproval?.approvalRef).toBe('OWNER-42');
    // Re-approval of an approved quote is a no-op, not an error.
    expect(approveQuote(state, quote.id, { approvalRef: 'again' }).ok).toBe(true);

    const sent = sendQuote(state, quote.id, 'Test Rep');
    expect(sent.ok && sent.quote.status).toBe('sent');
    expect(sent.ok && sent.quote.sentAt).toBeTruthy();
    expect(deal.stage).toBe('awaiting_payment');
    expect(state.leads[0].stage).toBe('Proposal');
    expect(flow(state).funnelEvents.filter((event) => event.event === 'quote_sent')).toHaveLength(1);
    // Sending twice must not duplicate the funnel event.
    expect(sendQuote(state, quote.id, 'Test Rep').ok).toBe(true);
    expect(flow(state).funnelEvents.filter((event) => event.event === 'quote_sent')).toHaveLength(1);
    expect(approveQuote(state, 999, { approvalRef: 'x' })).toEqual({ ok: false, error: 'Quote not found.' });
    expect(sendQuote(state, 999, 'Test Rep')).toEqual({ ok: false, error: 'Quote not found.' });
  });

  it('revokes approval when terms are revised, and forbids editing sent quotes', () => {
    const { state, deal } = dealWithQuote();
    const created = createQuote(state, { dealId: deal.id, items }, 'Test Rep');
    if (!created.ok) throw new Error('setup failed');
    approveQuote(state, created.quote.id, { approvalRef: 'OWNER-1' });
    sendQuote(state, created.quote.id, 'Test Rep');

    expect(reviseQuote(state, created.quote.id, { discountPct: 5 }, 'Test Rep')).toEqual({
      ok: false,
      error: 'Sent quotes are immutable; issue a revision quote instead.',
    });

    const { state: draftState, deal: draftDeal } = dealWithQuote({ currency: 'USD' });
    const draft = createQuote(draftState, { dealId: draftDeal.id, items }, 'Test Rep');
    if (!draft.ok) throw new Error('setup failed');
    approveQuote(draftState, draft.quote.id, { approvalRef: 'OWNER-2' });
    const revised = reviseQuote(draftState, draft.quote.id, { discountPct: 25 }, 'Test Rep');

    expect(revised.ok && revised.quote.status).toBe('pending_approval');
    expect(revised.ok && revised.quote.approvalRef).toBeUndefined();
    expect(revised.ok && revised.quote.total).toBe(1875);
    expect(revised.ok && reviseQuote(draftState, draft.quote.id, { discountPct: -1 }, 'Test Rep')).toEqual({
      ok: false,
      error: 'discountPct must be between 0 and 100.',
    });
    expect(reviseQuote(draftState, 999, {}, 'Test Rep')).toEqual({ ok: false, error: 'Quote not found.' });
  });

  it('expires past-due quotes and reopens the deal for re-quoting', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Expiring Co' });
    const created = createQuote(state, { dealId: deal.id, items, validUntil: '2020-01-01' }, 'Test Rep');
    if (!created.ok) throw new Error('setup failed');
    approveQuote(state, created.quote.id, { approvalRef: 'OWNER-3' });
    sendQuote(state, created.quote.id, 'Test Rep');

    expect(expireDueQuotes(state, '2026-01-01')).toEqual([created.quote.reference]);
    expect(created.quote.status).toBe('expired');
    expect(deal.stage).toBe('quoted');
    expect(expireDueQuotes(state, '2026-01-01')).toEqual([]);
  });
});
