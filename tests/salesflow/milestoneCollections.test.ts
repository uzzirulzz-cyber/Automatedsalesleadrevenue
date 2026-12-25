import { describe, expect, it } from 'vitest';
import {
  buildRepQueue,
  dealNetCollected,
  flow,
  recordPayment,
  revenueSummary,
  changeDealStage,
} from '../../server/salesflow/index.ts';
import { confirmPayment, freshState, seedLead, sentQuote } from './helpers.ts';

describe('milestone collection and remaining balance', () => {
  function setup() {
    const state = freshState();
    const { deal, lead } = seedLead(state, { company: 'Milestone Example', dealValue: 5200 });
    const quote = sentQuote(state, deal.id, { total: 5200 });
    return { state, deal, lead, quote };
  }

  it('books only the deposit and retains remaining balance until all milestones are paid', () => {
    const { state, deal, lead, quote } = setup();
    confirmPayment(state, deal.id, quote.id, { amount: 2080, externalId: 'deposit-1' });
    expect(deal.stage).toBe('awaiting_payment');
    expect(lead.stage).not.toBe('Won');
    expect(dealNetCollected(state, deal.id).net).toBe(2080);
    expect(buildRepQueue(state).awaitingPayment[0].amountDue).toBe(3120);
    expect(revenueSummary(state, { includeDemo: false }).perCurrency[0]).toMatchObject({
      collectedRevenue: 2080,
      openQuoteValue: 3120,
    });
    expect(
      revenueSummary(state, { from: '2025-01-01', to: '2025-01-31', includeDemo: false }).perCurrency[0],
    ).toMatchObject({ collectedRevenue: 0, openQuoteValue: 3120 });
    confirmPayment(state, deal.id, quote.id, { amount: 1560, externalId: 'deposit-2' });
    expect(buildRepQueue(state).awaitingPayment[0].amountDue).toBe(1560);
    confirmPayment(state, deal.id, quote.id, { amount: 1560, externalId: 'deposit-3' });
    expect(deal.stage).toBe('closed_won');
    expect(buildRepQueue(state).awaitingPayment).toHaveLength(0);
    expect(dealNetCollected(state, deal.id).net).toBe(5200);
  });

  it('keeps receivables visible when the deal was separately marked won', () => {
    const { state, deal, quote } = setup();
    confirmPayment(state, deal.id, quote.id, { amount: 2080, externalId: 'deposit-1' });
    expect(
      changeDealStage(state, deal.id, { stage: 'closed_won', approvalRef: 'Owner-signed-contract' }, 'Owner')
        .ok,
    ).toBe(true);
    expect(buildRepQueue(state).awaitingPayment[0].amountDue).toBe(3120);
  });

  it('promotes one matching pending bank transfer once without double-counting', () => {
    const { state, deal, quote } = setup();
    const base = {
      dealId: deal.id,
      quoteId: quote.id,
      currency: 'USD',
      amount: 2080,
      provider: 'manual',
      externalId: 'wire-1',
    };
    expect(
      recordPayment(state, { ...base, status: 'pending', receivedAt: '2026-12-25T08:00:00Z' }, 'Ops').ok,
    ).toBe(true);
    expect(dealNetCollected(state, deal.id).net).toBe(0);
    expect(
      recordPayment(
        state,
        { ...base, status: 'confirmed', amount: 2081, receivedAt: '2026-12-25T09:00:00Z' },
        'Ops',
      ).ok,
    ).toBe(false);
    expect(
      recordPayment(state, { ...base, status: 'confirmed', receivedAt: '2026-12-25T07:00:00Z' }, 'Ops'),
    ).toMatchObject({ ok: true, outcome: 'duplicate' });
    expect(dealNetCollected(state, deal.id).net).toBe(0);
    expect(
      recordPayment(state, { ...base, status: 'confirmed', receivedAt: '2026-12-25T09:00:00Z' }, 'Ops'),
    ).toMatchObject({ ok: true, outcome: 'recorded' });
    expect(
      recordPayment(state, { ...base, status: 'confirmed', receivedAt: '2026-12-25T09:00:00Z' }, 'Ops'),
    ).toMatchObject({ ok: true, outcome: 'duplicate' });
    expect(dealNetCollected(state, deal.id).net).toBe(2080);
    expect(flow(state).flowPayments).toHaveLength(1);
    expect(flow(state).funnelEvents.filter((e) => e.event === 'payment_confirmed')).toHaveLength(1);
  });

  it('never lets synthetic payments close or reduce the balance of a real deal', () => {
    const { state, deal, quote } = setup();
    confirmPayment(state, deal.id, quote.id, { amount: 5200, externalId: 'synthetic', demo: true });
    expect(deal.stage).not.toBe('closed_won');
    expect(dealNetCollected(state, deal.id).net).toBe(0);
    expect(revenueSummary(state, { includeDemo: false }).perCurrency[0].collectedRevenue).toBe(0);
  });
});
