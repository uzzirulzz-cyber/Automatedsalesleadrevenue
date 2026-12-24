import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRouteContext } from '../../server/routes/context.ts';
import { getCloudflareEcosystemData } from '../../server/providers/cloudflare/ecosystem.ts';
import { makeBase, makeEco } from './helpers.ts';

/* ------------------------------------------------------------------ */
/* createRouteContext (server/routes/context.ts)                       */
/* ------------------------------------------------------------------ */

describe('createRouteContext', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns an unconfigured, empty ecosystem when CLOUDFLARE_API_TOKEN is unset', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');

    const direct = await getCloudflareEcosystemData();
    expect(direct.configured).toBe(false);
    expect(direct.verifiedAt).toBeNull();
    expect(direct.error).toBeUndefined();
    expect(direct.zones).toEqual([]);
    expect(direct.d1Databases).toEqual([]);
    expect(direct.workers).toEqual([]);
    expect(direct.crm.leads).toEqual([]);
    expect(direct.crm.quotes).toEqual([]);
    expect(direct.crm.outreach).toEqual([]);
    expect(direct.wallets.payments).toEqual([]);
    expect(direct.wallets.orders).toEqual([]);
    expect(direct.audits).toEqual([]);
    expect(direct.whatsapp.configured).toBe(false);

    const ctx = createRouteContext({ SOME: 'binding' });
    const eco = await ctx.fetchEcosystemCached();
    expect(eco.configured).toBe(false);
    expect(eco.verifiedAt).toBeNull();
  });

  it('passes the sales environment through and exposes the pure merge', () => {
    const salesEnv = { TOKEN: 'abc' };
    const ctx = createRouteContext(salesEnv);
    expect(ctx.salesEnv).toBe(salesEnv);
    const base = makeBase();
    expect(ctx.mergeIntoState(base, makeEco({ configured: false }))).toBe(base);
  });

  describe('ecosystem cache', () => {
    const cfJson = { success: true, result: [] as unknown[] };

    function stubCfFetch() {
      const fetchMock = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => cfJson,
      }));
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    beforeEach(() => {
      vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-test-token');
      vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-test-account');
    });

    it('caches the fetch within the 20s TTL and refetches afterwards', async () => {
      vi.useFakeTimers();
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);

      const first = await ctx.fetchEcosystemCached();
      expect(first.configured).toBe(true);
      expect(first.verifiedAt).toBeTypeOf('string');
      expect(fetchMock).toHaveBeenCalledTimes(4); // zones, d1, kv, workers

      const second = await ctx.fetchEcosystemCached();
      expect(second).toBe(first); // identical cached object, no extra fetch
      expect(second.verifiedAt).toBe(first.verifiedAt);
      expect(fetchMock).toHaveBeenCalledTimes(4);

      vi.advanceTimersByTime(20_000); // TTL elapsed
      const third = await ctx.fetchEcosystemCached();
      expect(third).not.toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(8);
    });

    it('force=true bypasses the cache', async () => {
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);
      const first = await ctx.fetchEcosystemCached();
      expect(fetchMock).toHaveBeenCalledTimes(4);
      const forced = await ctx.fetchEcosystemCached(true);
      expect(forced).not.toBe(first);
      expect(fetchMock).toHaveBeenCalledTimes(8);
    });

    it('invalidateEcosystemCache makes the next fetch fresh, with a new verifiedAt', async () => {
      const fetchMock = stubCfFetch();
      const ctx = createRouteContext(null);

      const first = await ctx.fetchEcosystemCached();
      const cachedAgain = await ctx.fetchEcosystemCached();
      expect(cachedAgain).toBe(first);
      expect(cachedAgain.verifiedAt).toBe(first.verifiedAt);
      const callsAfterCache = fetchMock.mock.calls.length;

      ctx.invalidateEcosystemCache();
      vi.useFakeTimers();
      vi.advanceTimersByTime(1500); // ensure a different ISO timestamp
      const fresh = await ctx.fetchEcosystemCached();
      expect(fresh).not.toBe(first);
      expect(fresh.verifiedAt).not.toBe(first.verifiedAt);
      expect(fetchMock.mock.calls.length).toBe(callsAfterCache + 4);
    });
  });

  it('markets cache round-trips (null before set, same object after set)', () => {
    const ctx = createRouteContext(null);
    expect(ctx.getMarketsCache()).toBeNull();
    const cache = {
      quotes: { BTC: 65000, ETH: 3000, SOL: 150, XRP: 0.5, BNB: 600 },
      at: 123_456,
      source: 'unit',
    };
    ctx.setMarketsCache(cache);
    expect(ctx.getMarketsCache()).toBe(cache);
    ctx.setMarketsCache({ quotes: { BTC: 1, ETH: 1, SOL: 1, XRP: 1, BNB: 1 }, at: 999, source: 'next' });
    expect(ctx.getMarketsCache()!.at).toBe(999);
  });
});
