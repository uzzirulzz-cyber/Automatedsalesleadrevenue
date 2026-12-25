import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAdsenseSite,
  generateAdsenseReport,
  listAdsenseAccounts,
  listAdsensePayments,
  listAdsenseSites,
  listGa4Properties,
  runGa4Report,
  syncDomainAdsenseGa4,
} from '../server/adsense.ts';
import { adsenseAccountIdParam, ga4PropertyIdParam } from '../server/schemas/adsense.ts';

const SESSION = { accessToken: 'test-access-fixture' };
const ACCOUNT = 'pub-1234567890';
const DOMAIN = 'example.com';
const PROPERTY = '123456789';
const START = '2026-01-01';
const END = '2026-01-30';

type Reply = { ok?: boolean; status?: number; payload?: unknown };
function mockGoogle(handler: (url: URL, init: RequestInit) => Reply) {
  const mock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const reply = handler(new URL(input), init);
    return { ok: reply.ok ?? true, status: reply.status ?? 200, json: async () => reply.payload };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const site = {
  name: `accounts/${ACCOUNT}/sites/0001`,
  reportingDimensionId: '1001',
  domain: DOMAIN,
  state: 'REQUIRES_REVIEW',
};

const adHeaders = [
  { name: 'DATE', type: 'DIMENSION' },
  { name: 'OWNED_SITE_DOMAIN_NAME', type: 'DIMENSION' },
  { name: 'AD_REQUESTS', type: 'METRIC_TALLY' },
  { name: 'PAGE_VIEWS', type: 'METRIC_TALLY' },
  { name: 'IMPRESSIONS', type: 'METRIC_TALLY' },
  { name: 'CLICKS', type: 'METRIC_TALLY' },
  { name: 'ESTIMATED_EARNINGS', type: 'METRIC_CURRENCY', currencyCode: 'USD' },
];
const adCells = (values: string[]) => ({ cells: values.map((value) => ({ value })) });
function adFixture(domain = DOMAIN) {
  return {
    headers: adHeaders,
    rows: [adCells([START, domain, '1000', '450', '800', '16', '12.34'])],
    totals: adCells(['', '', '1000', '450', '800', '16', '12.34']),
    totalMatchedRows: '1',
  };
}

const gaNames = [
  'sessions',
  'totalUsers',
  'newUsers',
  'screenPageViews',
  'averageSessionDuration',
  'bounceRate',
  'keyEvents',
  'totalRevenue',
];
const gaCells = (values: string[]) => ({ metricValues: values.map((value) => ({ value })) });
function gaFixture(domain = DOMAIN) {
  return {
    dimensionHeaders: [{ name: 'date' }, { name: 'hostName' }],
    metricHeaders: gaNames.map((name) => ({ name })),
    rows: [
      {
        dimensionValues: [{ value: '20260101' }, { value: domain }],
        ...gaCells(['100', '60', '30', '200', '120', '0.45', '5', '18.50']),
      },
    ],
    totals: [gaCells(['100', '60', '30', '200', '120', '0.45', '5', '18.50'])],
    rowCount: 1,
    metadata: { currencyCode: 'USD' },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('Google reporting resource identifiers', () => {
  it('validates route parameter objects and real publisher IDs', () => {
    expect(adsenseAccountIdParam.parse({ accountId: ACCOUNT })).toEqual({ accountId: ACCOUNT });
    expect(adsenseAccountIdParam.safeParse({ accountId: '../wrong' }).success).toBe(false);
    expect(ga4PropertyIdParam.parse({ propertyId: PROPERTY })).toEqual({ propertyId: PROPERTY });
    expect(ga4PropertyIdParam.safeParse({ propertyId: 'not-a-property' }).success).toBe(false);
  });

  it('maps account resource names/state and follows provider pagination', async () => {
    const mock = mockGoogle((url) =>
      url.searchParams.has('pageToken')
        ? { payload: { accounts: [{ name: 'accounts/pub-999', state: 'CLOSED' }] } }
        : {
            payload: {
              accounts: [
                {
                  name: `accounts/${ACCOUNT}`,
                  displayName: 'Example',
                  state: 'READY',
                  timeZone: { id: 'Asia/Karachi' },
                },
              ],
              nextPageToken: 'next',
            },
          },
    );
    const accounts = await listAdsenseAccounts(SESSION);
    expect(accounts).toEqual([
      { id: ACCOUNT, name: 'Example', status: 'active', timezone: 'Asia/Karachi', currency: 'Not reported' },
      {
        id: 'pub-999',
        name: 'pub-999',
        status: 'disabled',
        timezone: 'Not reported',
        currency: 'Not reported',
      },
    ]);
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('rejects a repeated provider pagination token', async () => {
    mockGoogle(() => ({ payload: { accounts: [], nextPageToken: 'repeat' } }));
    await expect(listAdsenseAccounts(SESSION)).rejects.toThrow('repeated pagination token');
  });

  it('uses the official site identifier and preserves review status', async () => {
    mockGoogle((url) => {
      expect(url.pathname).toBe(`/v2/accounts/${ACCOUNT}/sites`);
      return { payload: { sites: [site] } };
    });
    expect(await listAdsenseSites(SESSION, ACCOUNT)).toEqual([
      { id: '1001', name: DOMAIN, domain: DOMAIN, state: 'REQUIRES_REVIEW', resourceName: site.name },
    ]);
  });

  it('verifies existing sites read-only and never invents a site creation', async () => {
    const mock = mockGoogle((_url, init) => {
      expect(init.method).toBe('GET');
      return { payload: { sites: [site] } };
    });
    expect((await createAdsenseSite(SESSION, ACCOUNT, DOMAIN)).state).toBe('REQUIRES_REVIEW');
    await expect(createAdsenseSite(SESSION, ACCOUNT, 'missing.example')).rejects.toThrow('not listed');
    expect(mock).toHaveBeenCalledTimes(2);
  });

  it('preserves publisher paid and unpaid amounts without attributing them to domains', async () => {
    mockGoogle((url) => {
      expect(url.pathname).toBe(`/v2/accounts/${ACCOUNT}/payments`);
      return {
        payload: {
          payments: [
            { name: `accounts/${ACCOUNT}/payments/unpaid`, amount: '€12.34' },
            { name: `accounts/${ACCOUNT}/payments/2026-01-21`, amount: '€105.67' },
            { name: `accounts/${ACCOUNT}/payments/youtube-unpaid`, amount: '$25.00' },
          ],
        },
      };
    });
    expect(await listAdsensePayments(SESSION, ACCOUNT)).toEqual([
      {
        id: `accounts/${ACCOUNT}/payments/unpaid`,
        accountId: ACCOUNT,
        status: 'unpaid',
        amountFormatted: '€12.34',
      },
      {
        id: `accounts/${ACCOUNT}/payments/2026-01-21`,
        accountId: ACCOUNT,
        status: 'paid',
        date: '2026-01-21',
        amountFormatted: '€105.67',
      },
    ]);
  });

  it('lists GA4 properties from the Admin account summaries API', async () => {
    mockGoogle((url) => {
      expect(url.origin).toBe('https://analyticsadmin.googleapis.com');
      expect(url.pathname).toBe('/v1beta/accountSummaries');
      return {
        payload: {
          accountSummaries: [
            { propertySummaries: [{ property: `properties/${PROPERTY}`, displayName: 'Example Analytics' }] },
          ],
        },
      };
    });
    expect(await listGa4Properties(SESSION)).toEqual([
      {
        id: PROPERTY,
        name: `properties/${PROPERTY}`,
        displayName: 'Example Analytics',
        status: 'active',
        timezone: 'Not reported',
        currency: 'Not reported',
      },
    ]);
  });

  it('fails when authorization, identifiers, or dates are invalid', async () => {
    const mock = mockGoogle(() => ({ payload: {} }));
    await expect(listAdsenseAccounts({ accessToken: '' })).rejects.toThrow('OAuth not connected');
    await expect(generateAdsenseReport(SESSION, 'not-an-account', START, END)).rejects.toThrow(
      'Invalid AdSense',
    );
    await expect(runGa4Report(SESSION, 'abc', START, END)).rejects.toThrow('Invalid GA4');
    await expect(generateAdsenseReport(SESSION, ACCOUNT, '2026-02-30', END)).rejects.toThrow(
      'Invalid report date',
    );
    await expect(runGa4Report(SESSION, PROPERTY, END, START)).rejects.toThrow('start date');
    expect(mock).not.toHaveBeenCalled();
  });
});

describe('AdSense v2 headers and cells', () => {
  it('uses repeated parameters, dotted date parts, USD currency, and independent counts', async () => {
    mockGoogle((url) => {
      expect(url.pathname).toBe(`/v2/accounts/${ACCOUNT}/reports:generate`);
      expect(url.searchParams.getAll('dimensions')).toEqual(['DATE', 'OWNED_SITE_DOMAIN_NAME']);
      expect(url.searchParams.getAll('metrics')).toEqual([
        'AD_REQUESTS',
        'PAGE_VIEWS',
        'IMPRESSIONS',
        'CLICKS',
        'ESTIMATED_EARNINGS',
      ]);
      expect(url.searchParams.get('startDate.year')).toBe('2026');
      expect(url.searchParams.get('endDate.day')).toBe('30');
      expect(url.searchParams.get('currencyCode')).toBe('USD');
      return { payload: adFixture() };
    });
    const report = await generateAdsenseReport(SESSION, ACCOUNT, START, END);
    expect(report.metrics).toMatchObject({
      requests: 1000,
      pageViews: 450,
      impressions: 800,
      clicks: 16,
      estimatedEarningsUsd: 12.34,
      ctr: 2,
    });
    expect(report.metrics.rpcUsd).toBeCloseTo(15.425);
    expect(report.metrics.cpcUsd).toBeCloseTo(0.77125);
    expect(report.rows[0].metrics.impressions).toBe(800);
  });

  it('resolves a selected site to its real owned-site domain filter', async () => {
    mockGoogle((url) => {
      if (url.pathname.endsWith('/sites')) return { payload: { sites: [site] } };
      expect(url.searchParams.getAll('filters')).toEqual([`OWNED_SITE_DOMAIN_NAME==${DOMAIN}`]);
      return { payload: adFixture() };
    });
    expect((await generateAdsenseReport(SESSION, ACCOUNT, START, END, site.name)).rows[0].domain).toBe(
      DOMAIN,
    );
    await expect(generateAdsenseReport(SESSION, ACCOUNT, START, END, 'unknown')).rejects.toThrow(
      'not listed',
    );
  });

  it('distinguishes an empty verified report from a broken or mislabeled response', async () => {
    mockGoogle(() => ({ payload: { headers: adHeaders, rows: [], totalMatchedRows: '0' } }));
    expect((await generateAdsenseReport(SESSION, ACCOUNT, START, END)).metrics.impressions).toBe(0);
    mockGoogle(() => ({ payload: { rows: [] } }));
    await expect(generateAdsenseReport(SESSION, ACCOUNT, START, END)).rejects.toThrow('metric headers');
    mockGoogle(() => ({
      payload: {
        ...adFixture(),
        headers: [...adHeaders.slice(0, -1), { name: 'ESTIMATED_EARNINGS', currencyCode: 'EUR' }],
      },
    }));
    await expect(generateAdsenseReport(SESSION, ACCOUNT, START, END)).rejects.toThrow(
      'requested USD currency',
    );
    mockGoogle(() => ({ payload: { ...adFixture(), totals: undefined } }));
    await expect(generateAdsenseReport(SESSION, ACCOUNT, START, END)).rejects.toThrow(
      'totals are unavailable',
    );
    mockGoogle(() => ({ payload: { ...adFixture(), totalMatchedRows: '2' } }));
    await expect(generateAdsenseReport(SESSION, ACCOUNT, START, END)).rejects.toThrow('truncated');
  });
});

describe('GA4 domain and period aggregates', () => {
  it('requests exact hostname filtering and provider totals, uses keyEvents and currency units', async () => {
    mockGoogle((url, init) => {
      expect(url.pathname).toBe(`/v1beta/properties/${PROPERTY}:runReport`);
      const body = JSON.parse(String(init.body));
      expect(body.dimensionFilter.filter).toEqual({
        fieldName: 'hostName',
        inListFilter: { values: [DOMAIN, 'www.' + DOMAIN], caseSensitive: false },
      });
      expect(body.metricAggregations).toEqual(['TOTAL']);
      expect(body.metrics.map((metric: { name: string }) => metric.name)).toContain('keyEvents');
      expect(body.currencyCode).toBe('USD');
      return { payload: gaFixture() };
    });
    const report = await runGa4Report(SESSION, PROPERTY, START, END, DOMAIN);
    expect(report.metrics).toMatchObject({
      sessions: 100,
      totalUsers: 60,
      totalRevenueUsd: 18.5,
      conversions: 5,
      bounceRatePercent: 45,
    });
    expect(report.rows[0].date).toBe(START);
  });

  it('never sums distinct users across hostnames/days or claims an unavailable total as zero', async () => {
    mockGoogle(() => ({ payload: { ...gaFixture(), totals: undefined } }));
    await expect(runGa4Report(SESSION, PROPERTY, START, END, DOMAIN)).rejects.toThrow('totals unavailable');
    mockGoogle(() => ({ payload: gaFixture('another.example') }));
    await expect(runGa4Report(SESSION, PROPERTY, START, END, DOMAIN)).rejects.toThrow('unexpected hostname');
    mockGoogle(() => ({ payload: { ...gaFixture(), rows: [], totals: [], rowCount: 0 } }));
    expect((await runGa4Report(SESSION, PROPERTY, START, END, DOMAIN)).metrics.sessions).toBe(0);
  });
});

describe('domain sync results', () => {
  it('filters two domains sharing an account and property, without counting estimated earnings as sales', async () => {
    const other = 'other.example';
    mockGoogle((url, init) => {
      if (url.hostname === 'adsense.googleapis.com') {
        const filter = url.searchParams.get('filters');
        const domain = filter?.split('==')[1];
        const result = adFixture(domain);
        if (domain === other) result.totals = adCells(['', '', '20', '10', '15', '1', '1.10']);
        return { payload: result };
      }
      const filter = JSON.parse(String(init.body)).dimensionFilter.filter.inListFilter.values[0];
      const result = gaFixture(filter);
      if (filter === other) result.totals = [gaCells(['22', '12', '10', '44', '80', '0.2', '1', '2.10'])];
      return { payload: result };
    });
    const mappings = { adsenseAccountId: ACCOUNT, ga4PropertyId: PROPERTY };
    const a = await syncDomainAdsenseGa4(SESSION, DOMAIN, mappings);
    const b = await syncDomainAdsenseGa4(SESSION, other, mappings);
    expect(a.adsense.metrics?.estimatedEarningsUsd).toBe(12.34);
    expect(b.adsense.metrics?.estimatedEarningsUsd).toBe(1.1);
    expect(a.ga4.metrics?.sessions).toBe(100);
    expect(b.ga4.metrics?.sessions).toBe(22);
    expect(a.currency).toBe('USD');
    expect(a.endDate && a.startDate && a.checkedAt).toBeTruthy();
  });

  it('keeps provider failures distinct from unconfigured sources', async () => {
    mockGoogle(() => ({ ok: false, status: 403, payload: { error: { message: 'Quota exceeded' } } }));
    const a = await syncDomainAdsenseGa4(SESSION, DOMAIN, { adsenseAccountId: ACCOUNT });
    expect(a.adsense).toEqual({ synced: false, error: 'Quota exceeded' });
    expect(a.ga4).toEqual({ synced: false });
    const b = await syncDomainAdsenseGa4(SESSION, DOMAIN, { ga4PropertyId: PROPERTY });
    expect(b.ga4).toEqual({ synced: false, error: 'Quota exceeded' });
    expect(b.adsense).toEqual({ synced: false });
  });
});
