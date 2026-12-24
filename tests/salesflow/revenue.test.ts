// tests/salesflow/revenue.test.ts — revenue separation, filters, provenance labels.
import { describe, expect, it } from 'vitest';
import {
  flow,
  recordAdSpend,
  recordAdsenseEarning,
  revenueSummary,
  sanitizeFunnelPayload,
  seedDemoPipeline,
} from '../../server/salesflow/index.ts';
import { freshState, seedLead, seedRep, sentQuote } from './helpers.ts';
import { assignDeal, recordPayment, recordRefund } from '../../server/salesflow/index.ts';
import { confirmPayment } from './helpers.ts';

function connected(state: ReturnType<typeof freshState>) {
  const config = flow(state).flowAdConfig;
  config.adsense = {
    ...config.adsense,
    publisherId: 'pub-1234',
    status: 'connected',
    earningsSource: 'manual',
  };
  config.googleAds = {
    ...config.googleAds,
    customerId: '123-456-7890',
    status: 'connected',
    spendSource: 'manual',
    hasPaidCampaigns: true,
  };
  return config;
}

describe('salesflow revenue summary', () => {
  it('starts empty without inventing numbers', () => {
    const summary = revenueSummary(freshState());

    expect(summary.perCurrency).toEqual([]);
    expect(summary.conversion).toMatchObject({
      leads: 0,
      deals: 0,
      quoted: 0,
      won: 0,
      leadToQuotePct: null,
      leadToWonPct: null,
    });
    expect(summary.adsense.value).toBeNull();
    expect(summary.adsense.status).toBe('disconnected');
    expect(summary.adSpend.value).toBeNull();
    expect(summary.notes.length).toBeGreaterThan(0);
    expect(summary.labels.demoIncluded).toBe(true);
    expect(summary.labels.disconnected.map((row) => row.integration)).toEqual(['adsense', 'google-ads']);
  });

  it('reports pipeline, closed-won and collected separately per currency', () => {
    const state = freshState();
    const usd = seedLead(state, {
      company: 'USD Client',
      source: 'referral',
      dealValue: 4000,
      currency: 'USD',
    });
    const quote = sentQuote(state, usd.deal.id, { total: 3000 });
    const eur = seedLead(state, {
      company: 'EUR Client',
      source: 'website-form',
      currency: 'EUR',
      dealValue: 2000,
    });
    const openQuote = sentQuote(state, eur.deal.id, { total: 1800, currency: 'EUR' });
    recordPayment(
      state,
      {
        dealId: usd.deal.id,
        quoteId: quote.id,
        amount: 3000,
        currency: 'USD',
        provider: 'manual',
        externalId: 'r-1',
        receivedAt: '2026-03-04T09:00:00.000Z',
      },
      'Ops',
    );
    recordRefund(
      state,
      {
        paymentId: flow(state).flowPayments[0].id,
        amount: 500,
        currency: 'USD',
        externalId: 'r-1-refund',
        refundedAt: '2026-03-20T00:00:00.000Z',
      },
      'Ops',
    );

    const summary = revenueSummary(state, { from: '2026-03-01', to: '2026-03-31' });
    const usdBucket = summary.perCurrency.find((row) => row.currency === 'USD');
    const eurBucket = summary.perCurrency.find((row) => row.currency === 'EUR');

    expect(usdBucket).toMatchObject({
      pipelineValue: 0,
      closedWonValue: 3000,
      collectedRevenue: 3000,
      refunds: 500,
      netCollected: 2500,
      dealsWon: 1,
      paymentsCount: 1,
      refundsCount: 1,
    });
    // The EUR deal is quoted and awaiting payment: pipeline + open quote value, no revenue.
    expect(eurBucket).toMatchObject({
      pipelineValue: openQuote.total,
      closedWonValue: 0,
      collectedRevenue: 0,
      openQuoteValue: openQuote.total,
    });
    expect(summary.conversion).toMatchObject({ leads: 2, deals: 2, quoted: 2, won: 1, leadToWonPct: 50 });
    expect(summary.leadsBySource).toEqual([
      expect.objectContaining({ source: 'referral', leads: 1, won: 1, collected: { USD: 3000 } }),
      expect.objectContaining({ source: 'website-form', leads: 1, won: 0, collected: {} }),
    ]);
  });

  it('applies date, source and rep filters', () => {
    const state = freshState();
    const rep = seedRep(state, 'rep-r', 'Revenue Rep');
    const a = seedLead(state, { company: 'March Paid', source: 'referral' });
    assignDeal(state, a.deal.id, rep.id, 'Ops');
    const quoteA = sentQuote(state, a.deal.id, { total: 1200 });
    confirmPayment(state, a.deal.id, quoteA.id, { externalId: 'mar-1' });
    // Override the received date so the range filters are observable.
    state.flowPayments![0].receivedAt = '2026-03-10T00:00:00.000Z';
    const b = seedLead(state, { company: 'June Prospect', source: 'webinar', dealValue: 900 });
    assignDeal(state, b.deal.id, rep.id, 'Ops');

    const march = revenueSummary(state, { from: '2026-03-01', to: '2026-03-31' });
    expect(march.perCurrency[0].collectedRevenue).toBe(1200);
    // Pipeline is an as-of snapshot, so the June prospect still shows.
    expect(march.perCurrency[0].pipelineValue).toBe(900);

    const june = revenueSummary(state, { from: '2026-06-01', to: '2026-06-30' });
    expect(june.perCurrency[0].collectedRevenue).toBe(0);
    expect(june.perCurrency[0].closedWonValue).toBe(0);

    const bySource = revenueSummary(state, { source: 'webinar' });
    expect(bySource.conversion.leads).toBe(1);
    expect(bySource.perCurrency[0].collectedRevenue).toBe(0);

    const byRep = revenueSummary(state, { repId: rep.id });
    expect(byRep.conversion.deals).toBe(2);
  });

  it('separates AdSense earnings from paid ad spend and never merges them', () => {
    const state = freshState();
    connected(state);
    recordAdsenseEarning(state, {
      day: '2026-03-01',
      revenue: 120,
      currency: 'USD',
      source: 'manual',
      impressions: 4000,
      clicks: 40,
    });
    recordAdsenseEarning(state, { day: '2026-03-02', revenue: 30, currency: 'USD', source: 'manual' });
    recordAdSpend(state, {
      day: '2026-03-01',
      spend: 500,
      currency: 'USD',
      campaign: 'freight-q1',
      source: 'manual',
    });

    const summary = revenueSummary(state, { from: '2026-03-01', to: '2026-03-31' });
    expect(summary.adsense).toMatchObject({ value: 150, status: 'manual', reportDelayDays: 7 });
    expect(summary.adsense.byCurrency).toEqual({ USD: 150 });
    expect(summary.adSpend).toMatchObject({ value: 500, status: 'manual' });
    expect(summary.labels.delayed.map((row) => row.integration)).toEqual(['adsense', 'google-ads']);
    expect(summary.labels.disconnected).toEqual([]);
  });

  it('reports null for a connected provider that returned no rows in range', () => {
    const state = freshState();
    connected(state);
    recordAdsenseEarning(state, { day: '2026-01-01', revenue: 10, currency: 'USD', source: 'manual' });

    const summary = revenueSummary(state, { from: '2026-03-01', to: '2026-03-31' });
    expect(summary.adsense.value).toBeNull();
    expect(summary.adsense.note).toMatch(/no rows/);
    expect(summary.adSpend.value).toBeNull();
  });

  it('keeps multi-currency ad metrics split by currency', () => {
    const state = freshState();
    connected(state);
    recordAdsenseEarning(state, { day: '2026-03-01', revenue: 100, currency: 'USD', source: 'api' });
    recordAdsenseEarning(state, { day: '2026-03-01', revenue: 40, currency: 'EUR', source: 'api' });

    const summary = revenueSummary(state);
    expect(summary.adsense.value).toBeNull();
    expect(summary.adsense.byCurrency).toEqual({ USD: 100, EUR: 40 });
  });

  it('counts demo rows separately and excludes them on request', () => {
    const state = freshState();
    seedDemoPipeline(state, { reps: 1, leadsPerRep: 2, includePayment: true });
    const withDemo = revenueSummary(state);
    const withoutDemo = revenueSummary(state, { includeDemo: false });

    expect(withDemo.labels.demoCounts.leads).toBeGreaterThan(0);
    expect(withDemo.conversion.leads).toBe(2);
    expect(withoutDemo.conversion.leads).toBe(0);
    expect(withoutDemo.perCurrency).toEqual([]);
    expect(withoutDemo.labels.demoIncluded).toBe(false);
    expect(state.leads.every((lead) => lead.demo)).toBe(true);
    expect(state.flowPayments?.every((payment) => payment.demo)).toBe(true);
  });
});

describe('salesflow funnel analytics guard', () => {
  it('accepts allowlisted fields and reports dropped key names without values', () => {
    const sanitized = sanitizeFunnelPayload({
      event: 'payment_confirmed',
      source: 'referral',
      campaign: 'q1',
      currency: 'usd',
      value: '1500.555',
      email: 'lead@example.test',
      contactName: 'Rina',
      notes: 'free text',
    });

    expect(sanitized.ok).toBe(true);
    if (!sanitized.ok) return;
    expect(sanitized.data).toEqual({
      event: 'payment_confirmed',
      demo: false,
      source: 'referral',
      campaign: 'q1',
      currency: 'USD',
      value: 1500.56,
    });
    expect(sanitized.dropped).toEqual(['email', 'contactName', 'notes']);
  });

  it('rejects unknown events and bad payloads', () => {
    expect(sanitizeFunnelPayload({ event: 'purchased_lead' })).toMatchObject({ ok: false });
    expect(sanitizeFunnelPayload(null)).toMatchObject({ error: 'Event payload must be a JSON object.' });
    expect(sanitizeFunnelPayload({ event: 'quote_sent', value: -3 })).toMatchObject({
      ok: false,
      error: /non-negative/,
    });
  });
});
