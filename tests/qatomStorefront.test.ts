// tests/qatomStorefront.test.ts — hermetic unit tests for:
//   server/qatom.ts      — Qatom agentic-commerce client (llms.txt, overview, bearer verification)
//   server/storefront.ts — verified storefront catalog (Cloudflare KV + GitHub sync)
//   server/storage.ts    — S3 object-storage guard/configured paths
//   server/mongo.ts       — Mongo state persistence guards + round-trips
//   server/neon.ts        — Neon state persistence guards + round-trips
//
// WRITE-TESTS-ONLY artifact: no source files are modified. Every network call is
// stubbed via vi.stubGlobal('fetch'). The lazy env reads in mongo.ts/neon.ts are
// controlled with vi.stubEnv, and the per-URL client caches are isolated by
// re-importing fresh module instances (vi.resetModules + dynamic import) per test.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { EcosystemState } from '../src/types.ts';

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Module mocks (hoisted; apply file-wide). No real MongoClient / neon() / S3Client
// is ever constructed — these are in-memory fakes.
// ---------------------------------------------------------------------------
const mongoTest = vi.hoisted(() => {
  const instances: any[] = [];
  class FakeMongoClient {
    uri: string;
    dbs: any[] = [];
    closed = false;
    constructor(uri: string) {
      this.uri = uri;
      instances.push(this);
    }
    async connect() {
      this.closed = false;
    }
    db(name?: string) {
      const client = this;
      const db = {
        name: name ?? null,
        collections: new Map<string, any>(),
        collection(colName: string) {
          let col = db.collections.get(colName);
          if (!col) {
            col = { createIndex: vi.fn(), findOne: vi.fn(), updateOne: vi.fn() };
            db.collections.set(colName, col);
          }
          return col;
        },
      };
      client.dbs.push(db);
      return db;
    }
    async close() {
      this.closed = true;
    }
  }
  return { instances, FakeMongoClient };
});
vi.mock('mongodb', () => ({ MongoClient: mongoTest.FakeMongoClient }));

const neonTest = vi.hoisted(() => {
  const calls: string[] = [];
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const impl: { handler: ((text: string, values: unknown[]) => unknown) | null } = {
    handler: null,
  };
  function neon(url: string) {
    calls.push(url);
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      queries.push({ text, values });
      return impl.handler ? impl.handler(text, values) : [];
    };
    return sql;
  }
  return { calls, queries, impl, neon };
});
vi.mock('@neondatabase/serverless', () => ({ neon: neonTest.neon }));

const s3Test = vi.hoisted(() => {
  const instances: any[] = [];
  class FakeS3Client {
    config: any;
    send = vi.fn(async () => ({}));
    constructor(config: any) {
      this.config = config;
      instances.push(this);
    }
  }
  class FakeCommand {
    input: any;
    constructor(input: any) {
      this.input = input;
    }
  }
  const getSignedUrl = vi.fn(
    async (_client: unknown, _command: { input: any }, _opts?: { expiresIn?: number }) =>
      'https://presigned.unit.example/put',
  );
  return { instances, FakeS3Client, FakeCommand, getSignedUrl };
});
vi.mock('@aws-sdk/client-s3', () => ({
  S3Client: s3Test.FakeS3Client,
  GetObjectCommand: s3Test.FakeCommand,
  PutObjectCommand: s3Test.FakeCommand,
  DeleteObjectCommand: s3Test.FakeCommand,
  ListObjectsV2Command: s3Test.FakeCommand,
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: s3Test.getSignedUrl }));

// ---------------------------------------------------------------------------
// Shared fixtures / helpers
// ---------------------------------------------------------------------------
const GH_REPO = 'uzzirulzz-cyber/storefulhistorylnew';
const GH_BRANCH = 'feat/playbeat-full-supplier-catalogue';
const DEFAULT_KV_ID = 'bcc870e4a4b24a08b7b110a1c86a7b3e';
const KV_URL = `https://api.cloudflare.com/client/v4/accounts/unit-account/storage/kv/namespaces/${DEFAULT_KV_ID}/values/pb%3Acatalog%3Av1`;

