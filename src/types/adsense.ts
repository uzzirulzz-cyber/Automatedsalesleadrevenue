// src/types/adsense.ts — Google AdSense and GA4 centralized management types
// Extracted from src/types.ts (Phase 1: module separation)

export interface AdsenseAccount {
  id: string;
  name: string;
  status: import('./core.ts').AdsenseAccountStatus;
  timezone: string;
  currency: string;
}

export interface AdsenseSite {
  id: string;
  name: string;
  domain: string;
  state:
    | 'VERIFIED'
    | 'PENDING_REVIEW'
    | 'REJECTED'
    | 'READY'
    | 'REQUIRES_REVIEW'
    | 'GETTING_READY'
    | 'NEEDS_ATTENTION'
    | 'STATE_UNSPECIFIED';
  resourceName?: string;
  platformHost?: string;
}

export interface AdsensePayment {
  id: string;
  accountId: string;
  status: 'unpaid' | 'paid';
  date?: string;
  amountFormatted: string;
}

export interface AdsenseMetric {
  requests: number;
  pageViews?: number;
  impressions: number;
  clicks: number;
  estimatedEarningsUsd: number;
  rpcUsd: number; // revenue per thousand impressions
  ctr: number; // click-through rate percent
  cpcUsd: number;
}

export interface AdsenseReport {
  accountId: string;
  siteId?: string;
  domain?: string;
  startDate: string;
  endDate: string;
  currency?: string;
  metrics: AdsenseMetric;
  rows: Array<{
    date: string;
    domain: string;
    metrics: AdsenseMetric;
  }>;
}

export interface Ga4Property {
  id: string;
  name: string;
  displayName: string;
  status: import('./core.ts').Ga4PropertyStatus;
  timezone: string;
  currency: string;
  webStreamId?: string;
}

export interface Ga4Metric {
  sessions: number;
  totalUsers: number;
  newUsers: number;
  screenPageViews: number;
  averageSessionDurationSec: number;
  bounceRatePercent: number;
  conversions: number;
  totalRevenueUsd: number;
}

export interface Ga4Report {
  propertyId: string;
  propertyName?: string;
  domain?: string;
  startDate: string;
  endDate: string;
  currency?: string;
  metrics: Ga4Metric;
  rows: Array<{
    date: string;
    domain: string;
    metrics: Ga4Metric;
  }>;
}

export interface GoogleAdsenseGa4DomainMapping {
  id: string;
  domain: string;
  sourceId: string;
  adsenseAccountId?: string;
  adsenseAccountName?: string;
  adsenseSiteId?: string;
  adsenseSiteName?: string;
  ga4PropertyId?: string;
  ga4PropertyName?: string;
  active: boolean;
  lastSyncedAt?: string;
  lastResult?: GoogleAdsenseGa4SyncResult;
  syncStatus: 'idle' | 'syncing' | 'success' | 'failed';
  syncError?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GoogleAdsenseGa4SyncResult {
  domain: string;
  startDate?: string;
  endDate?: string;
  currency?: string;
  checkedAt?: string;
  adsense: { synced: boolean; metrics?: AdsenseMetric; rows?: AdsenseReport['rows']; error?: string };
  ga4: { synced: boolean; metrics?: Ga4Metric; rows?: Ga4Report['rows']; error?: string };
}
