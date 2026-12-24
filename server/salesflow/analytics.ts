// server/salesflow/analytics.ts — aggregate funnel events and provider revenue
// snapshots. Events are allowlisted: names, emails, phone numbers and CRM notes
// are structurally impossible to store, and any attempt to send them is reported
// back as a dropped key name (never a value).

import type {
  AdSpendSnapshot,
  AdsenseEarningSnapshot,
  EcosystemState,
  FunnelEvent,
  FunnelEventName,
  MetricOrigin,
} from '../../src/types.ts';
import { dayOf, flow, nowIso, normalizeCurrency, round2 } from './state.ts';

const EVENT_NAMES = new Set<string>([
  'lead_submitted',
  'lead_deduped',
  'quote_sent',
  'checkout_started',
  'payment_confirmed',
  'refund_recorded',
]);

/** Substrings that identify a personal-data key; rejected outright. */
const PII_KEY =
  /name|mail|email|phone|mobile|tel|note|message|address|ip|user|lead|deal|contact|id\b|token|cookie/i;
const ALLOWED_KEYS = new Set(['event', 'source', 'campaign', 'currency', 'value', 'demo', 'day']);

export interface SanitizedEvent {
  event: FunnelEventName;
  source?: string;
  campaign?: string;
  currency?: string;
  value?: number;
  demo: boolean;
  day?: string;
}

export type SanitizeResult =
  { ok: true; data: SanitizedEvent; dropped: string[] } | { ok: false; error: string; dropped: string[] };

export function sanitizeFunnelPayload(raw: unknown): SanitizeResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'Event payload must be a JSON object.', dropped: [] };
  }
  const record = raw as Record<string, unknown>;
  const dropped = Object.keys(record).filter((key) => !ALLOWED_KEYS.has(key));
  const event = String(record.event || '');
  if (!EVENT_NAMES.has(event)) {
    return { ok: false, error: `Unknown funnel event "${event}".`, dropped };
  }
  const data: SanitizedEvent = { event: event as FunnelEventName, demo: Boolean(record.demo) };
  if (typeof record.source === 'string' && record.source.trim())
    data.source = record.source.trim().slice(0, 60);
  if (typeof record.campaign === 'string' && record.campaign.trim())
    data.campaign = record.campaign.trim().slice(0, 80);
  if (record.currency !== undefined) data.currency = normalizeCurrency(record.currency);
  if (record.value !== undefined) {
    const value = Number(record.value);
    if (!Number.isFinite(value) || value < 0)
      return { ok: false, error: 'value must be a non-negative number.', dropped };
    data.value = round2(value);
  }
  if (typeof record.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(record.day)) data.day = record.day;
  return { ok: true, data, dropped };
}

export function recordFunnelEvent(state: EcosystemState, input: SanitizedEvent): FunnelEvent {
  const store = flow(state);
  const piiAttempt = Object.keys(input).some((key) => PII_KEY.test(key) && !ALLOWED_KEYS.has(key));
  if (piiAttempt) throw new Error('Funnel events may not carry personal-data fields.');
  const ts = nowIso();
  const event: FunnelEvent = {
    id: store.funnelEvents.length + 1,
    day: input.day || dayOf(ts),
    ts,
    event: input.event,
    demo: input.demo,
  };
  if (input.source) event.source = input.source;
  if (input.campaign) event.campaign = input.campaign;
  if (input.currency) event.currency = input.currency;
  if (input.value !== undefined) event.value = input.value;
  store.funnelEvents.push(event);
  return event;
}

