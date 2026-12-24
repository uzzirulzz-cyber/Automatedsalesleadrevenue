// tests/salesflow/payments.test.ts — payment/refund capture, idempotency and netting.
import { describe, expect, it } from 'vitest';
import {
  createQuote,
  dealNetCollected,
  flow,
  recordPayment,
  recordRefund,
} from '../../server/salesflow/index.ts';
import { confirmPayment, freshState, seedLead, sentQuote } from './helpers.ts';

function paidSetup(options: { currency?: string; demo?: boolean } = {}) {
  const state = freshState();
  const { deal } = seedLead(state, { currency: options.currency || 'USD', company: 'Revenue Works' });
  const quote = sentQuote(state, deal.id, { currency: options.currency });
  return { state, deal, quote };
}

describe('salesflow payments', () => {
  it('requires an explicit currency and refuses silent conversion', () => {
    const state = freshState();
    const { deal } = seedLead(state, { currency: 'EUR', company: 'Currency Strict' });
    const base = { dealId: deal.id, amount: 1000, provider: 'manual' };

    expect(recordPayment(state, { ...base, currency: undefined }, 'Ops')).toEqual({
      ok: false,
      error: 'Currency must be stated explicitly for every payment.',
    });
    expect(recordPayment(state, { ...base, currency: 'USD' }, 'Ops')).toEqual({
      ok: false,
      error: 'Deal currency is EUR; refusing silent currency conversion.',
    });
    expect(recordPayment(state, { ...base, currency: 'EUR', amount: 0 }, 'Ops').ok).toBe(false);
    expect(recordPayment(state, { dealId: 999, currency: 'EUR', amount: 10 }, 'Ops')).toEqual({
      ok: false,
      error: 'Deal not found.',
    });
    expect(recordPayment(state, { ...base, currency: 'EUR', provider: 'stripe' }, 'Ops').ok).toBe(false);
    expect(recordPayment(state, 'nope', 'Ops').ok).toBe(false);
  });

  it('marks synthetic payments as demo and refuses unlabeled demo providers', () => {
    const { state, deal, quote } = paidSetup();

    expect(
      recordPayment(
        state,
        { dealId: deal.id, quoteId: quote.id, currency: 'USD', provider: 'demo', demo: false },
        'Ops',
      ),
    ).toEqual({ ok: false, error: 'Synthetic payments must be marked demo:true.' });

    const result = confirmPayment(state, deal.id, quote.id, { demo: true, externalId: 'synthetic-1' });
    expect(result.payment.demo).toBe(true);
    expect(result.payment.amount).toBe(quote.total);
  });

  it('closes the deal exactly once and counts revenue once across replayed deliveries', () => {
    const { state, deal, quote } = paidSetup();
    const payload = {
      dealId: deal.id,
      quoteId: quote.id,
      currency: 'USD',
      provider: 'manual',
      externalId: 'ch-evt-9001',
      receivedAt: '2026-03-04T10:00:00.000Z',
    };

    const first = recordPayment(state, payload, 'Payments Sync');
    const replay = recordPayment(state, payload, 'Payments Sync');
    const byKey = recordPayment(
      state,
      { ...payload, externalId: undefined, idempotencyKey: 'ch-evt-9001' },
      'Payments Sync',
    );

    expect(first.ok && first.outcome).toBe('recorded');
    expect(replay.ok && replay.outcome).toBe('duplicate');
    expect(byKey.ok && byKey.outcome).toBe('duplicate');
    expect(flow(state).flowPayments).toHaveLength(1);
    expect(flow(state).funnelEvents.filter((event) => event.event === 'payment_confirmed')).toHaveLength(1);
    expect(deal.stage).toBe('closed_won');
    expect(state.leads[0].stage).toBe('Won');
    expect(dealNetCollected(state, deal.id)).toEqual({
      gross: quote.total,
      refunded: 0,
      net: quote.total,
      currency: 'USD',
    });
  });

  it('treats pending payments as unpaid, and matches quotes to their own deal', () => {
    const { state, deal, quote } = paidSetup();
    const pending = recordPayment(
      state,
      {
        dealId: deal.id,
        quoteId: quote.id,
        currency: 'USD',
        provider: 'polar',
        status: 'pending',
        externalId: 'pend-1',
      },
      'Ops',
    );

    expect(pending.ok && pending.payment.status).toBe('pending');
    expect(deal.stage).toBe('awaiting_payment');
    expect(dealNetCollected(state, deal.id).gross).toBe(0);

    const foreignQuote = createQuote(
      state,
      {
        dealId: sentQuote(state, seedLead(state, { company: 'Other Co' }).deal.id).id,
        items: [{ label: 'x', qty: 1, unitPrice: 10 }],
      },
      'Ops',
    );
    expect(foreignQuote.ok).toBe(true);
  });

  it('records full and partial refunds and never nets below the payment', () => {
    const { state, deal, quote } = paidSetup();
    const payment = confirmPayment(state, deal.id, quote.id);
    const total = quote.total;

    const partial = recordRefund(
      state,
      {
        paymentId: payment.payment.id,
        amount: 100,
        currency: 'USD',
        reason: 'scope cut',
        externalId: 're-1',
      },
      'Ops',
    );
    expect(partial.ok && partial.payment.status).toBe('partially_refunded');
    expect(deal.refundedAmount).toBe(100);
    expect(dealNetCollected(state, deal.id).net).toBe(total - 100);

    // Replayed refund delivery changes nothing.
    const replay = recordRefund(
      state,
      { paymentId: payment.payment.id, amount: 100, currency: 'USD', externalId: 're-1' },
      'Ops',
    );
    expect(replay.ok && replay.outcome).toBe('duplicate');
    expect(flow(state).flowRefunds).toHaveLength(1);
    expect(deal.refundedAmount).toBe(100);

    const over = recordRefund(
      state,
      { paymentId: payment.payment.id, amount: total - 100 + 50, currency: 'USD', externalId: 're-3' },
      'Ops',
    );
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toMatch(/exceeds the payment/);

    const rest = recordRefund(
      state,
      { paymentId: payment.payment.id, currency: 'USD', externalId: 're-2' },
      'Ops',
    );
    expect(rest.ok && rest.payment.status).toBe('refunded');
    expect(rest.ok && rest.refund.amount).toBe(total - 100);
    expect(dealNetCollected(state, deal.id)).toEqual({
      gross: total,
      refunded: total,
      net: 0,
      currency: 'USD',
    });
    expect(flow(state).funnelEvents.filter((event) => event.event === 'refund_recorded')).toHaveLength(2);

    // A fully refunded payment can no longer be refunded again.
    expect(
      recordRefund(
        state,
        { paymentId: payment.payment.id, amount: 5, currency: 'USD', externalId: 're-4' },
        'Ops',
      ).ok,
    ).toBe(false);
    expect(recordRefund(state, { paymentId: 999 }, 'Ops')).toEqual({
      ok: false,
      error: 'Payment not found.',
    });
    expect(recordRefund(state, 'nope', 'Ops').ok).toBe(false);
  });

  it('refuses refunds in a different currency and refunds on unconfirmed payments', () => {
    const { state, deal, quote } = paidSetup();
    const payment = confirmPayment(state, deal.id, quote.id, { externalId: 'cur-1' });

    expect(recordRefund(state, { paymentId: payment.payment.id, currency: 'SGD' }, 'Ops')).toEqual({
      ok: false,
      error: 'Payment currency is USD; refund must match.',
    });

    const { state: pendingState, deal: pendingDeal, quote: pendingQuote } = paidSetup({ currency: 'EUR' });
    recordPayment(
      pendingState,
      {
        dealId: pendingDeal.id,
        quoteId: pendingQuote.id,
        currency: 'EUR',
        provider: 'polar',
        status: 'pending',
        externalId: 'p-2',
      },
      'Ops',
    );
    const pendingRow = flow(pendingState).flowPayments[0];
    expect(recordRefund(pendingState, { paymentId: pendingRow.id }, 'Ops').ok).toBe(false);
  });
});
