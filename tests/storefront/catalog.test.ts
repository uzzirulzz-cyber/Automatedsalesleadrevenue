// tests/storefront/catalog.test.ts — verified storefront catalog, extracted
// verbatim from tests/qatomStorefront.test.ts: loadVerifiedStorefrontCatalog,
// queryVerifiedStorefrontProducts. Shared setup/mocks live in
// tests/qatom/helpers.ts.
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_KV_ID,
  GH_BRANCH,
  GH_REPO,
  KV_URL,
  badRes,
  clearStorefrontEnv,
  okJson,
  rawCatalog,
  registerSharedAfterEach,
  stubFetch,
  stubGithubFetch,
} from '../qatom/helpers.ts';

registerSharedAfterEach();

// ---------------------------------------------------------------------------
// STOREFRONT: loadVerifiedStorefrontCatalog
// ---------------------------------------------------------------------------
describe('loadVerifiedStorefrontCatalog', () => {
  it('is hermetic and empty when unconfigured: no fetch is made at all', async () => {
    clearStorefrontEnv();
    const fetchMock = vi.fn(async () => {
      throw new Error('network access must not happen');
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(entry.digitalProducts).toEqual([]);
    expect(entry.businessServices).toEqual([]);
    expect(entry.liveTvChannels).toEqual([]);
    expect(entry.lastPublishedSyncAt).toBeNull();
    expect(entry.kvStats).toEqual({
      configured: false,
      verified: false,
      namespaceId: DEFAULT_KV_ID,
      lastPublishedSyncAt: null,
    });
    expect(entry.repoInfo).toEqual({
      configured: false,
      verified: false,
      repo: GH_REPO,
      branch: GH_BRANCH,
      defaultBranch: null,
      latestCommitSha: null,
      latestCommitMessage: null,
      pushedAt: null,
    });
    expect(entry.repoInfo.error).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('loads and normalizes the KV catalog from pb:catalog:v1 with the bearer token', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    const fetchMock = stubFetch((url: string) => (url === KV_URL ? okJson(rawCatalog) : badRes(404)));
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(KV_URL);
    expect(calledUrl).toContain('/accounts/unit-account/storage/kv/namespaces/');
    expect(calledUrl).toContain('pb%3Acatalog%3Av1');
    expect(init.headers.Authorization).toBe('Bearer unit-cf-token');

    // 6 raw rows -> 3 valid (unpublished / unverified / sku-less rows dropped).
    expect(entry.digitalProducts).toHaveLength(3);
    expect(entry.digitalProducts.map((p) => p.sku)).toEqual(['PB-DIG-101', 'PB-DIG-102', 'PB-DIG-103']);

    const defaultsRow = entry.digitalProducts.find((p) => p.sku === 'PB-DIG-102')!;
    expect(defaultsRow.publicCode).toBe('PB-DIG-102'); // sku fallback
    expect(defaultsRow.region).toBe('Worldwide');
    expect(defaultsRow.originalPriceUsd).toBe(99); // priceUsd fallback
    expect(defaultsRow.deliveryType).toBe('Instant Digital Key');
    expect(defaultsRow.stockStatus).toBe('In Stock');
    expect(defaultsRow.supplierVerified).toBe(true); // undefined -> true
    expect(defaultsRow.featured).toBe(false);
    expect(defaultsRow.source).toBe('Cloudflare KV · playbeat-digital-kv (bcc870e4…)');

    expect(entry.businessServices).toHaveLength(2);
    const svcDefaults = entry.businessServices.find((s) => s.name === 'AI Automation Package')!;
    expect(svcDefaults.id).toBe('svc-2');
    expect(svcDefaults.sku).toBe('PB-SVC-AI-AUTO');
    expect(svcDefaults.category).toBe('Business Services');
    expect(svcDefaults.recommendedPkr).toBe(0);
    expect(svcDefaults.packageLevel).toBe('Enterprise');
    expect(svcDefaults.deliveryTime).toBe('Custom');
    expect(svcDefaults.deliverables).toEqual([]);
    expect(svcDefaults.featured).toBe(false);

    expect(entry.liveTvChannels).toHaveLength(2);
    const tvDefaults = entry.liveTvChannels.find((c) => c.name === 'Sports HD')!;
    expect(tvDefaults.category).toBe('News');
    expect(tvDefaults.country).toBe('Global');
    expect(tvDefaults.language).toBe('English');
    expect(tvDefaults.quality).toBe('1080p HD');
    expect(tvDefaults.streamType).toBe('HLS Live');
    expect(tvDefaults.nowPlaying).toBe('Sports HD'); // name fallback
    expect(tvDefaults.isLive).toBe(true);

    expect(entry.kvStats).toEqual({
      configured: true,
      verified: true,
      namespaceId: DEFAULT_KV_ID,
      lastPublishedSyncAt: '2025-01-15T10:00:00.000Z',
    });
    expect(entry.lastPublishedSyncAt).toBe('2025-01-15T10:00:00.000Z');
    expect(entry.repoInfo.configured).toBe(false);
  });

  it('honours a custom KV namespace id in both the URL and the stats', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    vi.stubEnv('CLOUDFLARE_KV_NAMESPACE_ID', 'custom-ns-id');
    const customUrl = `https://api.cloudflare.com/client/v4/accounts/unit-account/storage/kv/namespaces/custom-ns-id/values/pb%3Acatalog%3Av1`;
    const fetchMock = stubFetch((url: string) => (url === customUrl ? okJson(rawCatalog) : badRes(404)));
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(fetchMock).toHaveBeenCalledWith(customUrl, expect.anything());
    expect(entry.kvStats.namespaceId).toBe('custom-ns-id');
    expect(entry.digitalProducts).toHaveLength(3);
  });

  it('falls back to GitHub when the KV value fails JSON parsing', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    const ghFetch = stubGithubFetch({ rawText: JSON.stringify(rawCatalog) });
    const fetchMock = stubFetch((url: string) => {
      if (url === KV_URL) {
        return { ok: true, status: 200, json: async () => ({}), text: async () => 'not-valid-json{{' };
      }
      // Route GitHub calls through the shared handler.
      if (url.includes('api.github.com')) {
        return (ghFetch as any).getMockImplementation()!(url);
      }
      return badRes(404);
    });
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(entry.kvStats.verified).toBe(false); // KV parse failed
    expect(entry.kvStats.configured).toBe(true);
    expect(entry.digitalProducts).toHaveLength(3);
    expect(entry.digitalProducts[0].source).toBe(`github.com/${GH_REPO} (${GH_BRANCH})`);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/${GH_REPO}/contents/deploy/catalog-seed.json?ref=${encodeURIComponent(GH_BRANCH)}`,
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer unit-gh-token' }),
      }),
    );
  });

  it('treats a JSON-null KV body as a miss and falls back to GitHub', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    const fetchMock = stubFetch((url: string) => {
      if (url === KV_URL) return { ok: true, status: 200, json: async () => null, text: async () => 'null' };
      if (url.startsWith(`https://api.github.com/repos/${GH_REPO}/contents/`)) return okJson(rawCatalog);
      if (url.includes('api.github.com')) return badRes(404);
      return badRes(404);
    });
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(entry.digitalProducts).toHaveLength(3);
    expect(entry.digitalProducts[0].source).toBe(`github.com/${GH_REPO} (${GH_BRANCH})`);
    expect(fetchMock).toHaveBeenCalledTimes(4); // kv + repo meta + commit + contents
  });

  it('returns an empty (not rejected) catalog when KV is down and GitHub contents 404', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    stubFetch((url: string) => {
      if (url === KV_URL) return badRes(500);
      if (url.startsWith(`https://api.github.com/repos/${GH_REPO}/contents/`)) return badRes(404);
      if (url.includes('api.github.com')) return okJson({ default_branch: 'main' });
      return badRes(404);
    });
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const entry = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(entry.kvStats.verified).toBe(false);
    expect(entry.digitalProducts).toEqual([]);
    expect(entry.businessServices).toEqual([]);
    expect(entry.liveTvChannels).toEqual([]);
  });

  it('caches within the 60s TTL, refreshes after expiry, and force bypasses the cache', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    const fetchMock = stubFetch((url: string) => (url === KV_URL ? okJson(rawCatalog) : badRes(404)));
    vi.useFakeTimers();
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const first = await storefront.loadVerifiedStorefrontCatalog(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const cached = await storefront.loadVerifiedStorefrontCatalog(false);
    expect(cached).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(59_999);
    const stillCached = await storefront.loadVerifiedStorefrontCatalog(false);
    expect(stillCached).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1); // exactly 60s elapsed -> refetch
    const refreshed = await storefront.loadVerifiedStorefrontCatalog(false);
    expect(refreshed).not.toBe(first);
    expect(refreshed.digitalProducts).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const forced = await storefront.loadVerifiedStorefrontCatalog(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(forced.digitalProducts).toHaveLength(3);
  });
});

