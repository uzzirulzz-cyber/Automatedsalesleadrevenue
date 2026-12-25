import type {
  AdsenseAccount,
  AdsenseMetric,
  AdsensePayment,
  AdsenseReport,
  AdsenseSite,
  Ga4Metric,
  Ga4Property,
  Ga4Report,
  GoogleAdsenseGa4SyncResult,
} from '../src/types.ts';

const ADSENSE_API_BASE = 'https://adsense.googleapis.com/v2';
const GA4_API_BASE = 'https://analyticsdata.googleapis.com/v1beta';
const GA4_ADMIN_BASE = 'https://analyticsadmin.googleapis.com/v1beta';
const REPORT_CURRENCY = 'USD';
type Session = { accessToken: string };
type Query = Record<string, string | number | string[]>;
type Page = { nextPageToken?: string };
type Cell = { value?: string };
type AdsenseRow = { cells?: Cell[] };

function requireOAuthSession(session: Session | null): Session {
  if (!session?.accessToken) {
    throw new Error('Google OAuth not connected. Authorize read-only AdSense and GA4 access in Settings.');
  }
  return session;
}

async function googleJson<T>(
  base: string,
  path: string,
  session: Session,
  params?: Query,
  body?: Record<string, unknown>,
): Promise<T> {
  const s = requireOAuthSession(session);
  const url = new URL(base + path);
  for (const [key, value] of Object.entries(params || {})) {
    for (const item of Array.isArray(value) ? value : [value]) {
      url.searchParams.append(key, String(item));
    }
  }
  const response = await fetch(url.toString(), {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${s.accessToken}`,
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) {
    const payload = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(payload.error?.message || `Google report request failed (${response.status})`);
  }
  return response.json();
}

async function allPages<T extends Page, R>(
  fetchPage: (pageToken?: string) => Promise<T>,
  rows: (page: T) => R[],
): Promise<R[]> {
  const result: R[] = [];
  const seen = new Set<string>();
  let token: string | undefined;
  do {
    const page = await fetchPage(token);
    result.push(...rows(page));
    token = page.nextPageToken || undefined;
    if (token && seen.has(token)) throw new Error('Google returned a repeated pagination token.');
    if (token) seen.add(token);
  } while (token);
  return result;
}

function accountId(raw: string): string {
  const id = raw.replace(/^accounts\//, '');
  if (/^pub-\d+$/.test(id)) return id;
  if (/^\d+$/.test(id)) return `pub-${id}`;
  throw new Error('Invalid AdSense publisher account ID.');
}

function propertyId(raw: string): string {
  const id = raw.replace(/^properties\//, '');
  if (!/^[1-9]\d*$/.test(id)) throw new Error('Invalid GA4 property ID.');
  return id;
}

function hostname(raw: string): string {
  const domain = raw.toLowerCase().trim().replace(/\.$/, '');
  if (
    !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      domain,
    )
  ) {
    throw new Error('Enter a valid domain without a URL path.');
  }
  return domain;
}

function dateParts(date: string): { year: number; month: number; day: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Report dates must be YYYY-MM-DD.');
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Invalid report date.');
  }
  return { year: parsed.getUTCFullYear(), month: parsed.getUTCMonth() + 1, day: parsed.getUTCDate() };
}

function numeric(cell: Cell | undefined, metric: string): number {
  if (cell?.value === undefined || cell.value.trim() === '' || !Number.isFinite(Number(cell.value))) {
    throw new Error(`Google report is missing a valid ${metric} value.`);
  }
  return Number(cell.value);
}

function requireHeaders(names: string[], required: readonly string[]): void {
  if (new Set(names).size !== names.length || required.some((name) => !names.includes(name))) {
    throw new Error('Google report has missing or duplicate metric headers.');
  }
}

interface AccountResource {
  name?: string;
  displayName?: string;
  timeZone?: { id?: string };
  state?: string;
}
interface SiteResource {
  name?: string;
  reportingDimensionId?: string;
  domain?: string;
  state?: AdsenseSite['state'];
}
interface AdsenseResponse {
  headers?: Array<{ name?: string; type?: string; currencyCode?: string }>;
  rows?: AdsenseRow[];
  totals?: AdsenseRow;
  totalMatchedRows?: string;
}
const ADSENSE_METRICS = ['AD_REQUESTS', 'PAGE_VIEWS', 'IMPRESSIONS', 'CLICKS', 'ESTIMATED_EARNINGS'] as const;
const ADSENSE_DIMENSIONS = ['DATE', 'OWNED_SITE_DOMAIN_NAME'] as const;

export async function listAdsenseAccounts(session: Session): Promise<AdsenseAccount[]> {
  const accounts = await allPages(
    (pageToken) =>
      googleJson<Page & { accounts?: AccountResource[] }>(ADSENSE_API_BASE, '/accounts', session, {
        pageSize: 100,
        ...(pageToken ? { pageToken } : {}),
      }),
    (page) => page.accounts || [],
  );
  return accounts.map((a) => ({
    id: accountId(a.name || ''),
    name: a.displayName || accountId(a.name || ''),
    status:
      a.state === 'READY'
        ? 'active'
        : a.state === 'CLOSED'
          ? 'disabled'
          : a.state === 'NEEDS_ATTENTION'
            ? 'notApproved'
            : 'pending',
    timezone: a.timeZone?.id || 'Not reported',
    currency: 'Not reported',
  }));
}

export async function listAdsenseSites(session: Session, rawAccount: string): Promise<AdsenseSite[]> {
  const id = accountId(rawAccount);
  const sites = await allPages(
    (pageToken) =>
      googleJson<Page & { sites?: SiteResource[] }>(ADSENSE_API_BASE, `/accounts/${id}/sites`, session, {
        pageSize: 100,
        ...(pageToken ? { pageToken } : {}),
      }),
    (page) => page.sites || [],
  );
  return sites.map((site) => {
    if (!site.name || !site.domain) throw new Error('Google returned an incomplete site resource.');
    return {
      id: site.reportingDimensionId || site.name,
      name: site.domain,
      domain: hostname(site.domain),
      state: site.state || 'STATE_UNSPECIFIED',
      resourceName: site.name,
    };
  });
}

/** Google exposes sites.list/get, not sites.create. Verify an existing site rather than fake creation. */
export async function createAdsenseSite(
  session: Session,
  rawAccount: string,
  domain: string,
): Promise<AdsenseSite> {
  const target = hostname(domain);
  const site = (await listAdsenseSites(session, rawAccount)).find((candidate) => candidate.domain === target);
  if (!site)
    throw new Error('Site is not listed. Add it in the Google AdSense Sites dashboard, then refresh.');
  return site;
}

/** Payment history is publisher-level; preserve Google's formatted currency, never allocate it to domains. */
export async function listAdsensePayments(session: Session, rawAccount: string): Promise<AdsensePayment[]> {
  const id = accountId(rawAccount);
  const response = await googleJson<{
    payments?: Array<{
      name?: string;
      date?: { year?: number; month?: number; day?: number };
      amount?: string;
    }>;
  }>(ADSENSE_API_BASE, `/accounts/${id}/payments`, session);
  const prefix = `accounts/${id}/payments/`;
  return (response.payments || []).flatMap<AdsensePayment>((payment) => {
    if (!payment.name?.startsWith(prefix) || !payment.amount)
      throw new Error('Google returned an incomplete payment record.');
    const key = payment.name.slice(prefix.length);
    if (key.startsWith('youtube-')) return [];
    if (key === 'unpaid')
      return [
        { id: payment.name, accountId: id, status: 'unpaid' as const, amountFormatted: payment.amount },
      ];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new Error('Unknown AdSense payment resource.');
    dateParts(key);
    return [
      {
        id: payment.name,
        accountId: id,
        status: 'paid' as const,
        date: key,
        amountFormatted: payment.amount,
      },
    ];
  });
}

function adsenseMetric(cells: Cell[], names: string[]): AdsenseMetric {
  const read = (name: string) => numeric(cells[names.indexOf(name)], name);
  const requests = read('AD_REQUESTS');
  const pageViews = read('PAGE_VIEWS');
  const impressions = read('IMPRESSIONS');
  const clicks = read('CLICKS');
  const estimatedEarningsUsd = read('ESTIMATED_EARNINGS');
  return {
    requests,
    pageViews,
    impressions,
    clicks,
    estimatedEarningsUsd,
    rpcUsd: impressions ? (estimatedEarningsUsd / impressions) * 1000 : 0,
    ctr: impressions ? (clicks / impressions) * 100 : 0,
    cpcUsd: clicks ? estimatedEarningsUsd / clicks : 0,
  };
}

export async function generateAdsenseReport(
  session: Session,
  rawAccount: string,
  startDate: string,
  endDate: string,
  siteId?: string,
  domain?: string,
): Promise<AdsenseReport> {
  const id = accountId(rawAccount);
  const start = dateParts(startDate),
    end = dateParts(endDate);
  if (startDate > endDate) throw new Error('Report start date must be no later than its end date.');
  const filters: string[] = [];
  const target = domain ? hostname(domain) : undefined;
  if (target) filters.push(`OWNED_SITE_DOMAIN_NAME==${target}`);
  if (siteId && !target) {
    // IDs returned by sites.list are reporting dimension IDs, not arbitrary URLs.
    const site = (await listAdsenseSites(session, id)).find(
      (candidate) => candidate.id === siteId || candidate.resourceName === siteId,
    );
    if (!site) throw new Error('Selected AdSense site is not listed under this account.');
    filters.push(`OWNED_SITE_DOMAIN_NAME==${site.domain}`);
  }
  const data = await googleJson<AdsenseResponse>(
    ADSENSE_API_BASE,
    `/accounts/${id}/reports:generate`,
    session,
    {
      dateRange: 'CUSTOM',
      'startDate.year': start.year,
      'startDate.month': start.month,
      'startDate.day': start.day,
      'endDate.year': end.year,
      'endDate.month': end.month,
      'endDate.day': end.day,
      metrics: [...ADSENSE_METRICS],
      dimensions: [...ADSENSE_DIMENSIONS],
      filters,
      currencyCode: REPORT_CURRENCY,
      limit: 100000,
    },
  );
  const names = (data.headers || []).map((header) => header.name || '');
  requireHeaders(names, [...ADSENSE_DIMENSIONS, ...ADSENSE_METRICS]);
  if (
    data.headers?.find((header) => header.name === 'ESTIMATED_EARNINGS')?.currencyCode !== REPORT_CURRENCY
  ) {
    throw new Error('AdSense report did not return the requested USD currency.');
  }
  if (data.totalMatchedRows !== undefined && Number(data.totalMatchedRows) !== (data.rows || []).length) {
    throw new Error('AdSense report is incomplete or truncated.');
  }
  const rows = (data.rows || []).map(({ cells = [] }) => {
    const date = cells[names.indexOf('DATE')]?.value;
    const rowDomain = cells[names.indexOf('OWNED_SITE_DOMAIN_NAME')]?.value;
    if (!date || !rowDomain) throw new Error('AdSense report has an invalid date or domain row.');
    if (target && rowDomain.toLowerCase() !== target)
      throw new Error('AdSense report returned an unexpected domain.');
    return { date, domain: rowDomain, metrics: adsenseMetric(cells, names) };
  });
  const metrics = data.totals?.cells
    ? adsenseMetric(data.totals.cells, names)
    : rows.length === 0 && (data.totalMatchedRows === '0' || data.totalMatchedRows === undefined)
      ? {
          requests: 0,
          pageViews: 0,
          impressions: 0,
          clicks: 0,
          estimatedEarningsUsd: 0,
          rpcUsd: 0,
          ctr: 0,
          cpcUsd: 0,
        }
      : undefined;
  if (!metrics) throw new Error('AdSense report totals are unavailable.');
  return {
    accountId: id,
    siteId,
    domain: target,
    startDate,
    endDate,
    metrics,
    rows,
    currency: REPORT_CURRENCY,
  };
}

interface GaRow {
  dimensionValues?: Cell[];
  metricValues?: Cell[];
}
interface GaResponse {
  dimensionHeaders?: Array<{ name?: string }>;
  metricHeaders?: Array<{ name?: string }>;
  rows?: GaRow[];
  totals?: GaRow[];
  rowCount?: number;
  metadata?: { currencyCode?: string };
}
const GA_METRICS = [
  'sessions',
  'totalUsers',
  'newUsers',
  'screenPageViews',
  'averageSessionDuration',
  'bounceRate',
  'keyEvents',
  'totalRevenue',
] as const;
const GA_DIMENSIONS = ['date', 'hostName'] as const;

interface AccountSummary {
  propertySummaries?: Array<{ property?: string; displayName?: string }>;
}
export async function listGa4Properties(session: Session): Promise<Ga4Property[]> {
  const summaries = await allPages(
    (pageToken) =>
      googleJson<Page & { accountSummaries?: AccountSummary[] }>(
        GA4_ADMIN_BASE,
        '/accountSummaries',
        session,
        { pageSize: 100, ...(pageToken ? { pageToken } : {}) },
      ),
    (page) => page.accountSummaries || [],
  );
  const unique = new Map<string, Ga4Property>();
  for (const summary of summaries) {
    for (const property of summary.propertySummaries || []) {
      const id = propertyId(property.property || '');
      unique.set(id, {
        id,
        name: property.property!,
        displayName: property.displayName || id,
        status: 'active',
        timezone: 'Not reported',
        currency: 'Not reported',
      });
    }
  }
  return [...unique.values()];
}

function gaMetric(values: Cell[], names: string[]): Ga4Metric {
  const read = (name: string) => numeric(values[names.indexOf(name)], name);
  return {
    sessions: read('sessions'),
    totalUsers: read('totalUsers'),
    newUsers: read('newUsers'),
    screenPageViews: read('screenPageViews'),
    averageSessionDurationSec: read('averageSessionDuration'),
    bounceRatePercent: read('bounceRate') * 100,
    conversions: read('keyEvents'),
    totalRevenueUsd: read('totalRevenue'),
  };
}

export async function runGa4Report(
  session: Session,
  rawProperty: string,
  startDate: string,
  endDate: string,
  domain?: string,
): Promise<Ga4Report> {
  const id = propertyId(rawProperty);
  dateParts(startDate);
  dateParts(endDate);
  if (startDate > endDate) throw new Error('Report start date must be no later than its end date.');
  const target = domain ? hostname(domain) : undefined;
  // Only the mapped hostname and its common www alias are included; shared-property totals are not used.
  const values = target
    ? [...new Set([target, target.startsWith('www.') ? target.slice(4) : `www.${target}`])]
    : [];
  const data = await googleJson<GaResponse>(GA4_API_BASE, `/properties/${id}:runReport`, session, undefined, {
    dimensions: GA_DIMENSIONS.map((name) => ({ name })),
    metrics: GA_METRICS.map((name) => ({ name })),
    dateRanges: [{ startDate, endDate }],
    ...(target
      ? {
          dimensionFilter: {
            filter: { fieldName: 'hostName', inListFilter: { values, caseSensitive: false } },
          },
        }
      : {}),
    metricAggregations: ['TOTAL'],
    currencyCode: REPORT_CURRENCY,
    limit: 10000,
  });
  const names = (data.metricHeaders || []).map((h) => h.name || '');
  const dims = (data.dimensionHeaders || []).map((h) => h.name || '');
  requireHeaders(names, GA_METRICS);
  requireHeaders(dims, GA_DIMENSIONS);
  if (data.metadata?.currencyCode && data.metadata.currencyCode !== REPORT_CURRENCY) {
    throw new Error('GA4 report did not return the requested USD currency.');
  }
  if (data.rowCount !== undefined && data.rowCount !== (data.rows || []).length)
    throw new Error('GA4 report is incomplete or truncated.');
  const rows = (data.rows || []).map((row) => {
    const date = row.dimensionValues?.[dims.indexOf('date')]?.value;
    const host = row.dimensionValues?.[dims.indexOf('hostName')]?.value;
    if (!date || !host) throw new Error('GA4 report has an invalid date or hostname row.');
    if (target && !values.includes(host.toLowerCase()))
      throw new Error('GA4 report returned an unexpected hostname.');
    return {
      date: /^\d{8}$/.test(date) ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}` : date,
      domain: host,
      metrics: gaMetric(row.metricValues || [], names),
    };
  });
  // Distinct users and non-additive metrics must use the requested provider aggregate, never sum daily rows.
  const totals = data.totals?.[0]?.metricValues;
  const metrics = totals
    ? gaMetric(totals, names)
    : rows.length === 0
      ? {
          sessions: 0,
          totalUsers: 0,
          newUsers: 0,
          screenPageViews: 0,
          averageSessionDurationSec: 0,
          bounceRatePercent: 0,
          conversions: 0,
          totalRevenueUsd: 0,
        }
      : undefined;
  if (!metrics) throw new Error('GA4 report totals unavailable; no domain totals were recorded.');
  return { propertyId: id, domain: target, startDate, endDate, metrics, rows, currency: REPORT_CURRENCY };
}

