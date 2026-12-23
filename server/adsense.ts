import type {
  AdsenseAccount,
  AdsenseAccountStatus,
  AdsenseMetric,
  AdsenseReport,
  AdsenseSite,
  Ga4Metric,
  Ga4Property,
  Ga4Report,
  GoogleAdsenseGa4SyncResult,
} from '../src/types.ts';

const ADSENSE_API_BASE = 'https://adsense.googleapis.com/v2';
const GA4_API_BASE = 'https://analyticsdata.googleapis.com/v1beta';

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function requireOAuthSession(session: { accessToken: string } | null): { accessToken: string } {
  if (!session?.accessToken) {
    throw new Error('Google OAuth not connected. Authorize AdSense/GA4 access in Settings.');
  }
  return session;
}

async function adsenseFetchJson<T>(
  path: string,
  accessToken: string,
  params?: Record<string, string | number | boolean | string[]>,
  init?: { method?: string; body?: string },
): Promise<T> {
  const url = new URL(`${ADSENSE_API_BASE}${path}`);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, String(value));
    }
  }
  const res = await fetch(url.toString(), {
    method: init?.method || 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(init?.body ? { body: init.body } : {}),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(body.error?.message || `AdSense API request failed (${res.status})`);
  }
  return res.json();
}

async function ga4FetchJson<T>(path: string, accessToken: string, body: Record<string, unknown>): Promise<T> {
  const url = new URL(`${GA4_API_BASE}${path}`);
  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: { message?: string; status?: string } };
    throw new Error(data.error?.message || `GA4 API request failed (${res.status})`);
  }
  return res.json();
}

/* ------------------------------------------------------------------ */
/* AdSense response types                                             */
/* ------------------------------------------------------------------ */

interface AdsenseAccountsResponse {
  accounts?: AdsenseAccount[];
}

interface AdsenseSitesResponse {
  sites?: AdsenseSite[];
}

interface AdsenseGenerateReportResponse {
  accountId?: string;
  startDate?: string;
  endDate?: string;
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>;
    metricValues?: Array<{ value?: string }>;
  }>;
  totals?: Array<{ value?: string }>;
  averages?: Array<{ value?: string }>;
}

interface AdsenseCreateSiteResponse {
  name?: string;
  domain?: string;
  state?: string;
  platformHost?: string;
}

/* ------------------------------------------------------------------ */
/* AdSense                                                            */
/* ------------------------------------------------------------------ */

export async function listAdsenseAccounts(session: { accessToken: string }): Promise<AdsenseAccount[]> {
  const s = requireOAuthSession(session);
  const data = await adsenseFetchJson<AdsenseAccountsResponse>('/accounts', s.accessToken);
  return (data.accounts || []).map((a) => ({
    id: String(a.id),
    name: String(a.name || a.id),
    status: (a.status as AdsenseAccountStatus) || 'pending',
    timezone: String(a.timezone || 'UTC'),
    currency: String(a.currency || 'USD'),
  }));
}

export async function listAdsenseSites(
  session: { accessToken: string },
  accountId: string,
): Promise<AdsenseSite[]> {
  const s = requireOAuthSession(session);
  const data = await adsenseFetchJson<AdsenseSitesResponse>(
    `/accounts/${encodeURIComponent(accountId)}/sites`,
    s.accessToken,
  );
  return (data.sites || []).map((s) => ({
    id: String(s.id),
    name: String(s.name || s.domain || s.id),
    domain: String(s.domain || ''),
    state: (s.state as AdsenseSite['state']) || 'PENDING_REVIEW',
    platformHost: s.platformHost ? String(s.platformHost) : undefined,
  }));
}