// ---------------------------------------------------------------------------
// STOREFRONT: queryVerifiedStorefrontProducts
// ---------------------------------------------------------------------------
describe('queryVerifiedStorefrontProducts', () => {
  async function loadWithCatalog() {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    stubFetch((url: string) => (url === KV_URL ? okJson(rawCatalog) : badRes(404)));
    vi.resetModules();
    return import('../../server/storefront.ts');
  }

  it('returns the full catalog by default with limit 24 / offset 0', async () => {
    const storefront = await loadWithCatalog();
    const res = await storefront.queryVerifiedStorefrontProducts({});
    expect(res.total).toBe(3);
    expect(res.limit).toBe(24);
    expect(res.offset).toBe(0);
    expect(res.items.map((p) => p.sku)).toEqual(['PB-DIG-101', 'PB-DIG-102', 'PB-DIG-103']);
    expect(res.verifiedAt).toBeTypeOf('string');
  });

  it('filters by free-text query across name, sku, platform and description', async () => {
    const storefront = await loadWithCatalog();
    const byName = await storefront.queryVerifiedStorefrontProducts({ q: 'cyberpunk' });
    expect(byName.total).toBe(1);
    expect(byName.items[0].name).toBe('Cyberpunk 2077');

    const bySku = await storefront.queryVerifiedStorefrontProducts({ q: 'PB-DIG-102' });
    expect(bySku.total).toBe(1);
    expect(bySku.items[0].sku).toBe('PB-DIG-102');

    const byPlatformOrDescription = await storefront.queryVerifiedStorefrontProducts({ q: 'epic' });
    expect(byPlatformOrDescription.total).toBe(1);
    expect(byPlatformOrDescription.items[0].sku).toBe('PB-DIG-103');

    const none = await storefront.queryVerifiedStorefrontProducts({ q: 'zzz-no-match' });
    expect(none.total).toBe(0);
    expect(none.items).toEqual([]);
  });

  it('filters by category (case-insensitive; "all" is a passthrough)', async () => {
    const storefront = await loadWithCatalog();
    const gameKeys = await storefront.queryVerifiedStorefrontProducts({ category: 'Game Keys' });
    expect(gameKeys.total).toBe(2);
    expect(gameKeys.items.map((p) => p.sku)).toEqual(['PB-DIG-101', 'PB-DIG-103']);

    const all = await storefront.queryVerifiedStorefrontProducts({ category: 'all' });
    expect(all.total).toBe(3);

    const software = await storefront.queryVerifiedStorefrontProducts({ category: 'software' });
    expect(software.total).toBe(1);
    expect(software.items[0].sku).toBe('PB-DIG-102');

    const empty = await storefront.queryVerifiedStorefrontProducts({ category: 'Consoles' });
    expect(empty.total).toBe(0);
  });

  it('filters by maxPriceUsd and ignores non-positive / non-finite values', async () => {
    const storefront = await loadWithCatalog();
    const cheap = await storefront.queryVerifiedStorefrontProducts({ maxPriceUsd: 30 });
    expect(cheap.items.map((p) => p.sku)).toEqual(['PB-DIG-101', 'PB-DIG-103']);

    const zero = await storefront.queryVerifiedStorefrontProducts({ maxPriceUsd: 0 });
    expect(zero.total).toBe(3); // 0 is ignored

    const negative = await storefront.queryVerifiedStorefrontProducts({ maxPriceUsd: -5 });
    expect(negative.total).toBe(3);

    const notFinite = await storefront.queryVerifiedStorefrontProducts({ maxPriceUsd: Number.NaN });
    expect(notFinite.total).toBe(3);

    const nonNumber = await storefront.queryVerifiedStorefrontProducts({
      maxPriceUsd: '99' as unknown as number,
    });
    expect(nonNumber.total).toBe(3); // typeof guard

    const combined = await storefront.queryVerifiedStorefrontProducts({
      category: 'Game Keys',
      maxPriceUsd: 10,
    });
    expect(combined.items.map((p) => p.sku)).toEqual(['PB-DIG-103']);
  });

  it('paginates with limit/offset and clamps extreme values', async () => {
    const storefront = await loadWithCatalog();
    const page = await storefront.queryVerifiedStorefrontProducts({ limit: 1, offset: 1 });
    expect(page.total).toBe(3);
    expect(page.limit).toBe(1);
    expect(page.offset).toBe(1);
    expect(page.items).toHaveLength(1);
    expect(page.items[0].sku).toBe('PB-DIG-102');

    const pastEnd = await storefront.queryVerifiedStorefrontProducts({ offset: 10 });
    expect(pastEnd.total).toBe(3);
    expect(pastEnd.items).toEqual([]);
    expect(pastEnd.offset).toBe(10);

    const zeroLimit = await storefront.queryVerifiedStorefrontProducts({ limit: 0 });
    expect(zeroLimit.limit).toBe(24); // 0 -> default

    const hugeLimit = await storefront.queryVerifiedStorefrontProducts({ limit: 1000 });
    expect(hugeLimit.limit).toBe(100);

    const negativeOffset = await storefront.queryVerifiedStorefrontProducts({ offset: -10 });
    expect(negativeOffset.offset).toBe(0);

    const junkLimit = await storefront.queryVerifiedStorefrontProducts({ limit: Number.NaN });
    expect(junkLimit.limit).toBe(24);

    const junkOffset = await storefront.queryVerifiedStorefrontProducts({ offset: Number.NaN });
    expect(junkOffset.offset).toBe(0);
  });
});