// Raw catalog served by the stubbed KV / GitHub endpoints. Contains valid rows
// plus deliberately invalid rows to exercise the normalization filters.
const rawCatalog = {
  lastPublishedSyncAt: '2025-01-15T10:00:00.000Z',
  digitalProducts: [
    {
      sku: 'PB-DIG-101',
      publicCode: 'DIG101',
      name: 'Cyberpunk 2077',
      category: 'Game Keys',
      platform: 'Steam',
      region: 'Global',
      priceUsd: 29.99,
      pricePkr: 8500,
      stockCount: 12,
      featured: true,
      description: 'Open-world RPG',
      supplierVerified: true,
    },
    {
      sku: 'PB-DIG-102',
      name: 'Photoshop Lifetime License',
      category: 'Software',
      platform: 'Website',
      priceUsd: 99,
      stockCount: 4,
    },
    {
      sku: 'PB-DIG-103',
      name: 'Budget Racer',
      category: 'Game Keys',
      platform: 'Epic',
      priceUsd: 4.5,
      stockCount: 3,
      description: 'budget epic game',
    },
    { sku: 'PB-DIG-104', name: 'Unpublished Product', published: false },
    { name: 'Missing SKU Product' },
    { sku: 'PB-DIG-105', name: 'Unverified Supplier Item', supplierVerified: false },
  ],
  businessServices: [
    {
      id: 'svc-1',
      sku: 'PB-SVC-BW-CORP',
      name: 'Corporate Brand Website',
      shortDescription: 'Full site',
      recommendedPkr: 250000,
      optionalUsd: 900,
      deliverables: ['Design', 'Build'],
      featured: true,
    },
    { id: 'svc-2', sku: 'PB-SVC-AI-AUTO', name: 'AI Automation Package' },
    { name: 'No SKU Service' }, // no sku and no id -> dropped
    { id: 'svc-3', sku: 'PB-SVC-OLD', name: 'Retired Service', published: false },
  ],
  liveTvChannels: [
    {
      id: 'tv-1',
      name: 'PlayBeat News 24',
      category: 'News',
      country: 'PK',
      streamUrl: 'https://cdn.unit.example/hls/news.m3u8',
      nowPlaying: 'Headlines',
      tagline: 'Round the clock',
    },
    { id: 'tv-2', name: 'Sports HD' },
    { id: 'tv-3', name: 'Hidden Channel', published: false },
    { name: 'No Id Channel' },
  ],
};

const okJson = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const badRes = (status = 500) => ({ ok: false, status, json: async () => ({}), text: async () => '' });