export async function syncDomainAdsenseGa4(
  session: Session,
  rawDomain: string,
  mapping: { adsenseAccountId?: string; adsenseSiteId?: string; ga4PropertyId?: string },
): Promise<GoogleAdsenseGa4SyncResult> {
  const s = requireOAuthSession(session);
  const domain = hostname(rawDomain);
  // Use completed days; current-day provider figures can be partial.
  const endDate = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const adsense: GoogleAdsenseGa4SyncResult['adsense'] = { synced: false };
  const ga4: GoogleAdsenseGa4SyncResult['ga4'] = { synced: false };
  if (mapping.adsenseAccountId) {
    try {
      const report = await generateAdsenseReport(
        s,
        mapping.adsenseAccountId,
        startDate,
        endDate,
        mapping.adsenseSiteId,
        domain,
      );
      adsense.synced = true;
      adsense.metrics = report.metrics;
      adsense.rows = report.rows;
    } catch (err: any) {
      adsense.error = err?.message || 'AdSense sync failed';
    }
  }
  if (mapping.ga4PropertyId) {
    try {
      const report = await runGa4Report(s, mapping.ga4PropertyId, startDate, endDate, domain);
      ga4.synced = true;
      ga4.metrics = report.metrics;
      ga4.rows = report.rows;
    } catch (err: any) {
      ga4.error = err?.message || 'GA4 sync failed';
    }
  }
  return {
    domain,
    startDate,
    endDate,
    currency: REPORT_CURRENCY,
    checkedAt: new Date().toISOString(),
    adsense,
    ga4,
  };
}
