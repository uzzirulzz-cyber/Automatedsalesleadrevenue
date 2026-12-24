import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AdsenseAccount, AdsenseSite } from '../src/types.ts';
import {
  createAdsenseSite,
  generateAdsenseReport,
  listAdsenseAccounts,
  listAdsenseSites,
  listGa4Properties,
  runGa4Report,
  syncDomainAdsenseGa4,
} from '../server/adsense.ts';

interface Reply {
  ok?: boolean;
  status?: number;
  payload?: unknown;
  badJson?: boolean;
}

function stubUrlFetch(routes: Record<string, Reply>, fallback: Reply = {}) {
  const resolved = { ok: true, status: 200, payload: {}, ...fallback };
  const mock = vi.fn(async (input: any, _init?: any) => {
    const url = String(input);
    for (const key of Object.keys(routes)) {
      if (url.includes(key)) {
        const reply = routes[key]!;
        if (reply.badJson) {
          return {
            ok: reply.ok ?? true,
            status: reply.status ?? 200,
            json: async () => {
              throw new Error('invalid JSON payload');
            },
          };
        }
        return {
          ok: reply.ok ?? true,
          status: reply.status ?? 200,
          json: async () => reply.payload,
        };
      }
    }
    return { ok: resolved.ok, status: resolved.status, json: async () => resolved.payload };
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const SESSION = { accessToken: 'test-access-token' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('listAdsenseAccounts', () => {
  it('maps AdSense accounts from the API response', async () => {
    stubUrlFetch({
      '/accounts': {
        payload: {
          accounts: [{ id: '123', name: 'My Account', status: 'ACTIVE', timezone: 'UTC', currency: 'USD' }],
        },
      },
    });

    const accounts = await listAdsenseAccounts(SESSION);
    expect(accounts).toEqual([
      {
        id: '123',
        name: 'My Account',
        status: 'ACTIVE',
        timezone: 'UTC',
        currency: 'USD',
      } as unknown as AdsenseAccount,
    ]);
  });

  it('defaults missing fields', async () => {
    stubUrlFetch({
      '/accounts': { payload: { accounts: [{ id: '456' }] } },
    });

    const accounts = await listAdsenseAccounts(SESSION);
    expect(accounts[0].name).toBe('456');
    expect(accounts[0].status).toBe('pending');
    expect(accounts[0].timezone).toBe('UTC');
    expect(accounts[0].currency).toBe('USD');
  });

  it('throws when the session has no access token', async () => {
    await expect(listAdsenseAccounts({ accessToken: '' } as any)).rejects.toThrow(
      'Google OAuth not connected',
    );
  });
});

describe('listAdsenseSites', () => {
  it('maps AdSense sites from the API response', async () => {
    stubUrlFetch({
      '/accounts/123/sites': {
        payload: {
          sites: [
            {
              id: 'site-1',
              name: 'Example Site',
              domain: 'example.com',
              state: 'APPROVED',
              platformHost: 'www.example.com',
            },
          ],
        },
      },
    });

    const sites = await listAdsenseSites(SESSION, '123');
    expect(sites).toEqual([
      {
        id: 'site-1',
        name: 'Example Site',
        domain: 'example.com',
        state: 'APPROVED',
        platformHost: 'www.example.com',
      } as unknown as AdsenseSite,
    ]);
  });

  it('defaults missing site fields', async () => {
    stubUrlFetch({
      '/accounts/123/sites': { payload: { sites: [{ id: 'site-2' }] } },
    });

    const sites = await listAdsenseSites(SESSION, '123');
    expect(sites[0].domain).toBe('');
    expect(sites[0].state).toBe('PENDING_REVIEW');
    expect(sites[0].platformHost).toBeUndefined();
  });
});

describe('createAdsenseSite', () => {
  it('creates a site and maps the response', async () => {
    stubUrlFetch({
      '/accounts/123/sites': {
        payload: {
          name: 'accounts/123/sites/site-3',
          domain: 'newsite.com',
          state: 'APPROVED',
          platformHost: 'www.newsite.com',
        },
      },
    });

    const site = await createAdsenseSite(SESSION, '123', 'newsite.com');
    expect(site.id).toBe('accounts/123/sites/site-3');
    expect(site.domain).toBe('newsite.com');
    expect(site.state).toBe('APPROVED');
    expect(site.platformHost).toBe('www.newsite.com');
  });

  it('maps create site response with fallback to input domain', async () => {
    stubUrlFetch({
      '/accounts/123/sites': {
        payload: { name: 'accounts/123/sites/site-4' },
      },
    });

    const site = await createAdsenseSite(SESSION, '123', 'example.com');
    expect(site.id).toBe('accounts/123/sites/site-4');
    expect(site.domain).toBe('example.com');
    expect(site.name).toBe('example.com');
  });
});

describe('generateAdsenseReport', () => {
  it('generates a report with rows and totals', async () => {
    stubUrlFetch({
      '/accounts/123/reports:generate': {
        payload: {
          totals: [
            { value: '1000' }, // requests
            { value: '200' }, // unused
            { value: '50' }, // clicks
            { value: '10000' }, // impressions
            { value: '0.05' }, // ctr
            { value: '0.50' }, // cpc
            { value: '5.00' }, // rpm
          ],
          rows: [
            {
              dimensionValues: [{ value: '2024-01-01' }, { value: 'example.com' }],
              metricValues: [
                { value: '100' },
                { value: '20' },
                { value: '5' },
                { value: '1000' },
                { value: '0.05' },
                { value: '0.50' },
                { value: '5.00' },
              ],
            },
          ],
        },
      },
    });

    const report = await generateAdsenseReport(SESSION, '123', '2024-01-01', '2024-01-31');
    expect(report.accountId).toBe('123');
    expect(report.metrics.requests).toBe(1000);
    expect(report.metrics.impressions).toBe(10000);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0].date).toBe('2024-01-01');
    expect(report.rows[0].domain).toBe('example.com');
  });

  it('applies siteId filter when provided', async () => {
    let capturedUrl = '';
    const mock = vi.fn(async (input: any) => {
      capturedUrl = String(input);
      return {
        ok: true,
        status: 200,
        json: async () => ({ totals: [], rows: [] }),
      };
    });
    vi.stubGlobal('fetch', mock);

    await generateAdsenseReport(SESSION, '123', '2024-01-01', '2024-01-31', 'site-99');
    expect(capturedUrl).toContain('filter=siteId%3Dsite-99');
    vi.unstubAllGlobals();
  });

  it('returns empty metrics when no totals', async () => {
    stubUrlFetch({
      '/accounts/123/reports:generate': { payload: { totals: [], rows: [] } },
    });

    const report = await generateAdsenseReport(SESSION, '123', '2024-01-01', '2024-01-31');
    expect(report.metrics.requests).toBe(0);
    expect(report.rows).toEqual([]);
  });
});

describe('listGa4Properties', () => {
  it('returns an empty array (GA4 has no list endpoint)', async () => {
    stubBoobyTrappedFetch();
    const properties = await listGa4Properties(SESSION);
    expect(properties).toEqual([]);
  });
});

describe('runGa4Report', () => {
  it('generates a GA4 report with mapped metrics', async () => {
    stubUrlFetch({
      '/properties/123:runReport': {
        payload: {
          metricHeaders: [
            { name: 'sessions' },
            { name: 'totalUsers' },
            { name: 'newUsers' },
            { name: 'screenPageViews' },
            { name: 'averageSessionDuration' },
            { name: 'bounceRate' },
            { name: 'conversions' },
            { name: 'totalRevenue' },
          ],
          rows: [
            {
              dimensionValues: [{ value: '2024-01-01' }, { value: 'example.com' }],
              metricValues: [
                { value: '100' },
                { value: '200' },
                { value: '150' },
                { value: '300' },
                { value: '120' },
                { value: '0.45' },
                { value: '10' },
                { value: '5000000' },
              ],
            },
          ],
          totals: [
            {
              metricValues: [
                { value: '1000' },
                { value: '2000' },
                { value: '1500' },
                { value: '3000' },
                { value: '1200' },
                { value: '0.45' },
                { value: '100' },
                { value: '50000000' },
              ],
            },
          ],
        },
      },
    });

    const report = await runGa4Report(SESSION, '123', '2024-01-01', '2024-01-31');
    expect(report.propertyId).toBe('123');
    expect(report.metrics.sessions).toBe(1000);
    expect(report.metrics.totalRevenueUsd).toBe(50); // 50000000 / 1_000_000
    expect(report.rows[0].metrics.conversions).toBe(10);
  });

  it('returns zero metrics when no data', async () => {
    stubUrlFetch({
      '/properties/123:runReport': { payload: { metricHeaders: [], rows: [], totals: [] } },
    });

    const report = await runGa4Report(SESSION, '123', '2024-01-01', '2024-01-31');
    expect(report.metrics.sessions).toBe(0);
    expect(report.rows).toEqual([]);
  });

  it('returns zero for metric names missing from response headers', async () => {
    stubUrlFetch({
      '/properties/123:runReport': {
        payload: {
          metricHeaders: [{ name: 'sessions' }],
          rows: [],
          totals: [{ metricValues: [{ value: '1000' }] }],
        },
      },
    });

    const report = await runGa4Report(SESSION, '123', '2024-01-01', '2024-01-31');
    expect(report.metrics.sessions).toBe(1000);
    expect(report.metrics.totalUsers).toBe(0);
    expect(report.metrics.totalRevenueUsd).toBe(0);
  });
});

describe('syncDomainAdsenseGa4', () => {
  it('syncs both AdSense and GA4 when both IDs are present', async () => {
    stubUrlFetch({
      '/accounts/acc-1/reports:generate': {
        payload: {
          totals: [
            { value: '100' },
            { value: '200' },
            { value: '50' },
            { value: '1000' },
            { value: '0.05' },
            { value: '0.50' },
            { value: '5.00' },
          ],
          rows: [],
        },
      },
      '/properties/prop-1:runReport': {
        payload: {
          metricHeaders: [
            { name: 'sessions' },
            { name: 'totalUsers' },
            { name: 'newUsers' },
            { name: 'screenPageViews' },
            { name: 'averageSessionDuration' },
            { name: 'bounceRate' },
            { name: 'conversions' },
            { name: 'totalRevenue' },
          ],
          rows: [],
          totals: [
            {
              metricValues: [
                { value: '1000' },
                { value: '2000' },
                { value: '1500' },
                { value: '3000' },
                { value: '1200' },
                { value: '0.45' },
                { value: '100' },
                { value: '50000000' },
              ],
            },
          ],
        },
      },
    });

    const result = await syncDomainAdsenseGa4(SESSION, 'example.com', {
      adsenseAccountId: 'acc-1',
      adsenseSiteId: 'site-1',
      ga4PropertyId: 'prop-1',
    });

    expect(result.domain).toBe('example.com');
    expect(result.adsense.synced).toBe(true);
    expect(result.ga4.synced).toBe(true);
    expect(result.adsense.metrics?.requests).toBe(100);
    expect(result.ga4.metrics?.sessions).toBe(1000);
  });

  it('handles AdSense sync failure gracefully', async () => {
    stubUrlFetch({
      '/accounts/acc-1/reports:generate': {
        ok: false,
        status: 403,
        payload: { error: { message: 'Quota exceeded' } },
      },
    });

    const result = await syncDomainAdsenseGa4(SESSION, 'example.com', {
      adsenseAccountId: 'acc-1',
      ga4PropertyId: '',
    } as any);

    expect(result.adsense.synced).toBe(false);
    expect(result.adsense.error).toContain('Quota exceeded');
    expect(result.ga4.synced).toBe(false);
  });

  it('syncs only GA4 when no AdSense account ID', async () => {
    stubUrlFetch({
      '/properties/prop-1:runReport': {
        payload: {
          metricHeaders: [
            { name: 'sessions' },
            { name: 'totalUsers' },
            { name: 'newUsers' },
            { name: 'screenPageViews' },
            { name: 'averageSessionDuration' },
            { name: 'bounceRate' },
            { name: 'conversions' },
            { name: 'totalRevenue' },
          ],
          rows: [],
          totals: [
            {
              metricValues: [
                { value: '500' },
                { value: '1000' },
                { value: '750' },
                { value: '1500' },
                { value: '600' },
                { value: '0.40' },
                { value: '50' },
                { value: '25000000' },
              ],
            },
          ],
        },
      },
    });

    const result = await syncDomainAdsenseGa4(SESSION, 'example.com', {
      ga4PropertyId: 'prop-1',
    } as any);

    expect(result.adsense.synced).toBe(false);
    expect(result.ga4.synced).toBe(true);
  });

  it('handles GA4 sync failure gracefully', async () => {
    stubUrlFetch({
      '/properties/prop-1:runReport': {
        ok: false,
        status: 500,
        payload: { error: { message: 'Quota exceeded' } },
      },
    });

    const result = await syncDomainAdsenseGa4(SESSION, 'example.com', {
      ga4PropertyId: 'prop-1',
    } as any);

    expect(result.ga4.synced).toBe(false);
    expect(result.ga4.error).toContain('Quota exceeded');
    expect(result.adsense.synced).toBe(false);
  });

  it('throws when session has no access token', async () => {
    await expect(syncDomainAdsenseGa4({ accessToken: '' } as any, 'example.com', {})).rejects.toThrow(
      'Google OAuth not connected',
    );
  });
});

function stubBoobyTrappedFetch() {
  const mock = vi.fn(async () => {
    throw new Error('UNEXPECTED NETWORK CALL');
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}