function stubFetch(handler: (url: string, init?: any) => any) {
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// GitHub fetch stub for storefront sync paths.
function stubGithubFetch(options: {
  repoOk?: boolean;
  commitOk?: boolean;
  catalog?: unknown;
  rawText?: string | null;
}) {
  return stubFetch((url: string) => {
    if (url === `https://api.github.com/repos/${GH_REPO}`) {
      return options.repoOk === false
        ? badRes(404)
        : okJson({ default_branch: 'main', pushed_at: '2025-06-01T00:00:00Z' });
    }
    if (url === `https://api.github.com/repos/${GH_REPO}/commits/${encodeURIComponent(GH_BRANCH)}`) {
      return options.commitOk === false
        ? badRes(404)
        : okJson({ sha: 'abcdef1234567890', commit: { message: 'Add catalog seed\n\nLong body line' } });
    }
    if (url.startsWith(`https://api.github.com/repos/${GH_REPO}/contents/deploy/catalog-seed.json`)) {
      if (options.rawText !== null && options.rawText !== undefined) {
        return {
          ok: true,
          status: 200,
          json: async () => JSON.parse(options.rawText as string),
          text: async () => options.rawText as string,
        };
      }
      return options.catalog === null ? badRes(404) : okJson(options.catalog ?? rawCatalog);
    }
    return badRes(404);
  });
}

function clearQatomEnv() {
  for (const key of [
    'QATOM_FULFILMENT_TOKEN',
    'QATOM_API_KEY',
    'QATOM_KEY_HASH',
    'QATOM_API_BASE',
    'QATOM_MCP_URL',
    'QATOM_CLIENT_ID',
    'QATOM_CLIENT_SECRET',
    'APP_URL',
  ]) {
    vi.stubEnv(key, '');
  }
}

function clearStorefrontEnv() {
  for (const key of [
    'CLOUDFLARE_API_TOKEN',
    'CLOUDFLARE_ACCOUNT_ID',
    'GITHUB_TOKEN',
    'PLAYBEAT_STORE_REPO',
    'PLAYBEAT_STORE_BRANCH',
  ]) {
    vi.stubEnv(key, '');
  }
}

afterEach(() => {
  vi.doUnmock('../server/storefront.ts');
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
  neonTest.calls.length = 0;
  neonTest.queries.length = 0;
  neonTest.impl.handler = null;
  mongoTest.instances.length = 0;
  s3Test.instances.length = 0;
  s3Test.getSignedUrl.mockClear();
});

// ---------------------------------------------------------------------------
// QATOM: verifyQatomFulfilmentBearer
// ---------------------------------------------------------------------------
describe('verifyQatomFulfilmentBearer', () => {
  const load = async () => {
    vi.resetModules();
    return import('../server/qatom.ts');
  };

  it('rejects when no key secret is configured at all', async () => {
    clearQatomEnv();
    const qatom = await load();
    const result = qatom.verifyQatomFulfilmentBearer('Bearer anything');
    expect(result.ok).toBe(false);
    expect(result.reason).toContain('QATOM_API_KEY / QATOM_FULFILMENT_TOKEN is not configured');
  });

  it('rejects a missing, empty, or non-Bearer Authorization header', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer(undefined)).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
    expect(qatom.verifyQatomFulfilmentBearer('')).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
    expect(qatom.verifyQatomFulfilmentBearer('   ').ok).toBe(false);
    expect(qatom.verifyQatomFulfilmentBearer('Token abc').ok).toBe(false);
    expect(qatom.verifyQatomFulfilmentBearer('bearerx y').ok).toBe(false);
    // "Bearer " + trailing whitespace is trimmed before the scheme check, so it
    // reports as a missing header rather than an empty token.
    expect(qatom.verifyQatomFulfilmentBearer('Bearer    ')).toEqual({
      ok: false,
      reason: 'Missing Authorization: Bearer token header.',
    });
  });

  it('accepts the exact QATOM_API_KEY with a case-insensitive scheme', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer unit-key')).toEqual({ ok: true });
    expect(qatom.verifyQatomFulfilmentBearer('bearer unit-key')).toEqual({ ok: true });
    expect(qatom.verifyQatomFulfilmentBearer('  Bearer   unit-key  ')).toEqual({ ok: true });
  });

  it('rejects a wrong or differently-cased token (sha256 digest, case-sensitive)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_API_KEY', 'unit-key');
    const qatom = await load();
    const wrong = qatom.verifyQatomFulfilmentBearer('Bearer wrong-key');
    expect(wrong).toEqual({ ok: false, reason: 'Bearer token does not match Qatom fulfilment key digest.' });
    expect(qatom.verifyQatomFulfilmentBearer('Bearer Unit-Key').ok).toBe(false); // case-sensitive
    // Presenting the digest itself must not authenticate.
    expect(qatom.verifyQatomFulfilmentBearer(`Bearer ${sha256Hex('unit-key')}`).ok).toBe(false);
  });

  it('trims QATOM_FULFILMENT_TOKEN and prefers it over QATOM_API_KEY', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_FULFILMENT_TOKEN', '  fulfil-secret  ');
    vi.stubEnv('QATOM_API_KEY', 'api-secret');
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer fulfil-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(false);
  });

  it('accepts a pre-hashed QATOM_KEY_HASH (upper-case env is lower-cased)', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret').toUpperCase());
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer hash-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer other').ok).toBe(false);
  });

  it('still accepts the raw API key when QATOM_KEY_HASH points elsewhere', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret'));
    vi.stubEnv('QATOM_API_KEY', 'api-secret');
    const qatom = await load();
    // First comparison (digest vs keyHash) fails, the apiKey fallback comparison succeeds.
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(true);
    expect(qatom.verifyQatomFulfilmentBearer('Bearer hash-secret').ok).toBe(true);
  });

  it('keyHash alone does not authenticate an unrelated raw key', async () => {
    clearQatomEnv();
    vi.stubEnv('QATOM_KEY_HASH', sha256Hex('hash-secret'));
    const qatom = await load();
    expect(qatom.verifyQatomFulfilmentBearer('Bearer api-secret').ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// QATOM: buildQatomSellerBlueprint
// ---------------------------------------------------------------------------
describe('buildQatomSellerBlueprint', () => {
  it('returns the four seller endpoints with the trailing-slash-stripped base', async () => {
    clearQatomEnv();
    vi.resetModules();
    const qatom = await import('../server/qatom.ts');
    const blueprint = qatom.buildQatomSellerBlueprint('https://playbeat.digital///');
    expect(blueprint).toHaveLength(4);
    expect(blueprint.map((spec) => spec.id)).toEqual([
      'pb-qatom-catalog-search',
      'pb-qatom-service-quote',
      'pb-qatom-order-verify',
      'pb-qatom-feedback',
    ]);
    expect(blueprint.map((spec) => spec.toolName)).toEqual([
      'playbeat_verified_digital_catalog_search',
      'playbeat_enterprise_digital_service_quote',
      'playbeat_verified_sku_stock_and_price_check',
      'playbeat_customer_feedback',
    ]);
    expect(blueprint.map((spec) => spec.fullEndpointUrl)).toEqual([
      'https://playbeat.digital/api/qatom/catalog-search',
      'https://playbeat.digital/api/qatom/fulfil/service-quote',
      'https://playbeat.digital/api/qatom/fulfil/sku-verify',
      'https://playbeat.digital/api/qatom/feedback',
    ]);
    expect(blueprint.map((spec) => spec.paid)).toEqual([false, true, true, false]);
    expect(blueprint.map((spec) => spec.priceUsdTdn)).toEqual(['0', '0.500', '0.100', '0']);
    expect(blueprint.map((spec) => spec.requiresFulfilmentHeader)).toEqual([false, true, true, false]);
    expect(blueprint.every((spec) => spec.method === 'POST')).toBe(true);
    expect(blueprint[1].inputSchema).toHaveProperty('required', ['sku']);
    expect(blueprint[3].inputSchema).toHaveProperty('required', ['message']);
  });
});

// ---------------------------------------------------------------------------
// QATOM: generateQatomLlmsTxt
// ---------------------------------------------------------------------------
describe('generateQatomLlmsTxt', () => {
  it('embeds the app URL, catalog counts, and all four tool sections', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'unit-cf-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'unit-account');
    const fetchMock = stubFetch((url: string) => (url === KV_URL ? okJson(rawCatalog) : badRes(404)));
    vi.resetModules();
    const qatom = await import('../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt('https://playbeat.digital///');
    expect(txt).toContain('# PLAYBEAT DIGITAL PRIVATE LIMITED — Qatom Agentic Storefront');
    expect(txt).toContain('MCP Master: https://mcp.m.todaq.net');
    expect(txt).toContain(
      'Verified Catalog Depth: 3 digital SKUs, 2 enterprise services, 2 live broadcast channels.',
    );
    expect(txt).toContain('https://playbeat.digital/api/qatom/catalog-search');
    expect(txt).toContain('https://playbeat.digital/llms.txt');
    expect(txt).toContain('### PlayBeat Verified Digital Catalog Search (Free)');
    expect(txt).toContain('### PlayBeat Enterprise Digital Service Quote (0.500 USD-TDN)');
    expect(txt).toContain('### PlayBeat Verified SKU Stock & Price Check (0.100 USD-TDN)');
    expect(txt).toContain('### PlayBeat Customer Feedback (Free)');
    expect(txt).toContain('Authorization: Bearer <QATOM_FULFILMENT_TOKEN>');
    expect(txt).toContain('playbeat_verified_digital_catalog_search');
    expect(txt.match(/### /g)).toHaveLength(4);
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the KV read
  });

  it('falls back to the live-sync depth line when the catalog loader rejects', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.doMock('../server/storefront.ts', () => ({
      loadVerifiedStorefrontCatalog: vi.fn(async () => {
        throw new Error('catalog backend down');
      }),
    }));
    vi.resetModules();
    const qatom = await import('../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt('https://playbeat.digital');
    expect(txt).toContain('Verified Catalog Depth: Live sync via Cloudflare KV & GitHub store repository.');
    expect(txt).not.toContain('digital SKUs, ');
  });

  it('defaults the base URL to APP_URL and reports zero counts when unconfigured', async () => {
    clearQatomEnv();
    clearStorefrontEnv();
    vi.stubEnv('APP_URL', 'https://unit-app.example/');
    vi.resetModules();
    const qatom = await import('../server/qatom.ts');

    const txt = await qatom.generateQatomLlmsTxt();
    expect(txt).toContain('https://unit-app.example/api/qatom/feedback');
    expect(txt).toContain(
      'Verified Catalog Depth: 0 digital SKUs, 0 enterprise services, 0 live broadcast channels.',
    );
  });
});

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');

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
    const qatom = await import('../server/qatom.ts');
    const overview = await qatom.getQatomOverview();
    expect(overview.accountInfo).toBeNull();
  });
});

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    return import('../server/storefront.ts');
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

// ---------------------------------------------------------------------------
// STOREFRONT: getVerifiedStorefrontOverview
// ---------------------------------------------------------------------------
describe('getVerifiedStorefrontOverview', () => {
  it('syncs from GitHub (repo meta + commit + contents) and reports the metadata', async () => {
    clearStorefrontEnv();
    vi.stubEnv('GITHUB_TOKEN', 'unit-gh-token');
    const fetchMock = stubGithubFetch({});
    vi.resetModules();
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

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
    const storefront = await import('../server/storefront.ts');

    const overview = await storefront.getVerifiedStorefrontOverview(true);
    expect(overview.counts.digitalProducts).toBe(20);
    expect(overview.featuredDigitalProducts).toHaveLength(12);
    expect(overview.featuredDigitalProducts[0].sku).toBe('PB-DIG-200');
  });
});

// ---------------------------------------------------------------------------
// STORAGE (server/storage.ts)
// ---------------------------------------------------------------------------
describe('server/storage.ts', () => {
  it('is fully guarded when S3 credentials are not configured', async () => {
    for (const key of [
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_ENDPOINT_URL_S3',
      'AWS_REGION',
      'AWS_BUCKET_NAME',
    ]) {
      vi.stubEnv(key, '');
    }
    vi.resetModules();
    const storage = await import('../server/storage.ts');

    expect(storage.isObjectStorageConfigured()).toBe(false);
    expect(await storage.uploadObject('a/b.txt', 'hello')).toBeNull();
    expect(await storage.uploadObject('a/b.txt', Buffer.from('hello'))).toBeNull();
    expect(await storage.getObject('a/b.txt')).toBeNull();
    expect(await storage.deleteObject('a/b.txt')).toBe(false);
    expect(await storage.listObjects('a/')).toEqual([]);
    expect(await storage.getUploadUrl('a/b.txt', 'text/plain')).toBeNull();
    expect(s3Test.instances).toHaveLength(0);
  });

  it('uploads objects and reports key/url/size/contentType', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.stubEnv('AWS_BUCKET_NAME', 'unit-bucket');
    vi.stubEnv('AWS_REGION', 'unit-region-1');
    vi.resetModules();
    const storage = await import('../server/storage.ts');

    expect(storage.isObjectStorageConfigured()).toBe(true);
    const client = s3Test.instances.at(-1)!;
    expect(client.config).toMatchObject({
      region: 'unit-region-1',
      endpoint: 'https://s3.unit.example',
      forcePathStyle: true,
      credentials: { accessKeyId: 'unit-access', secretAccessKey: 'unit-secret' },
    });

    const fromString = await storage.uploadObject('media/x.bin', 'hello', 'image/png');
    expect(fromString).toEqual({
      key: 'media/x.bin',
      url: 'https://s3.unit.example/unit-bucket/media/x.bin',
      size: 5,
      contentType: 'image/png',
    });
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(client.send.mock.calls[0][0].input).toMatchObject({
      Bucket: 'unit-bucket',
      Key: 'media/x.bin',
      Body: 'hello',
      ContentType: 'image/png',
    });

    const fromBuffer = await storage.uploadObject('media/y.bin', Buffer.from('12345'));
    expect(fromBuffer!.size).toBe(5);
    expect(fromBuffer!.contentType).toBe('application/octet-stream');

    const fromUint8 = await storage.uploadObject('media/z.bin', new Uint8Array([1, 2, 3, 4]));
    expect(fromUint8!.size).toBe(4);
  });

  it('defaults the bucket to "uploads" and the region to us-east-1', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../server/storage.ts');

    const uploaded = await storage.uploadObject('k', 'v');
    expect(uploaded!.url).toBe('https://s3.unit.example/uploads/k');
    expect(s3Test.instances.at(-1)!.config.region).toBe('us-east-1');
  });

  it('gets objects by concatenating the streamed body chunks', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    client.send.mockResolvedValueOnce({
      Body: (async function* () {
        yield 'he';
        yield 'llo';
      })(),
      ContentType: 'text/plain',
    });
    const obj = await storage.getObject('notes.txt');
    expect(obj!.Body.toString()).toBe('hello');
    expect(obj!.ContentType).toBe('text/plain');

    client.send.mockResolvedValueOnce({}); // no Body
    const empty = await storage.getObject('missing.txt');
    expect(empty!.Body).toEqual(Buffer.alloc(0));
    expect(empty!.ContentType).toBeUndefined();
  });

  it('deletes objects and lists keys with normalized metadata', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    expect(await storage.deleteObject('old.bin')).toBe(true);
    expect(client.send.mock.calls[0][0].input).toMatchObject({ Bucket: 'uploads', Key: 'old.bin' });

    client.send.mockResolvedValueOnce({
      Contents: [
        { Key: 'a', Size: 1, LastModified: new Date('2025-01-01T00:00:00Z') },
        { Size: 2 }, // missing Key / LastModified defaults
      ],
    });
    const listed = await storage.listObjects('media/');
    expect(client.send.mock.calls[1][0].input).toMatchObject({ Bucket: 'uploads', Prefix: 'media/' });
    expect(listed).toEqual([
      { Key: 'a', Size: 1, LastModified: '2025-01-01T00:00:00.000Z' },
      { Key: '', Size: 2, LastModified: '' },
    ]);

    client.send.mockResolvedValueOnce({}); // no Contents
    expect(await storage.listObjects()).toEqual([]);
  });

  it('issues a presigned upload URL valid for 900s', async () => {
    vi.stubEnv('AWS_ACCESS_KEY_ID', 'unit-access');
    vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'unit-secret');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'https://s3.unit.example');
    vi.resetModules();
    const storage = await import('../server/storage.ts');
    const client = s3Test.instances.at(-1)!;

    const url = await storage.getUploadUrl('media/upload.bin', 'video/mp4');
    expect(url).toBe('https://presigned.unit.example/put');
    expect(s3Test.getSignedUrl).toHaveBeenCalledTimes(1);
    const [signedClient, command, opts] = s3Test.getSignedUrl.mock.calls[0];
    expect(signedClient).toBe(client);
    expect(command.input).toMatchObject({
      Bucket: 'uploads',
      Key: 'media/upload.bin',
      ContentType: 'video/mp4',
    });
    expect(opts).toEqual({ expiresIn: 900 });
  });
});

