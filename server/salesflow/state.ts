// server/salesflow/state.ts — shared store helpers for the lead-to-revenue
// workflow. The workflow lives inside the existing EcosystemState document so it
// persists through the same JSON / D1 / Mongo paths the rest of the CRM uses and
// reaches the UI through GET /api/state without a new storage backend.

import type {
  FlowDeal,
  FlowPayment,
  FlowQuote,
  FlowRefund,
  FunnelEvent,
  AdsenseEarningSnapshot,
  AdSpendSnapshot,
  OutreachDraft,
  SalesRep,
  FlowAdConfig,
} from '../../src/types.ts';
import type { EcosystemState } from '../../src/types.ts';

export interface FlowCollections {
  reps: SalesRep[];
  flowDeals: FlowDeal[];
  flowQuotes: FlowQuote[];
  flowPayments: FlowPayment[];
  flowRefunds: FlowRefund[];
  outreachDrafts: OutreachDraft[];
  funnelEvents: FunnelEvent[];
  adsenseEarnings: AdsenseEarningSnapshot[];
  adSpend: AdSpendSnapshot[];
  flowAdConfig: FlowAdConfig;
}

export const DEFAULT_AD_CONFIG: FlowAdConfig = {
  adsense: {
    enabled: false,
    status: 'disconnected',
    earningsSource: 'none',
    reportDelayDays: 7,
  },
  googleAds: {
    enabled: false,
    hasPaidCampaigns: false,
    status: 'disconnected',
    spendSource: 'none',
    reportDelayDays: 1,
    conversionActions: [
      { name: 'Lead submitted', funnelEvent: 'lead_submitted' },
      { name: 'Quote sent', funnelEvent: 'quote_sent' },
      { name: 'Checkout started', funnelEvent: 'checkout_started' },
      { name: 'Payment confirmed', funnelEvent: 'payment_confirmed' },
    ],
  },
  placement: {
    publicPageAllowlist: [],
    adsOnCrmAdminCheckout: false,
  },
};

/** Lazily materialises the workflow collections on an existing state document. */
export function flow(state: EcosystemState): FlowCollections {
  state.reps ??= [];
  state.flowDeals ??= [];
  state.flowQuotes ??= [];
  state.flowPayments ??= [];
  state.flowRefunds ??= [];
  state.outreachDrafts ??= [];
  state.funnelEvents ??= [];
  state.adsenseEarnings ??= [];
  state.adSpend ??= [];
  state.flowAdConfig ??= structuredClone(DEFAULT_AD_CONFIG);
  return {
    reps: state.reps,
    flowDeals: state.flowDeals,
    flowQuotes: state.flowQuotes,
    flowPayments: state.flowPayments,
    flowRefunds: state.flowRefunds,
    outreachDrafts: state.outreachDrafts,
    funnelEvents: state.funnelEvents,
    adsenseEarnings: state.adsenseEarnings,
    adSpend: state.adSpend,
    flowAdConfig: state.flowAdConfig,
  };
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function dayOf(iso: string = nowIso()): string {
  return iso.slice(0, 10);
}

/** Numeric ids for new rows, derived from the largest existing id in the bucket. */
export function nextId(rows: Array<{ id: number }>): number {
  return rows.reduce((max, row) => (row.id > max ? row.id : max), 0) + 1;
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'NGN', 'IDR', 'MYR', 'SGD', 'AED', 'USDT'] as const;

export function isSupportedCurrency(value: unknown): value is string {
  return (
    typeof value === 'string' && (SUPPORTED_CURRENCIES as readonly string[]).includes(value.toUpperCase())
  );
}

export function normalizeCurrency(value: unknown, fallback = 'USD'): string {
  if (typeof value !== 'string' || !value.trim()) return fallback;
  return value.trim().toUpperCase();
}