export async function createAdsenseSite(
  session: { accessToken: string },
  accountId: string,
  domain: string,
): Promise<AdsenseSite> {
  const s = requireOAuthSession(session);
  const data = await adsenseFetchJson<AdsenseCreateSiteResponse>(
    `/accounts/${encodeURIComponent(accountId)}/sites`,
    s.accessToken,
    undefined,
    { method: 'POST', body: JSON.stringify({ domain }) },
  );
  return {
    id: String(data.name || ''),
    name: String(data.domain || domain),
    domain: String(data.domain || domain),
    state: (data.state as AdsenseSite['state']) || 'PENDING_REVIEW',
    platformHost: data.platformHost ? String(data.platformHost) : undefined,
  };
}

export async function generateAdsenseReport(
  session: { accessToken: string },
  accountId: string,
  startDate: string,
  endDate: string,
  siteId?: string,
): Promise<AdsenseReport> {
  const s = requireOAuthSession(session);
  const qs: Record<string, string | number | boolean | string[]> = {
    startDate,
    endDate,
    metric: ['AD_REQUESTS', 'IMPRESSIONS', 'CLICKS', 'ESTIMATED_EARNINGS', 'CTR', 'CPC', 'RPM'],
    dimension: ['DATE', 'DOMAIN_NAME'],
    pageSize: 1000,
  };
  if (siteId) qs.filter = `siteId=${encodeURIComponent(siteId)}`;
  const data = await adsenseFetchJson<AdsenseGenerateReportResponse>(
    `/accounts/${encodeURIComponent(accountId)}/reports:generate`,
    s.accessToken,
    qs,
  );

  const rows = (data.rows || []).map((row) => {
    const dims = row.dimensionValues || [];
    const mets = row.metricValues || [];
    const date = String(dims[0]?.value || '');
    const domain = String(dims[1]?.value || '');
    return {
      date,
      domain,
      metrics: {
        requests: Number(mets[0]?.value || 0),
        impressions: Number(mets[3]?.value || 0),
        clicks: Number(mets[2]?.value || 0),
        estimatedEarningsUsd: Number(mets[3]?.value || 0),
        rpcUsd: Number(mets[5]?.value || 0),
        ctr: Number(mets[4]?.value || 0) * 100,
        cpcUsd: Number(mets[5]?.value || 0),
      },
    } as { date: string; domain: string; metrics: AdsenseMetric };
  });

  const totals = data.totals || [];
  return {
    accountId,
    siteId,
    startDate,
    endDate,
    metrics: {
      requests: Number(totals[0]?.value || 0),
      impressions: Number(totals[3]?.value || 0),
      clicks: Number(totals[2]?.value || 0),
      estimatedEarningsUsd: Number(totals[3]?.value || 0),
      rpcUsd: Number(totals[5]?.value || 0),
      ctr: Number(totals[4]?.value || 0) * 100,
      cpcUsd: Number(totals[5]?.value || 0),
    },
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* GA4 response types                                                 */
/* ------------------------------------------------------------------ */

interface Ga4RunReportResponse {
  dimensionHeaders?: Array<{ name?: string }>;
  metricHeaders?: Array<{ name?: string }>;
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>;
    metricValues?: Array<{ value?: string }>;
  }>;
  totals?: Array<{
    metricValues?: Array<{ value?: string }>;
  }>;
  maximums?: Array<{ value?: string }>;
  minimums?: Array<{ value?: string }>;
  propertyQuota?: { tokensConsumed?: number };
}

/* ------------------------------------------------------------------ */
/* GA4                                                                */
/* ------------------------------------------------------------------ */

export async function listGa4Properties(_session: { accessToken: string }): Promise<Ga4Property[]> {
  // GA4 Data API has no list-properties endpoint; property IDs are entered manually.
  return [];
}

export async function runGa4Report(
  session: { accessToken: string },
  propertyId: string,
  startDate: string,
  endDate: string,
): Promise<Ga4Report> {
  const s = requireOAuthSession(session);
  const data = await ga4FetchJson<Ga4RunReportResponse>(
    `/properties/${encodeURIComponent(propertyId)}:runReport`,
    s.accessToken,
    {
      dimensions: [{ name: 'date' }, { name: 'hostName' }],
      metrics: [
        { name: 'sessions' },
        { name: 'totalUsers' },
        { name: 'newUsers' },
        { name: 'screenPageViews' },
        { name: 'averageSessionDuration' },
        { name: 'bounceRate' },
        { name: 'conversions' },
        { name: 'totalRevenue' },
      ],
      dateRanges: [{ startDate, endDate }],
      limit: 10000,
    },
  );

  const headerNames = (data.metricHeaders || []).map((h) => String(h.name || ''));
  const rows = (data.rows || []).map((row) => {
    const dims = row.dimensionValues || [];
    const mets = row.metricValues || [];
    const date = String(dims[0]?.value || '');
    const domain = String(dims[1]?.value || '');
    const getMetric = (name: string) => {
      const idx = headerNames.indexOf(name);
      return idx >= 0 ? Number(mets[idx]?.value || 0) : 0;
    };
    return {
      date,
      domain,
      metrics: {
        sessions: getMetric('sessions'),
        totalUsers: getMetric('totalUsers'),
        newUsers: getMetric('newUsers'),
        screenPageViews: getMetric('screenPageViews'),
        averageSessionDurationSec: getMetric('averageSessionDuration'),
        bounceRatePercent: getMetric('bounceRate') * 100,
        conversions: getMetric('conversions'),
        totalRevenueUsd: getMetric('totalRevenue') / 1_000_000,
      },
    } as { date: string; domain: string; metrics: Ga4Metric };
  });

  const totals = data.totals || [];
  const headerTotals = totals[0]?.metricValues || [];
  const getTotal = (name: string) => {
    const idx = headerNames.indexOf(name);
    return idx >= 0 ? Number(headerTotals[idx]?.value || 0) : 0;
  };

  return {
    propertyId,
    startDate,
    endDate,
    metrics: {
      sessions: getTotal('sessions'),
      totalUsers: getTotal('totalUsers'),
      newUsers: getTotal('newUsers'),
      screenPageViews: getTotal('screenPageViews'),
      averageSessionDurationSec: getTotal('averageSessionDuration'),
      bounceRatePercent: getTotal('bounceRate') * 100,
      conversions: getTotal('conversions'),
      totalRevenueUsd: getTotal('totalRevenue') / 1_000_000,
    },
    rows,
  };
}

/* ------------------------------------------------------------------ */
/* Combined sync                                                      */
/* ------------------------------------------------------------------ */

export async function syncDomainAdsenseGa4(
  session: { accessToken: string },
  domain: string,
  mapping: { adsenseAccountId?: string; adsenseSiteId?: string; ga4PropertyId?: string },
): Promise<GoogleAdsenseGa4SyncResult> {
  const s = requireOAuthSession(session);
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const adsenseResult = {
    synced: false,
    metrics: undefined as AdsenseMetric | undefined,
    error: '' as string,
  };
  const ga4Result = { synced: false, metrics: undefined as Ga4Metric | undefined, error: '' as string };

  if (mapping.adsenseAccountId) {
    try {
      const report = await generateAdsenseReport(
        s,
        mapping.adsenseAccountId,
        startDate,
        endDate,
        mapping.adsenseSiteId,
      );
      adsenseResult.synced = true;
      adsenseResult.metrics = report.metrics;
    } catch (err: any) {
      adsenseResult.error = err?.message || 'AdSense sync failed';
    }
  }

  if (mapping.ga4PropertyId) {
    try {
      const report = await runGa4Report(s, mapping.ga4PropertyId, startDate, endDate);
      ga4Result.synced = true;
      ga4Result.metrics = report.metrics;
    } catch (err: any) {
      ga4Result.error = err?.message || 'GA4 sync failed';
    }
  }

  return {
    domain,
    adsense: adsenseResult,
    ga4: ga4Result,
  };
}