// ---------------------------------------------------------------------------
// MONGO (server/mongo.ts) — mocked MongoClient, no network
// ---------------------------------------------------------------------------
describe('server/mongo.ts', () => {
  it('guards: unconfigured / invalid URIs never construct a client', async () => {
    vi.stubEnv('MONGODB_URI', '');
    vi.stubEnv('MONGODB_DB', '');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');

    expect(mongo.isMongoConfigured()).toBe(false);
    expect(await mongo.getDb()).toBeNull();
    await mongo.initMongoDb(); // no-op
    expect(await mongo.loadMongoState()).toBeNull();
    await mongo.saveMongoState({} as EcosystemState); // no-op
    await mongo.closeMongo(); // no-op
    expect(mongoTest.instances).toHaveLength(0);

    vi.stubEnv('MONGODB_URI', 'mysql://definitely-not-mongo');
    expect(mongo.isMongoConfigured()).toBe(false); // env is read lazily per call
    expect(await mongo.getDb()).toBeNull();
    expect(await mongo.loadMongoState()).toBeNull();
    expect(mongoTest.instances).toHaveLength(0);
  });

  it('connects once, selects the configured db name, and re-keys the client by URI', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.stubEnv('MONGODB_DB', 'unit-db');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');

    expect(mongo.isMongoConfigured()).toBe(true);
    const db = await mongo.getDb();
    expect(db).not.toBeNull();
    expect(mongoTest.instances).toHaveLength(1);
    const client = mongoTest.instances[0];
    expect(client.uri).toBe('mongodb://unit-host:27017/unit');
    expect(client.dbs.at(-1).name).toBe('unit-db');

    const cached = await mongo.getDb();
    expect(cached).toBe(db);
    expect(mongoTest.instances).toHaveLength(1); // still the same client

    // Changing the URI invalidates the cached client.
    vi.stubEnv('MONGODB_URI', 'mongodb://other-host:27017/unit2');
    const db2 = await mongo.getDb();
    expect(db2).not.toBeNull();
    expect(mongoTest.instances).toHaveLength(2);
    expect(mongoTest.instances[1].uri).toBe('mongodb://other-host:27017/unit2');
  });

  it('defaults the db name to "playbeat"', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.stubEnv('MONGODB_DB', '');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');
    await mongo.getDb();
    expect(mongoTest.instances[0].dbs.at(-1).name).toBe('playbeat');
  });

  it('initMongoDb creates all indexes (state + 4 core + 5 sales-agent buckets)', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');
    await mongo.initMongoDb();

    const db = mongoTest.instances[0].dbs[0];
    const collections = [...db.collections.values()] as Array<{ createIndex: ReturnType<typeof vi.fn> }>;
    const totalCreateIndexCalls = collections.reduce(
      (sum, col) => sum + col.createIndex.mock.calls.length,
      0,
    );
    expect(totalCreateIndexCalls).toBe(19);
    expect(db.collections.size).toBe(9); // ecosystem_state, leads, transactions, audits + 5 sales-agent buckets
    const prospects = db.collections.get('prospects');
    expect(prospects.createIndex).toHaveBeenCalledWith({ id: 1 }, { unique: true });
    expect(prospects.createIndex).toHaveBeenCalledWith({ score: -1, stage: 1 });
  });

  it('loadMongoState strips _id and returns the stored state; null when no doc', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');
    await mongo.initMongoDb(); // warms up the client + collection handles
    const db = mongoTest.instances[0].dbs[0];
    const stateCol = db.collections.get('ecosystem_state');

    stateCol.findOne.mockResolvedValueOnce({
      _id: 'mongo-internal-id',
      id: 'workspace',
      leads: [{ id: 'l1' }],
      settings: { organization: 'PLAYBEAT DIGITAL (PRIVATE) LIMITED' },
    });
    const state = await mongo.loadMongoState();
    expect(state).toEqual({
      id: 'workspace',
      leads: [{ id: 'l1' }],
      settings: { organization: 'PLAYBEAT DIGITAL (PRIVATE) LIMITED' },
    });
    expect((state as unknown as Record<string, unknown>)['_id']).toBeUndefined();
    expect(stateCol.findOne).toHaveBeenCalledWith({ id: 'workspace' });

    stateCol.findOne.mockResolvedValueOnce(null);
    expect(await mongo.loadMongoState()).toBeNull();
  });

  it('saveMongoState upserts the state with id=workspace and a fresh updated_at', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');
    await mongo.initMongoDb(); // warms up the client + collection handles
    const db = mongoTest.instances[0].dbs[0];
    const stateCol = db.collections.get('ecosystem_state');

    const state = { leads: [{ id: 'l1' }], settings: { organization: 'PB' } } as unknown as EcosystemState;
    await mongo.saveMongoState(state);
    expect(stateCol.updateOne).toHaveBeenCalledTimes(1);
    const [filter, update, opts] = stateCol.updateOne.mock.calls[0];
    expect(filter).toEqual({ id: 'workspace' });
    expect((update as any).$set).toMatchObject({ leads: [{ id: 'l1' }], id: 'workspace' });
    expect((update as any).$set.updated_at).toBeInstanceOf(Date);
    expect(opts).toEqual({ upsert: true });
  });

  it('closeMongo closes the client and forces a reconnect on next use', async () => {
    vi.stubEnv('MONGODB_URI', 'mongodb://unit-host:27017/unit');
    vi.resetModules();
    const mongo = await import('../server/mongo.ts');
    await mongo.getDb();
    const client = mongoTest.instances[0];

    await mongo.closeMongo();
    expect(client.closed).toBe(true);

    await mongo.getDb();
    expect(mongoTest.instances).toHaveLength(2);
    expect(mongoTest.instances[1].uri).toBe('mongodb://unit-host:27017/unit');
  });
});

