// tests/storefront/overview.test.ts — verified storefront overview, extracted
// verbatim from tests/qatomStorefront.test.ts: getVerifiedStorefrontOverview.
// Shared setup/mocks live in tests/qatom/helpers.ts.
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
// STOREFRONT: getVerifiedStorefrontOverview
// ---------------------------------------------------------------------------
describe('getVerifiedStorefrontOverview', () => {
  it('syncs from GitHub (repo meta + commit + contents) and reports the metadata', async () => {
    clearStorefrontEnv();
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    const fetchMock = stubGithubFetch({});
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.github).toEqual({
      configured: true,
      verified: true,
      repo: GH_REPO,
      branch: GH_BRANCH,
      defaultBranch: 'main',
      latestCommitSha: 'abcdef1', // first 7 chars of the sha
      latestCommitMessage: 'Add catalog seed', // first line only
      pushedAt: '2025-06-01T00:00:00Z',
    });
    expect(overview.cloudflareKv).toEqual({
      configured: false,
      verified: false,
      namespaceId: DEFAULT_KV_ID,
      lastPublishedSyncAt: '2025-01-15T10:00:00.000Z',
    });
    expect(overview.counts).toEqual({
      digitalProducts: 3,
      businessServices: 2,
      liveTvChannels: 2,
      categories: ['Game Keys', 'Software'],
    });
    expect(overview.featuredDigitalProducts).toHaveLength(3);
    expect(overview.businessServices.map((s) => s.sku)).toEqual(['PB-SVC-BW-CORP', 'PB-SVC-AI-AUTO']);
    expect(overview.liveTvChannels.map((c) => c.id)).toEqual(['tv-1', 'tv-2']);
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/${GH_REPO}/commits/${encodeURIComponent(GH_BRANCH)}`,
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `https://api.github.com/repos/${GH_REPO}/contents/deploy/catalog-seed.json?ref=${encodeURIComponent(GH_BRANCH)}`,
      expect.anything(),
    );

    // force=false reuses the 60s cache: no additional fetches.
    const again = await storefront.getVerifiedStorefrontOverview(false);
    expect(again.counts).toEqual(overview.counts);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('reports a verification error when the GitHub repo 404s (custom repo/branch env)', async () => {
    clearStorefrontEnv();
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    vi.stubEnv('PLAYBEAT_STORE_REPO', 'unit-owner/unit-repo');
    vi.stubEnv('PLAYBEAT_STORE_BRANCH', 'dev');
    const fetchMock = stubFetch((url: string) => {
      if (url.startsWith('https://api.github.com/repos/unit-owner/unit-repo')) return badRes(404);
      return badRes(404);
    });
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.github.configured).toBe(true);
    expect(overview.github.verified).toBe(false);
    expect(overview.github.repo).toBe('unit-owner/unit-repo');
    expect(overview.github.branch).toBe('dev');
    expect(overview.github.error).toBe('GitHub repository verification failed (404).');
    expect(overview.github.latestCommitSha).toBeNull();
    expect(overview.counts).toEqual({
      digitalProducts: 0,
      businessServices: 0,
      liveTvChannels: 0,
      categories: [],
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/unit-owner/unit-repo/contents/deploy/catalog-seed.json?ref=dev',
      expect.anything(),
    );
  });

  it('keeps a null commit sha when the commit lookup fails but the repo verifies', async () => {
    clearStorefrontEnv();
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    stubGithubFetch({ commitOk: false, catalog: null }); // repo ok, commit 404, contents 404
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.github.verified).toBe(true);
    expect(overview.github.defaultBranch).toBe('main');
    expect(overview.github.latestCommitSha).toBeNull();
    expect(overview.github.latestCommitMessage).toBeNull();
    expect(overview.counts.digitalProducts).toBe(0);
  });

  it('surfaces fetch exceptions as github.error without rejecting', async () => {
    clearStorefrontEnv();
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    const fetchMock = vi.fn(async () => {
      throw new Error('github network down');
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.github.verified).toBe(false);
    expect(overview.github.error).toBe('github network down');
    expect(overview.counts).toEqual({
      digitalProducts: 0,
      businessServices: 0,
      liveTvChannels: 0,
      categories: [],
    });
    expect(overview.verifiedAt).toBeTypeOf('string');
  });

  it('caps featuredDigitalProducts at 12 entries', async () => {
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    const bigCatalog = {
      ...rawCatalog,
      digitalProducts: Array.from({ length: 20 }, (_, i) => ({
        sku: `PB-DIG-2${String(i).padStart(2, '0')}`,
        name: `Product ${i}`,
        priceUsd: i + 1,
      })),
    };
    stubFetch((url: string) => (url === KV_URL ? okJson(bigCatalog) : badRes(404)));
    vi.resetModules();
    const storefront = await import('../../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.counts.digitalProducts).toBe(20);
    expect(overview.featuredDigitalProducts).toHaveLength(12);
    expect(overview.featuredDigitalProducts[0].sku).toBe('PB-DIG-200');
  });
});
