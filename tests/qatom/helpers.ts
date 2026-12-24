// tests/qatom/helpers.ts — shared header extracted verbatim from
// tests/qatomStorefront.test.ts (hermetic unit tests for server/qatom.ts,
// server/storefront.ts, server/storage.ts, server/mongo.ts, server/neon.ts).
//
// WRITE-TESTS-ONLY artifact: no source files are modified. Every network call is
// stubbed via vi.stubGlobal('fetch'). The lazy env reads in mongo.ts/neon.ts are
// controlled with vi.stubEnv, and the per-URL client caches are isolated by
// re-importing fresh module instances (vi.resetModules + dynamic import) per test.
//
// Consumed by tests/qatom/*.test.ts and tests/storefront/*.test.ts: each test file
// calls registerSharedAfterEach() at module scope so the file-wide afterEach of the
// original monolith keeps applying to every describe in that file.
import { afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';

export const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Module mocks (hoisted; apply file-wide). No real MongoClient / neon() / S3Client
// is ever constructed — these are in-memory fakes.
// ---------------------------------------------------------------------------
const mongoTestMock = vi.hoisted(() => {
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
vi.mock('mongodb', () => ({ MongoClient: mongoTestMock.FakeMongoClient }));
export const mongoTest = mongoTestMock;

const neonTestMock = vi.hoisted(() => {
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
vi.mock('@neondatabase/serverless', () => ({ neon: neonTestMock.neon }));
export const neonTest = neonTestMock;

const s3TestMock = vi.hoisted(() => {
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
  S3Client: s3TestMock.FakeS3Client,
  GetObjectCommand: s3TestMock.FakeCommand,
  PutObjectCommand: s3TestMock.FakeCommand,
  DeleteObjectCommand: s3TestMock.FakeCommand,
  ListObjectsV2Command: s3TestMock.FakeCommand,
}));
vi.mock('@aws-sdk/s3-request-presigner', () => ({ getSignedUrl: s3TestMock.getSignedUrl }));
export const s3Test = s3TestMock;

// ---------------------------------------------------------------------------
// Shared fixtures / helpers
// ---------------------------------------------------------------------------
export const GH_REPO = 'uzzirulzz-cyber/storefulhistorylnew';
export const GH_BRANCH = 'feat/playbeat-full-supplier-catalogue';
export const DEFAULT_KV_ID = 'bcc870e4a4b24a08b7b110a1c86a7b3e';
export const KV_URL = `https://api.cloudflare.com/client/v4/accounts/unit-account/storage/kv/namespaces/${DEFAULT_KV_ID}/values/pb%3Acatalog%3Av1`;

// Raw catalog served by the stubbed KV / GitHub endpoints. Contains valid rows
// plus deliberately invalid rows to exercise the normalization filters.
export const rawCatalog = {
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

export const okJson = (body: unknown, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
export const badRes = (status = 500) => ({
  ok: false,
  status,
  json: async () => ({}),
  text: async () => '',
});

export function stubFetch(handler: (url: string, init?: any) => any) {
  const fetchMock = vi.fn(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input);
    return handler(url, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

// GitHub fetch stub for storefront sync paths.
export function stubGithubFetch(options: {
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

export function clearQatomEnv() {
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

export function clearStorefrontEnv() {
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

/**
 * Registers the file-wide afterEach hook of the original monolith
 * (tests/qatomStorefront.test.ts). Every extracted test file calls this at
 * module scope so the hook keeps applying to every describe in that file.
 */
export function registerSharedAfterEach() {
  afterEach(() => {
    vi.doUnmock('../../server/storefront.ts');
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
}
