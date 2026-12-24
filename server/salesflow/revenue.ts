// server/salesflow/revenue.ts — revenue reporting. Pipeline value, closed-won
// value and collected revenue are separate numbers, per currency, and missing
// provider data is reported as null (never an invented zero).

import type {
  CurrencyBucket,
  EcosystemState,
  FlowRevenueSummary,
  FunnelEventName,
  SourceBreakdown,
} from '../../src/types.ts';
import { aggregateAdMetric } from './analytics.ts';
import { COLLECTED_STATUSES } from './payments.ts';
import { flow, nowIso, round2 } from './state.ts';

export interface RevenueFilters {
  from?: string;
  to?: string;
  source?: string;
  includeDemo?: boolean;
  repId?: string;
}

const OPEN_STAGES = new Set(['prospecting', 'qualified', 'quoted', 'awaiting_payment']);

function day(value?: string): string {
  return typeof value === 'string' ? value.slice(0, 10) : '';
}

export function revenueSummary(state: EcosystemState, filters: RevenueFilters = {}): FlowRevenueSummary {
  const store = flow(state);
  const includeDemo = filters.includeDemo !== false;
  const from = filters.from ? day(filters.from) : undefined;
  const to = filters.to ? day(filters.to) : undefined;
  const inRange = (value?: string) => {
    const d = day(value);
    if (!d) return true;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  };

  const deals = store.flowDeals.filter(
    (deal) =>
      (!filters.repId || deal.repId === filters.repId) &&
      (!filters.source || deal.source === filters.source) &&
      (includeDemo || !deal.demo),
  );
  const dealIds = new Set(deals.map((deal) => deal.id));
  const payments = store.flowPayments.filter(
    (payment) =>
      dealIds.has(payment.dealId) &&
      COLLECTED_STATUSES.has(payment.status) &&
      inRange(payment.receivedAt) &&
      (includeDemo || !payment.demo),
  );
  const refunds = store.flowRefunds.filter(
    (refund) => dealIds.has(refund.dealId) && inRange(refund.refundedAt) && (includeDemo || !refund.demo),
  );
  const openQuoteIds = new Set(
    store.flowQuotes
      .filter(
        (quote) => (quote.status === 'approved' || quote.status === 'sent') && (includeDemo || !quote.demo),
      )
      .map((quote) => quote.id),
  );
  const paidDeals = new Set(payments.map((payment) => payment.dealId));

  const currencies = new Set<string>([
    ...deals.map((deal) => deal.currency),
    ...payments.map((payment) => payment.currency),
    ...refunds.map((refund) => refund.currency),
  ]);
  const perCurrency: CurrencyBucket[] = [...currencies].sort().map((currency) => {
    const dealsIn = deals.filter((deal) => deal.currency === currency);
    const bucketPayments = payments.filter((payment) => payment.currency === currency);
    const bucketRefunds = refunds.filter((refund) => refund.currency === currency);
    const closedWon = dealsIn.filter((deal) => deal.stage === 'closed_won' && inRange(deal.closedAt));
    const collected = round2(bucketPayments.reduce((sum, payment) => sum + payment.amount, 0));
    const refundTotal = round2(bucketRefunds.reduce((sum, refund) => sum + refund.amount, 0));
    return {
      currency,
      pipelineValue: round2(
        dealsIn
          .filter((deal) => OPEN_STAGES.has(deal.stage))
          .reduce((sum, deal) => sum + deal.pipelineValue, 0),
      ),
      closedWonValue: round2(closedWon.reduce((sum, deal) => sum + deal.pipelineValue, 0)),
      collectedRevenue: collected,
      refunds: refundTotal,
      netCollected: round2(collected - refundTotal),
      openQuoteValue: round2(
        store.flowQuotes
          .filter(
            (quote) =>
              quote.currency === currency && openQuoteIds.has(quote.id) && !paidDeals.has(quote.dealId),
          )
          .reduce((sum, quote) => sum + quote.total, 0),
      ),
      dealsWon: closedWon.length,
      paymentsCount: bucketPayments.length,
      refundsCount: bucketRefunds.length,
    };
  });

  const leadRows = state.leads.filter(
    (lead) => (includeDemo || !lead.demo) && (!filters.source || lead.source === filters.source),
  );
  const leadsBySource: SourceBreakdown[] = [];
  for (const source of [...new Set(leadRows.map((lead) => lead.source || 'unknown'))].sort()) {
    const sourceLeads = leadRows.filter((lead) => (lead.source || 'unknown') === source);
    const sourceDeals = deals.filter((deal) => (deal.source || 'unknown') === source);
    const wonDeals = sourceDeals.filter((deal) => deal.stage === 'closed_won');
    const collected: Record<string, number> = {};
    for (const payment of payments.filter((row) => sourceDeals.some((deal) => deal.id === row.dealId))) {
      collected[payment.currency] = round2((collected[payment.currency] || 0) + payment.amount);
    }
    leadsBySource.push({
      source,
      leads: sourceLeads.length,
      deals: sourceDeals.length,
      won: wonDeals.length,
      collected,
    });
  }

  const leadCount = leadRows.length;
  const quotedDeals = store.flowQuotes.filter((quote) => dealIds.has(quote.dealId)).length
    ? new Set(store.flowQuotes.filter((quote) => dealIds.has(quote.dealId)).map((quote) => quote.dealId)).size
    : 0;
  const wonCount = deals.filter((deal) => deal.stage === 'closed_won').length;
  const conversion = {
    leads: leadCount,
    deals: deals.length,
    quoted: quotedDeals,
    won: wonCount,
    leadToQuotePct: leadCount ? round2((quotedDeals / leadCount) * 100) : null,
    leadToWonPct: leadCount ? round2((wonCount / leadCount) * 100) : null,
  };

  const funnelMap = new Map<FunnelEventName, { count: number; demoCount: number }>();
  for (const event of store.funnelEvents) {
    if (filters.source && event.source && event.source !== filters.source) continue;
    if (!inRange(event.day)) continue;
    const row = funnelMap.get(event.event) || { count: 0, demoCount: 0 };
    row.count += 1;
    if (event.demo) row.demoCount += 1;
    funnelMap.set(event.event, row);
  }
  const funnel = [...funnelMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([event, row]) => ({
      event,
      count: includeDemo ? row.count : row.count - row.demoCount,
      demoCount: row.demoCount,
    }));

  const earningsRows = store.adsenseEarnings.filter((row) => includeDemo || !row.demo);
  const spendRows = store.adSpend.filter((row) => includeDemo || !row.demo);
  const config = store.flowAdConfig;
  const adsense = aggregateAdMetric(
    earningsRows as never,
    'revenue',
    config.adsense as never,
    'AdSense earnings',
    { from, to },
  );
  const adSpend = aggregateAdMetric(
    spendRows as never,
    'spend',
    config.googleAds as never,
    'Google Ads spend',
    { from, to },
  );

  const disconnected: Array<{ integration: string; reason: string }> = [];
  // Reporting connectivity is judged separately from ad activation: earnings can be
  // reported while ad slots stay switched off.
  if (config.adsense.status === 'disconnected' || config.adsense.earningsSource === 'none') {
    disconnected.push({
      integration: 'adsense',
      reason: config.adsense.publisherId
        ? 'Publisher account configured but no earnings source is connected.'
        : 'No AdSense publisher account configured.',
    });
  }
  if (config.googleAds.status === 'disconnected' || config.googleAds.spendSource === 'none') {
    disconnected.push({
      integration: 'google-ads',
      reason: config.googleAds.hasPaidCampaigns
        ? 'Paid campaigns flagged but the Ads account is not connected.'
        : 'No paid campaigns configured, so conversion tracking is intentionally off.',
    });
  }

  return {
    asOf: nowIso(),
    range: { ...(from ? { from } : {}), ...(to ? { to } : {}) },
    filters: { ...(filters.source ? { source: filters.source } : {}), includeDemo },
    perCurrency,
    leadsBySource,
    conversion,
    funnel,
    adsense,
    adSpend,
    notes: [
      'pipelineValue and openQuoteValue are an as-of snapshot; closedWonValue, collectedRevenue, refunds and funnel counts are limited to the selected range.',
      'collectedRevenue counts confirmed payments only; refunds are reported separately and netted in netCollected.',
      'Every amount stays in its recorded currency; no conversion is applied.',
    ],
    labels: {
      demoIncluded: includeDemo,
      demoCounts: {
        leads: state.leads.filter((lead) => lead.demo).length,
        deals: store.flowDeals.filter((deal) => deal.demo).length,
        payments: store.flowPayments.filter((payment) => payment.demo).length,
      },
      disconnected,
      delayed: [
        ...(config.adsense.reportDelayDays
          ? [{ integration: 'adsense', reportDelayDays: config.adsense.reportDelayDays }]
          : []),
        ...(config.googleAds.reportDelayDays
          ? [{ integration: 'google-ads', reportDelayDays: config.googleAds.reportDelayDays }]
          : []),
      ],
    },
  };
}