// ---------------------------------------------------------------------------
// NEON (server/neon.ts) — mocked neon(), no network
// ---------------------------------------------------------------------------
describe('server/neon.ts', () => {
  it('guards: unconfigured / invalid DATABASE_URL never creates a sql client', async () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.resetModules();
    const neonMod = await import('../server/neon.ts');

    expect(neonMod.isNeonConfigured()).toBe(false);
    await neonMod.initNeonDb(); // no-op
    expect(await neonMod.loadNeonState()).toBeNull();
    await neonMod.saveNeonState({} as EcosystemState); // no-op
    expect(neonTest.calls).toHaveLength(0);

    vi.stubEnv('DATABASE_URL', 'mysql://definitely-not-postgres');
    expect(neonMod.isNeonConfigured()).toBe(false); // lazy env read
    expect(await neonMod.loadNeonState()).toBeNull();
    expect(neonTest.calls).toHaveLength(0);
  });

  it('creates the table, then round-trips state through INSERT/SELECT', async () => {
    const url = 'postgres://user:pw@ep-unit.neon.tech/db?sslmode=require';
    vi.stubEnv('DATABASE_URL', url);
    vi.resetModules();
    const neonMod = await import('../server/neon.ts');

    expect(neonMod.isNeonConfigured()).toBe(true);
    const state = { leads: [{ id: 'l1' }], settings: { organization: 'PB' } } as unknown as EcosystemState;
    await neonMod.saveNeonState(state);

    expect(neonTest.queries[0].text).toContain('CREATE TABLE IF NOT EXISTS ecosystem_state');
    expect(neonTest.queries[0].values).toEqual([]);
    expect(neonTest.queries[1].text).toContain('INSERT INTO ecosystem_state');
    expect(neonTest.queries[1].text).toContain("VALUES ('workspace',");
    expect(neonTest.queries[1].text).toContain('ON CONFLICT (id) DO UPDATE');
    expect(neonTest.queries[1].values).toEqual([JSON.stringify(state)]);

    neonTest.impl.handler = (text: string) =>
      text.includes('SELECT state FROM ecosystem_state') ? [{ state }] : [];
    const loaded = await neonMod.loadNeonState();
    expect(loaded).toEqual(state);
    const selectQuery = neonTest.queries.find((q) => q.text.includes('SELECT state FROM ecosystem_state'))!;
    expect(selectQuery.text).toContain("id = 'workspace'");

    neonTest.impl.handler = () => [];
    expect(await neonMod.loadNeonState()).toBeNull(); // no rows
  });

  it('caches the sql client per URL and rebuilds it when the URL changes', async () => {
    vi.stubEnv('DATABASE_URL', 'postgres://ep-one.neon.tech/db1');
    vi.resetModules();
    const neonMod = await import('../server/neon.ts');

    await neonMod.initNeonDb();
    await neonMod.initNeonDb();
    expect(neonTest.calls).toEqual(['postgres://ep-one.neon.tech/db1']); // neon() called once

    vi.stubEnv('DATABASE_URL', 'postgres://ep-two.neon.tech/db2');
    expect(neonMod.isNeonConfigured()).toBe(true);
    await neonMod.initNeonDb();
    expect(neonTest.calls).toEqual(['postgres://ep-one.neon.tech/db1', 'postgres://ep-two.neon.tech/db2']);
  });
});
