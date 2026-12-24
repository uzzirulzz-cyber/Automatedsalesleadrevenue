// tests/qatom/overview.test.ts — Qatom overview, extracted verbatim from
// tests/qatomStorefront.test.ts: getQatomOverview. Shared setup/mocks live in
// tests/qatom/helpers.ts.
import { describe, expect, it, vi } from 'vitest';
import { badRes, clearQatomEnv, okJson, registerSharedAfterEach, sha256Hex, stubFetch } from './helpers.ts';

registerSharedAfterEach();

// ---------------------------------------------------------------------------
// QATOM: getQatomOverview
// ---------------------------------------------------------------------------
describe('getQatomOverview', () => {
  it('returns the full verified shape with marketplace items and account summary', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    vi.stubEnv('APP_URL', 'https://unit-app.example');
    stubFetch((url: string, init?: any) => {
      if (url === 'https://pay.m.todaq.net/v4/account/oauth/token') {
        expect(init.headers.Authorization).toBe(
          `Basic ${Buffer.from('unit-cid:unit-csec', 'utf8').toString('base64')}`,
        );
        return okJson({ access_token: 'tok-123' });
      }
      if (url === 'https://pay.m.todaq.net/v4/account') {
        expect(init.headers.Authorization).toBe('Bearer tok-123');
        return okJson({ id: 'acc-1', name: 'PlayBeat Digital', business_name: 'PBD', plan: 'pro' });
      }
      if (url === 'https://pay.m.todaq.net/v4/twins') {
        return okJson({ twins: [{}, {}] });
      }
      if (url === 'https://pay.m.todaq.net/v4/catalog/revenue') {
        return okJson({ total_revenue: 42.5 });
      }
      if (url === 'https://pay.m.todaq.net/v4/catalog/items?limit=36') {
        return okJson({
          items: [
            {
              id: 1,
              name: 'Qatom Widget',
              description: 'A widget',
              price: '9.99',
              provider: 'Acme',
              service_method: 'POST',
              commodity_id: 7,
              active: 0,
              featured: 1,
            },
            { id: 2 },
            { name: 'No Id Item' },
            null,
          ],
        });
      }
      if (url.endsWith('/.well-known/openid-configuration')) {
        return okJson({ issuer: 'https://sso.unit.example' });
      }
      if (url.endsWith('/.well-known/oauth-protected-resource')) {
        return okJson({});
      }
      return badRes(404);
    });
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview('https://playbeat.digital/');
    expect(overview.verifiedAt).toBeTypeOf('string');
    expect(new Date(overview.verifiedAt).toString()).not.toBe('Invalid Date');
    expect(overview.apiBase).toBe('https://pay.m.todaq.net');
    expect(overview.mcpUrl).toBe('https://mcp.m.todaq.net');
    expect(overview.portalUrl).toBe('https://www.qatom.ai/');
    expect(overview.llmsTxtUrl).toBe('https://playbeat.digital/llms.txt');
    expect(overview.keyConfigured).toBe(true);
    expect(overview.keyHashPrefix).toBe(`sha256:${sha256Hex('unit-key').slice(0, 12)}…`);
    expect(overview.oauthClientConfigured).toBe(true);
    expect(overview.oidcReachable).toBe(true);
    expect(overview.oidcIssuer).toBe('https://sso.unit.example');
    expect(overview.mcpReachable).toBe(true);
    expect(overview.accountInfo).toEqual({
      id: 'acc-1',
      name: 'PlayBeat Digital',
      businessName: 'PBD',
      plan: 'pro',
      revenueUsdTdn: 42.5,
      twinsCount: 2,
    });
    expect(overview.marketplaceItems).toEqual([
      {
        id: 1,
        name: 'Qatom Widget',
        description: 'A widget',
        price: 9.99,
        provider: 'Acme',
        serviceMethod: 'POST',
        commodityId: 7,
        active: false,
        featured: true,
        source: 'pay.m.todaq.net/v4/catalog/items',
      },
      {
        id: 2,
        name: 'Item #2',
        description: '',
        price: 0,
        provider: 'Qatom Seller',
        serviceMethod: 'GET',
        commodityId: null,
        active: true,
        featured: false,
        source: 'pay.m.todaq.net/v4/catalog/items',
      },
    ]);
    expect(overview.sellerBlueprint.map((spec) => spec.id)).toEqual([
      'pb-qatom-catalog-search',
      'pb-qatom-service-quote',
      'pb-qatom-order-verify',
      'pb-qatom-feedback',
    ]);
  });

  it('degrades gracefully: unreachable endpoints, non-array items, no key configured', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid'); // secret missing -> oauth not configured
    const fetchMock = stubFetch((url: string) => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return {
          ok: true,
          status: 200,
          json: async () => Promise.reject(new Error('bad json')),
          text: async () => '',
        };
      }
      if (url.endsWith('/.well-known/oauth-protected-resource')) {
        return badRes(503);
      }
      if (url.includes('/v4/catalog/items')) {
        return okJson({ items: {} }); // items is not an array
      }
      return badRes(404);
    });
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview();
    expect(overview.keyConfigured).toBe(false);
    expect(overview.keyHashPrefix).toBeNull();
    expect(overview.oauthClientConfigured).toBe(false);
    expect(overview.oidcReachable).toBe(true); // fetch ok, json failed
    expect(overview.oidcIssuer).toBe('https://pay.m.todaq.net'); // issuer fallback to apiBase
    expect(overview.mcpReachable).toBe(false);
    expect(overview.marketplaceItems).toEqual([]);
    expect(overview.accountInfo).toBeNull(); // no client secret -> skipped
    expect(overview.llmsTxtUrl).toBe('http://localhost:3000/llms.txt'); // APP_URL default
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('oauth/token'), expect.anything());
  });

  it('honours QATOM_API_BASE / QATOM_MCP_URL overrides (trailing slashes trimmed)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_BASE', 'https://qatom-unit.example///');
    vi.stubEnv('QATOM_MCP_URL', 'https://mcp-unit.example/');
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    const fetchMock = stubFetch((url: string) => {
      if (url === 'https://qatom-unit.example/v4/account/oauth/token') {
        return okJson({}); // ok but no access_token -> account summary null
      }
      if (url === 'https://qatom-unit.example/v4/account') {
        return badRes(500); // even if a token existed, account would fail
      }
      if (url === 'https://qatom-unit.example/v4/twins') {
        return okJson([1, 2, 3]); // plain-array twins
      }
      if (url === 'https://qatom-unit.example/v4/catalog/revenue') {
        return okJson({ revenue: '7' }); // 'revenue' key instead of total_revenue
      }
      if (url === 'https://qatom-unit.example/v4/catalog/items?limit=36') {
        return okJson({ items: [{ id: 9 }] });
      }
      if (url.endsWith('/.well-known/openid-configuration')) {
        return badRes(500);
      }
      if (url === 'https://mcp-unit.example/.well-known/oauth-protected-resource') {
        return badRes(500);
      }
      return badRes(404);
    });
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview('https://playbeat.digital');
    expect(overview.apiBase).toBe('https://qatom-unit.example');
    expect(overview.mcpUrl).toBe('https://mcp-unit.example');
    expect(overview.oidcReachable).toBe(false);
    expect(overview.mcpReachable).toBe(false);
    expect(overview.accountInfo).toBeNull(); // token response had no access_token
    expect(fetchMock).toHaveBeenCalledWith(
      'https://qatom-unit.example/v4/account/oauth/token',
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'https://mcp-unit.example/.well-known/oauth-protected-resource',
      expect.anything(),
    );
  });

  it('covers account variants: token fetch failure, account 500, plain twins, revenue fallback', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    stubFetch((url: string) => {
      if (url.includes('/v4/account/oauth/token')) {
        return okJson({ access_token: 'tok-456' });
      }
      if (url.includes('/v4/account')) {
        return badRes(500);
      }
      if (url.includes('/v4/twins')) {
        return okJson([1, 2, 3]); // plain array, not { twins: [...] }
      }
      if (url.includes('/v4/catalog/revenue')) {
        return okJson({ revenue: '7' });
      }
      if (url.includes('/v4/catalog/items')) {
        return badRes(500); // res not ok -> []
      }
      return badRes(500);
    });
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview();
    expect(overview.accountInfo).toEqual({
      id: '',
      name: 'Qatom Account',
      businessName: null,
      plan: null,
      revenueUsdTdn: 7,
      twinsCount: 3,
    });
    expect(overview.marketplaceItems).toEqual([]);
  });

  it('treats total network failure as fully degraded (all fetches rejected)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    const fetchMock = vi.fn(async () => {
      throw new Error('network down');
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview('https://playbeat.digital');
    expect(overview.oidcReachable).toBe(false);
    expect(overview.mcpReachable).toBe(false);
    expect(overview.oidcIssuer).toBeNull();
    expect(overview.marketplaceItems).toEqual([]);
    expect(overview.accountInfo).toBeNull();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('drops a non-finite revenue value to null', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    stubFetch((url: string) => {
      if (url.includes('/v4/account/oauth/token')) {
        return okJson({ access_token: 'tok-789' });
      }
      if (url.includes('/v4/account')) {
        return okJson({ id: 'acc-9' });
      }
      if (url.includes('/v4/twins')) {
        return badRes(500);
      }
      if (url.includes('/v4/catalog/revenue')) {
        return okJson({ total_revenue: 'not-a-number' });
      }
      return badRes(500);
    });
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');

    const overview = await qatom.getQatomOverview();
    expect(overview.accountInfo).toEqual({
      id: 'acc-9',
      name: 'Qatom Account',
      businessName: null,
      plan: null,
      revenueUsdTdn: null,
      twinsCount: 0,
    });
  });

  it('reports null accountInfo when the oauth token fetch itself fails', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_CLIENT_ID', 'unit-cid');
    vi.stubEnv('QATOM_CLIENT_SECRET', 'unit-csec');
    stubFetch(() => badRes(401));
    vi.resetModules();
    const qatom = await import('../../server/qatom.ts');
    const overview = await qatom.getQatomOverview();
    expect(overview.accountInfo).toBeNull();
  });
});