export function recordAdsenseEarning(
  state: EcosystemState,
  input: {
    day: string;
    revenue: number;
    currency?: string;
    impressions?: number;
    clicks?: number;
    source: MetricOrigin;
    demo?: boolean;
  },
): { snapshot: AdsenseEarningSnapshot; replaced: boolean } {
  const store = flow(state);
  const currency = normalizeCurrency(input.currency);
  const snapshotId = store.adsenseEarnings.length + 1;
  const snapshot: AdsenseEarningSnapshot = {
    id: snapshotId,
    day: input.day,
    revenue: round2(input.revenue),
    currency,
    source: input.source,
    recordedAt: nowIso(),
    demo: Boolean(input.demo),
  };
  if (input.impressions !== undefined) snapshot.impressions = Math.max(0, Math.round(input.impressions));
  if (input.clicks !== undefined) snapshot.clicks = Math.max(0, Math.round(input.clicks));

  // One earnings row per day/currency keeps re-synced reports idempotent.
  const existing = store.adsenseEarnings.find((row) => row.day === snapshot.day && row.currency === currency);
  if (existing) {
    Object.assign(existing, snapshot, { id: existing.id });
    return { snapshot: existing, replaced: true };
  }
  store.adsenseEarnings.push(snapshot);
  return { snapshot, replaced: false };
}

export function recordAdSpend(
  state: EcosystemState,
  input: {
    day: string;
    spend: number;
    currency?: string;
    campaign?: string;
    source: MetricOrigin;
    demo?: boolean;
  },
): { snapshot: AdSpendSnapshot; replaced: boolean } {
  const store = flow(state);
  const currency = normalizeCurrency(input.currency);
  const snapshot: AdSpendSnapshot = {
    id: store.adSpend.length + 1,
    day: input.day,
    spend: round2(input.spend),
    currency,
    source: input.source,
    recordedAt: nowIso(),
    demo: Boolean(input.demo),
  };
  if (input.campaign) snapshot.campaign = input.campaign.slice(0, 80);
  const existing = store.adSpend.find(
    (row) =>
      row.day === snapshot.day &&
      row.currency === currency &&
      (row.campaign || '') === (snapshot.campaign || ''),
  );
  if (existing) {
    Object.assign(existing, snapshot, { id: existing.id });
    return { snapshot: existing, replaced: true };
  }
  store.adSpend.push(snapshot);
  return { snapshot, replaced: false };
}

export interface AdAggregate {
  value: number | null;
  byCurrency: Record<string, number>;
  status: MetricOrigin | 'disconnected';
  asOf?: string;
  reportDelayDays: number;
  note: string;
}

/**
 * AdSense earnings and Google Ads spend are always computed separately: mixing
 * them would report publisher revenue as if it were customer-acquisition cost.
 * Missing provider data returns null, never a reported zero.
 */
export function aggregateAdMetric(
  rows: Array<
    { day: string; currency: string; source: MetricOrigin; demo: boolean } & Record<string, unknown>
  >,
  field: 'revenue' | 'spend',
  config: {
    enabled: boolean;
    status: string;
    earningsSource?: MetricOrigin;
    spendSource?: MetricOrigin;
    reportDelayDays: number;
  },
  label: string,
  range?: { from?: string; to?: string },
): AdAggregate {
  const source = config.earningsSource ?? config.spendSource ?? 'none';
  const inRange = rows.filter(
    (row) =>
      (!range?.from || row.day >= range.from) && (!range?.to || row.day <= range.to) && row.source !== 'none',
  );
  if (source === 'none' || config.status === 'disconnected') {
    return {
      value: null,
      byCurrency: {},
      status: 'disconnected',
      reportDelayDays: config.reportDelayDays,
      note: `${label} is not connected; no figure is reported (a zero would be invented).`,
    };
  }
  if (!inRange.length) {
    return {
      value: null,
      byCurrency: {},
      status: source,
      reportDelayDays: config.reportDelayDays,
      note: `${label} is connected but returned no rows for this range.`,
    };
  }
  const byCurrency: Record<string, number> = {};
  for (const row of inRange) {
    byCurrency[row.currency] = round2((byCurrency[row.currency] || 0) + Number(row[field] || 0));
  }
  const currencies = Object.keys(byCurrency);
  const asOf = inRange.reduce((max, row) => (row.day > max ? row.day : max), inRange[0].day);
  return {
    value: currencies.length === 1 ? byCurrency[currencies[0]] : null,
    byCurrency,
    status: source,
    asOf,
    reportDelayDays: config.reportDelayDays,
    note:
      currencies.length === 1
        ? `${label} total for the range (${currencies[0]}), source: ${source}.`
        : `${label} spans multiple currencies; use byCurrency.`,
  };
}
