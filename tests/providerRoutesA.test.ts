import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../server.ts';

/**
 * HTTP-level integration tests for the thin delegating route modules
 * server/routes/cloudflare.ts, server/routes/storefront.ts and
 * server/routes/qatom.ts (status-code mapping, request parsing, audit
 * persistence and exact response shapes).
 *
 * Hermetic by design: every outbound `fetch` is stubbed via vi.stubGlobal
 * behind a URL/method router, every provider credential comes from
 * vi.stubEnv (restored after each test), DATABASE_URL stays unset, and the
 * per-file supertest request count stays far below the 300 req / 15 min /api
 * rate-limit budget (this file issues ~45 /api requests; /llms.txt is outside
 * the limiter). The Express app singleton is created once per file.
 */

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

const ACCT = 'accountroutetest01';
const ZONE_ID = 'zoneroutetest0001';
const RECORD_ID = 'recordroutetest001';
const CF_TOKEN = 'cf-route-token';
const R2_HOST = 'r2-route-test.example';

const zoneFixture = {
  id: ZONE_ID,
  name: 'playbeat.digital',
  status: 'active',
  name_servers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
  plan: { name: 'Cloudflare Pro' },
  paused: false,
};

const d1Databases = [
  {
    uuid: 'd1-sales-agent-uuid1',
    name: 'playbeat-sales-agent',
    file_size: 20480,
    created_at: '2025-05-01T00:00:00Z',
  },
  {
    uuid: 'd1-crm-uuid000000001',
    name: 'playbeat-crm',
    file_size: 10240,
    created_at: '2025-05-02T00:00:00Z',
  },
  {
    uuid: 'd1-admin-uuid00000001',
    name: 'playbeat-admin-db',
    file_size: 4096,
    created_at: '2025-05-03T00:00:00Z',
  },
];

const TRON_WALLET = `T${'a'.repeat(33)}`;

const salesAgentLeadRow = {
  id: 'PB-L-9001',
  business: 'Fusion Retail Group',
  industry: 'Retail',
  country: 'PK',
  website: 'https://fusionretail.pk',
  channel: 'WhatsApp',
  email: 'maha@fusionretail.pk',
  decision_name: 'Maha Khan',
  decision_role: 'CTO',
  primary_sku: 'PB-DIG-101',
  score: 72,
  stage: 'qualified',
  expected_value: 5000,
  observation: 'Met at Karachi expo',
  notes: `Wants bulk Steam keys · official wallet ${TRON_WALLET}`,
  last_contacted: '2025-06-01',
  next_follow_up: '2025-06-10',
  created_at: '2025-05-20T00:00:00Z',
};

const paymentRow = {
  id: 'pay-route-000001',
  quote_id: 'Q-ROUTE-1',
  reference: 'REF-PAY-1',
  txid: 'tx-route-0000001',
  network: 'TRON-TRC20',
  amount_expected: 100,
  amount_onchain: 90,
  status: 'paid',
  detail: 'USDT treasury settlement',
  created_at: '2025-06-02T10:00:00Z',
};

/** Raw storefront catalog served by the stubbed Cloudflare KV endpoint. */
const storefrontCatalog = {
  lastPublishedSyncAt: '2025-06-01T00:00:00.000Z',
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
      stockStatus: 'In Stock',
      description: 'Open-world RPG key',
      productUrl: 'https://store.playbeat.example/pb-dig-101',
      supplierVerified: true,
      featured: true,
    },
    {
      sku: 'PB-DIG-102',
      publicCode: 'DIG102',
      name: 'Photoshop Lifetime License',
      category: 'Software',
      platform: 'Website',
      priceUsd: 99,
      pricePkr: 28000,
      stockCount: 4,
      description: 'Photo editing suite',
    },
    {
      sku: 'PB-DIG-103',
      publicCode: 'DIG103',
      name: 'Budget Racer',
      category: 'Game Keys',
      platform: 'Epic',
      priceUsd: 4.5,
      pricePkr: 1300,
      stockCount: 3,
      description: 'budget epic racing game',
    },
  ],
  businessServices: [
    {
      id: 'svc-bw',
      sku: 'PB-SVC-BW-CORP',
      name: 'Corporate Brand Website',
      category: 'Business Services',
      shortDescription: 'Full site build',
      recommendedPkr: 250000,
      optionalUsd: 900,
      packageLevel: 'Enterprise',
      deliveryTime: '4-6 weeks',
      deliverables: ['Design', 'Build', 'Launch'],
      featured: true,
    },
    {
      id: 'svc-ai',
      sku: 'PB-SVC-AI-AUTO',
      name: 'AI Automation Package',
      category: 'AI Services',
      shortDescription: 'Automation workflows',
      recommendedPkr: 450000,
      optionalUsd: 1500,
      packageLevel: 'Growth',
      deliveryTime: '2-4 weeks',
      deliverables: ['Audit', 'Workflows'],
    },
  ],
  liveTvChannels: [
    {
      id: 'tv-news',
      name: 'PlayBeat News 24',
      category: 'News',
      country: 'PK',
      streamUrl: 'https://cdn.route.example/news.m3u8',
      nowPlaying: 'Headlines',
      tagline: 'Round the clock news',
    },
    { id: 'tv-sports', name: 'Sports HD', category: 'Sports', country: 'Global', tagline: 'Live matches' },
  ],
};

const R2_LIST_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<ListBucketResult>',
  '<Contents><Key>assets/logo.png</Key><Size>1024</Size><LastModified>2025-06-01T00:00:00Z</LastModified></Contents>',
  '<Contents><Key>snapshots/older.json</Key><Size>2048</Size><LastModified>2025-06-02T00:00:00Z</LastModified></Contents>',
  '</ListBucketResult>',
].join('\n');

/* ------------------------------------------------------------------ */
/* Fetch stub                                                          */
/* ------------------------------------------------------------------ */

type SimpleReply = { status?: number; body?: unknown; text?: string };
type FetchHandler = (url: string, init: any) => SimpleReply;

function makeRes(reply: SimpleReply) {
  const status = reply.status ?? 200;
  const text =
    reply.text !== undefined
      ? reply.text
      : typeof reply.body === 'string'
        ? reply.body
        : JSON.stringify(reply.body ?? '');
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => (typeof reply.body === 'string' ? JSON.parse(reply.body) : (reply.body ?? {})),
    text: async () => text,
  };
}

function installFetch(handler: FetchHandler, override?: FetchHandler) {
  const mock = vi.fn(async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    return makeRes(override?.(url, init) ?? handler(url, init));
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

/** Cloudflare success envelope. */
const cf = (result: unknown): SimpleReply => ({ body: { success: true, result } });

/** Rows returned by the stubbed D1 SQL-over-REST endpoint. */
function d1Rows(sql: string): Array<Record<string, unknown>> {
  if (sql.includes('FROM leads')) return [salesAgentLeadRow];
  if (sql.includes('FROM quotes')) {
    return [
      {
        id: 'Q-ROUTE-1',
        lead_id: 'PB-L-9001',
        sku: 'PB-DIG-101',
        price: 29.99,
        status: 'issued',
        reference: 'REF-Q1',
        created_at: '2025-06-01T00:00:00Z',
        sent_at: '2025-06-01T01:00:00Z',
      },
    ];
  }
  if (sql.includes('FROM outreach')) {
    return [
      {
        id: 'O-ROUTE-1',
        lead_id: 'PB-L-9001',
        kind: 'email',
        channel: 'email',
        subject: 'Quote follow-up',
        status: 'sent',
        created_at: '2025-06-01T00:00:00Z',
        sent_at: '2025-06-01T01:00:00Z',
      },
    ];
  }
  if (sql.includes('FROM payments')) return [paymentRow];
  if (sql.includes('"Conversation"')) return [{ c: 2 }];
  if (sql.includes('"Message"')) return [{ c: 5 }];
  if (sql.includes('"PhoneNumber"')) return [{ c: 1 }];
  if (sql.includes('"Integration"')) return [{ c: 0 }];
  if (sql.includes('"AuditLog"')) return [];
  if (sql.includes('"Setting"')) {
    return [
      {
        key: 'payment_instructions',
        value: 'Bank: PlayBeat Settlement Bank PK\ne-wallet: playbeat@skrill.example',
      },
    ];
  }
  if (sql.includes('FROM "Lead"')) return [];
  return [];
}

const masterFetch: FetchHandler = (url, init) => {
  const method = String(init?.method || 'GET');

  if (url.includes('pay.m.todaq.net')) {
    if (url.includes('/v4/catalog/items')) {
      return {
        body: {
          items: [{ id: 7, name: 'Qatom Route Widget', price: 0.5, service_method: 'GET', active: true }],
        },
      };
    }
    if (url.includes('openid-configuration')) return { body: { issuer: 'https://pay.m.todaq.net' } };
    return { status: 404, body: {} };
  }
  if (url.includes('mcp.m.todaq.net')) return { body: { resource: 'https://pay.m.todaq.net/mcp' } };
  if (url.includes('api.github.com')) return { status: 404, body: {} };

  // Cloudflare S3-compatible R2 endpoint.
  if (url.includes(R2_HOST)) {
    if (method === 'GET') return { text: R2_LIST_XML };
    return { text: '' };
  }

  // Cloudflare REST API (api.cloudflare.com/client/v4).
  if (url.includes('/tokens/verify')) return cf({ status: 'active' });
  if (url.includes('/zones?name=') || url.includes('/zones?per_page=50')) return cf([zoneFixture]);
  if (method === 'POST' && /\/zones$/.test(url)) return cf({ ...zoneFixture, status: 'pending' });
  if (url.includes('/dns_records') && method === 'GET') {
    return cf([
      {
        id: RECORD_ID,
        type: 'A',
        name: 'api.playbeat.digital',
        content: '203.0.113.10',
        proxied: true,
        ttl: 1,
      },
    ]);
  }
  if (url.includes('/dns_records') && method === 'POST') {
    return cf({
      id: RECORD_ID,
      type: 'A',
      name: 'api.playbeat.digital',
      content: '203.0.113.10',
      proxied: true,
      ttl: 1,
    });
  }
  if (url.includes('/dns_records') && method === 'DELETE') return cf({ id: RECORD_ID });
  if (url.includes('/settings/ssl')) return cf({ value: 'strict' });
  if (url.includes('/purge_cache')) return cf({ id: 'purge-route-0001' });
  if (url.includes('/d1/database') && url.includes('/query')) {
    const body = JSON.parse(String(init?.body || '{}')) as { sql?: string };
    return cf([{ results: d1Rows(String(body.sql || '')) }]);
  }
  if (url.includes('/d1/database')) return cf(d1Databases);
  if (url.includes('/r2/buckets'))
    return cf({ buckets: [{ name: 'playbeat-digital-assets', creation_date: '2025-05-01T00:00:00Z' }] });
  if (url.includes('/storage/kv/namespaces') && url.includes('/values/')) {
    if (url.includes('pb%3Acatalog%3Av1')) return { body: storefrontCatalog };
    if (url.includes('pb%3Ameta%3Aconfig%3Av1')) {
      return {
        body: { wabaId: '98765432109876', waPhoneNumberId: '555444333222111', datasetId: '123456789012345' },
      };
    }
    if (url.includes('pb%3Aadmin%3Achannels%3Av1')) {
      return {
        body: {
          facebook: { connected: true, connectedEmail: 'ops@playbeat.digital', accountId: '123456789012345' },
        },
      };
    }
    if (url.includes('pb%3Aadmin%3Ameta-logs%3Av1')) {
      return {
        body: [
          {
            id: 'log-1',
            timestamp: '2025-06-01T10:00:00Z',
            channel: 'whatsapp',
            eventName: 'Lead',
            status: 'received',
            detail: 'ok',
            entityRef: '923001112222',
            eventId: 'ev-1',
          },
        ],
      };
    }
    if (url.includes('orders%3Av1')) {
      return {
        body: {
          orders: [
            {
              orderId: 'ORD-ROUTE-1',
              customerEmail: 'buyer@playbeat.digital',
              customerMobile: '+923001234567',
              paymentRail: 'USDT',
              manualChannel: 'Storefront',
              totalUsd: 75,
              status: 'PAID',
              createdAt: '2025-06-02T12:00:00Z',
            },
          ],
        },
      };
    }
    return { body: null };
  }
  if (url.includes('/storage/kv/namespaces'))
    return cf([{ id: 'kv-route-ns-0001', title: 'playbeat-digital-kv' }]);
  if (url.includes('/workers/scripts')) return cf([{ id: 'playbeat-edge-worker', routes: [{ id: 'r1' }] }]);

  return { status: 404, body: {} };
};

/* ------------------------------------------------------------------ */
/* Suite                                                               */
/* ------------------------------------------------------------------ */

describe('Cloudflare route module (server/routes/cloudflare.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
    vi.stubEnv('CLOUDFLARE_API_TOKEN', CF_TOKEN);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCT);
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', 'r2-route-key-id');
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', 'r2-route-secret');
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', `https://${R2_HOST}`);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/cloudflare/overview maps the configured provider into the 200 overview shape', async () => {
    const response = await request(app).get('/api/cloudflare/overview?domain=playbeat.digital');

    expect(response.status).toBe(200);
    expect(response.body.apiConfigured).toBe(true);
    expect(response.body.r2Configured).toBe(true);
    expect(response.body.tokenVerified).toBe(true);
    expect(response.body.accountIdMasked).toContain('••••');
    expect(response.body.domain).toBe('playbeat.digital');
    expect(response.body.zone).toEqual({
      id: ZONE_ID,
      name: 'playbeat.digital',
      status: 'active',
      nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
      planName: 'Cloudflare Pro',
      paused: false,
    });
    expect(response.body.dnsRecords).toEqual([
      {
        id: RECORD_ID,
        type: 'A',
        name: 'api.playbeat.digital',
        content: '203.0.113.10',
        proxied: true,
        ttl: 1,
      },
    ]);
    expect(response.body.sslMode).toBe('strict');
    expect(response.body.r2Buckets).toEqual([
      { name: 'playbeat-digital-assets', creationDate: '2025-05-01T00:00:00Z' },
    ]);
    expect(response.body.r2Objects).toEqual([
      { key: 'assets/logo.png', size: 1024, lastModified: '2025-06-01T00:00:00Z' },
      { key: 'snapshots/older.json', size: 2048, lastModified: '2025-06-02T00:00:00Z' },
    ]);
  }, 10_000);

  it('GET /api/cloudflare/overview degrades to the unconfigured shape without credentials', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');

    const response = await request(app).get('/api/cloudflare/overview');

    expect(response.status).toBe(200);
    expect(response.body.apiConfigured).toBe(false);
    expect(response.body.tokenVerified).toBe(false);
    expect(response.body.accountIdMasked).toBe('Not configured');
    expect(response.body.zone).toBeNull();
    expect(response.body.dnsRecords).toEqual([]);
    expect(response.body.sslMode).toBe('full');
  }, 10_000);

  it('POST /api/cloudflare/zone/ensure returns zone + overview on success', async () => {
    const response = await request(app).post('/api/cloudflare/zone/ensure').send({});

    expect(response.status).toBe(200);
    expect(response.body.zone).toEqual({
      id: ZONE_ID,
      name: 'playbeat.digital',
      status: 'active',
      nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
      planName: 'Cloudflare Pro',
      paused: false,
    });
    expect(response.body.overview.zone.name).toBe('playbeat.digital');
    expect(response.body.overview.tokenVerified).toBe(true);
  }, 10_000);

  it('POST /api/cloudflare/zone/ensure maps missing credentials to 400', async () => {
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');

    const response = await request(app)
      .post('/api/cloudflare/zone/ensure')
      .send({ domain: 'playbeat.digital' });

    expect(response.status).toBe(400);
    expect(response.body.error).toBe(
      'CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID must be configured in Settings > Secrets.',
    );
  }, 10_000);

  it('POST /api/cloudflare/dns creates a record (201) and rejects unsupported types (400)', async () => {
    const created = await request(app).post('/api/cloudflare/dns').send({
      zoneId: ZONE_ID,
      type: 'A',
      name: 'api.playbeat.digital',
      content: '203.0.113.10',
      proxied: true,
      ttl: 1,
    });

    expect(created.status).toBe(201);
    expect(created.body.record).toEqual({
      id: RECORD_ID,
      type: 'A',
      name: 'api.playbeat.digital',
      content: '203.0.113.10',
      proxied: true,
      ttl: 1,
    });

    const rejected = await request(app)
      .post('/api/cloudflare/dns')
      .send({ zoneId: ZONE_ID, type: 'FAKE', name: 'x.playbeat.digital', content: '1.2.3.4' });

    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Invalid request.');
    expect(
      rejected.body.issues.some(
        (i: { path: string; message: string }) => i.path === 'type' && i.message.includes('Invalid option'),
      ),
    ).toBe(true);
  }, 10_000);

  it('DELETE /api/cloudflare/dns/:zoneId/:recordId returns ok and 400s on bad identifiers', async () => {
    const deleted = await request(app).delete(`/api/cloudflare/dns/${ZONE_ID}/${RECORD_ID}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ ok: true });

    const invalid = await request(app).delete(`/api/cloudflare/dns/zz/${RECORD_ID}`);
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('Invalid zone or record identifier.');
  }, 10_000);

  it('POST /api/cloudflare/cache/purge returns ok and 400s on invalid zone id', async () => {
    const purged = await request(app).post('/api/cloudflare/cache/purge').send({ zoneId: ZONE_ID });
    expect(purged.status).toBe(200);
    expect(purged.body).toEqual({ ok: true });

    const invalid = await request(app).post('/api/cloudflare/cache/purge').send({ zoneId: 'zz' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('Invalid Cloudflare zone ID.');
  }, 10_000);

  it('POST /api/cloudflare/r2/buckets provisions a bucket (201) and rejects bad names (400)', async () => {
    const created = await request(app).post('/api/cloudflare/r2/buckets').send({ name: 'brand-new-bucket' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ ok: true });

    const rejected = await request(app).post('/api/cloudflare/r2/buckets').send({ name: 'ab' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Bucket name must be 3-63 lowercase letters, digits, or hyphens.');
  }, 10_000);

  it('GET /api/cloudflare/r2/objects lists S3 objects (200) and rejects bad buckets (400)', async () => {
    const listed = await request(app).get('/api/cloudflare/r2/objects?bucket=playbeat-digital-assets');
    expect(listed.status).toBe(200);
    expect(listed.body.bucket).toBe('playbeat-digital-assets');
    expect(listed.body.objects).toEqual([
      { key: 'assets/logo.png', size: 1024, lastModified: '2025-06-01T00:00:00Z' },
      { key: 'snapshots/older.json', size: 2048, lastModified: '2025-06-02T00:00:00Z' },
    ]);

    const rejected = await request(app).get('/api/cloudflare/r2/objects?bucket=X');
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Invalid R2 bucket name.');
  }, 10_000);

  it('POST /api/cloudflare/r2/snapshot uploads a backup (201) and 400s without R2 credentials', async () => {
    const snapshot = await request(app).post('/api/cloudflare/r2/snapshot').send({});
    expect(snapshot.status).toBe(201);
    expect(snapshot.body.ok).toBe(true);
    expect(snapshot.body.bucket).toBe('playbeat-digital-assets');
    expect(snapshot.body.key).toMatch(/^snapshots\/playbeat-ecosystem-\d{4}-\d{2}-\d{2}T.+\.json$/);

    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', '');
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', '');
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', '');
    const failed = await request(app).post('/api/cloudflare/r2/snapshot').send({});
    expect(failed.status).toBe(400);
    expect(failed.body.error).toBe('Cloudflare R2 S3 credentials are not configured in Settings > Secrets.');
  }, 10_000);

  it('GET /api/cloudflare/ecosystem returns the verified ecosystem snapshot shape', async () => {
    const response = await request(app).get('/api/cloudflare/ecosystem');

    expect(response.status).toBe(200);
    expect(response.body.configured).toBe(true);
    expect(typeof response.body.verifiedAt).toBe('string');
    expect(response.body.zones).toEqual([
      {
        id: ZONE_ID,
        name: 'playbeat.digital',
        status: 'active',
        nameServers: ['dane.ns.cloudflare.com', 'uma.ns.cloudflare.com'],
        planName: 'Cloudflare Pro',
        paused: false,
      },
    ]);
    expect(response.body.d1Databases.map((d: any) => d.name)).toEqual([
      'playbeat-sales-agent',
      'playbeat-crm',
      'playbeat-admin-db',
    ]);
    expect(response.body.workers).toEqual([{ id: 'playbeat-edge-worker', routesCount: 1 }]);
    expect(response.body.crm.leads[0].externalId).toBe('PB-L-9001');
    expect(response.body.crm.quotes[0].sku).toBe('PB-DIG-101');
    expect(response.body.crm.outreach[0].status).toBe('sent');
    expect(response.body.whatsapp.configured).toBe(true);
    expect(response.body.whatsapp.wabaId).toBe('98765432109876');
    expect(response.body.whatsapp.d1MessagesCount).toBe(5);
    expect(response.body.whatsapp.recentMetaLogs).toHaveLength(1);
    expect(response.body.wallets.rails.map((r: any) => r.id).sort()).toEqual([
      'cf-bank-settlement',
      'cf-ewallet-settlement',
      'cf-tron-trc20',
    ]);
    expect(response.body.wallets.verifiedUsdtBalance).toBe(90);
    expect(response.body.wallets.settledUsdOrders).toBe(75);
    expect(response.body.wallets.orders[0].orderId).toBe('ORD-ROUTE-1');
  }, 10_000);

  it('POST /api/cloudflare/sync persists the audit entry and returns the merged state', async () => {
    const response = await request(app).post('/api/cloudflare/sync');

    expect(response.status).toBe(200);
    expect(response.body.ecosystem.configured).toBe(true);

    const state = response.body.state;
    expect(state.audits[0].actor).toBe('Cloudflare Sync');
    expect(state.audits[0].action).toBe('Synced 1 CRM leads, 3 wallet rails, 1 zones');
    expect(
      state.leads.some((l: any) => l.externalId === 'PB-L-9001' && l.source.includes('playbeat-sales-agent')),
    ).toBe(true);
    expect(state.wallet.usd).toBe(75);
    expect(state.wallet.assets.USDT).toBe(90);
    expect(state.waCounters).toEqual({ sent: 1, delivered: 5, replies: 2 });
    expect(state.txs.some((t: any) => t.id === 'ORD-ROUTE-1')).toBe(true);
    expect(state.devices.map((d: any) => d.id)).toEqual([
      'CF-ZONE-1',
      'CF-D1-1',
      'CF-D1-2',
      'CF-D1-3',
      'CF-WRK-1',
    ]);
  }, 10_000);
});

describe('Storefront route module (server/routes/storefront.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
    vi.stubEnv('CLOUDFLARE_API_TOKEN', CF_TOKEN);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/storefront/overview returns the verified KV-backed catalog counts', async () => {
    const response = await request(app).get('/api/storefront/overview');

    expect(response.status).toBe(200);
    expect(typeof response.body.verifiedAt).toBe('string');
    expect(response.body.github).toEqual({
      configured: false,
      verified: false,
      repo: 'uzzirulzz-cyber/storefulhistorylnew',
      branch: 'feat/playbeat-full-supplier-catalogue',
      defaultBranch: null,
      latestCommitSha: null,
      latestCommitMessage: null,
      pushedAt: null,
    });
    expect(response.body.cloudflareKv.configured).toBe(true);
    expect(response.body.cloudflareKv.verified).toBe(true);
    expect(response.body.cloudflareKv.lastPublishedSyncAt).toBe('2025-06-01T00:00:00.000Z');
    expect(response.body.counts).toEqual({
      digitalProducts: 3,
      businessServices: 2,
      liveTvChannels: 2,
      categories: ['Game Keys', 'Software'],
    });
    expect(response.body.featuredDigitalProducts[0].sku).toBe('PB-DIG-101');
    expect(response.body.businessServices.map((s: any) => s.sku)).toEqual([
      'PB-SVC-BW-CORP',
      'PB-SVC-AI-AUTO',
    ]);
  }, 10_000);

  it('POST /api/storefront/sync force-refreshes and returns the same overview shape', async () => {
    const response = await request(app).post('/api/storefront/sync');

    expect(response.status).toBe(200);
    expect(response.body.counts.digitalProducts).toBe(3);
    expect(response.body.counts.businessServices).toBe(2);
    expect(response.body.verifiedAt).toBeTruthy();
  }, 10_000);

  it('GET /api/storefront/catalog applies q, category, maxPriceUsd, limit and offset filters', async () => {
    const all = await request(app).get('/api/storefront/catalog');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    expect(all.body.items.map((i: any) => i.sku)).toEqual(['PB-DIG-101', 'PB-DIG-102', 'PB-DIG-103']);

    const searched = await request(app).get('/api/storefront/catalog?q=cyberpunk');
    expect(searched.body.total).toBe(1);
    expect(searched.body.items[0].sku).toBe('PB-DIG-101');

    const byCategory = await request(app).get('/api/storefront/catalog?category=Software');
    expect(byCategory.body.total).toBe(1);
    expect(byCategory.body.items[0].name).toBe('Photoshop Lifetime License');

    const byPrice = await request(app).get('/api/storefront/catalog?maxPriceUsd=10');
    expect(byPrice.body.total).toBe(1);
    expect(byPrice.body.items[0].sku).toBe('PB-DIG-103');

    const paged = await request(app).get('/api/storefront/catalog?limit=1&offset=1');
    expect(paged.body.total).toBe(3);
    expect(paged.body.limit).toBe(1);
    expect(paged.body.offset).toBe(1);
    expect(paged.body.items.map((i: any) => i.sku)).toEqual(['PB-DIG-102']);
  }, 10_000);
});

describe('Qatom route module (server/routes/qatom.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
    vi.stubEnv('CLOUDFLARE_API_TOKEN', CF_TOKEN);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCT);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /llms.txt serves the agent commerce readme as text/plain', async () => {
    const response = await request(app).get('/llms.txt');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/text\/plain/);
    expect(response.headers['cache-control']).toBe('public, max-age=120');
    expect(response.text).toContain('# PLAYBEAT DIGITAL PRIVATE LIMITED — Qatom Agentic Storefront');
    expect(response.text).toContain(
      'Verified Catalog Depth: 3 digital SKUs, 2 enterprise services, 2 live broadcast channels.',
    );
    expect(response.text).toContain('POST http://localhost:3000/api/qatom/catalog-search');
    expect(response.text).toContain('playbeat_enterprise_digital_service_quote');
  }, 10_000);

  it('GET /api/qatom/overview returns the verified gateway status shape', async () => {
    const response = await request(app).get('/api/qatom/overview');

    expect(response.status).toBe(200);
    expect(response.body.apiBase).toBe('https://pay.m.todaq.net');
    expect(response.body.mcpUrl).toBe('https://mcp.m.todaq.net');
    expect(response.body.portalUrl).toBe('https://www.qatom.ai/');
    expect(response.body.llmsTxtUrl).toContain('/llms.txt');
    expect(response.body.keyConfigured).toBe(false);
    expect(response.body.keyHashPrefix).toBeNull();
    expect(response.body.oauthClientConfigured).toBe(false);
    expect(response.body.oidcReachable).toBe(true);
    expect(response.body.mcpReachable).toBe(true);
    expect(response.body.oidcIssuer).toBe('https://pay.m.todaq.net');
    expect(response.body.accountInfo).toBeNull();
    expect(response.body.marketplaceItems).toEqual([
      {
        id: 7,
        name: 'Qatom Route Widget',
        description: '',
        price: 0.5,
        provider: 'Qatom Seller',
        serviceMethod: 'GET',
        commodityId: null,
        active: true,
        featured: false,
        source: 'pay.m.todaq.net/v4/catalog/items',
      },
    ]);
    expect(response.body.sellerBlueprint).toHaveLength(4);
  }, 10_000);

  it('GET+POST /api/qatom/catalog-search reject unknown parameters with a 400 envelope', async () => {
    const getRejected = await request(app).get('/api/qatom/catalog-search?bogus=1');
    expect(getRejected.status).toBe(400);
    expect(getRejected.body.error).toBe('Invalid request.');
    expect(getRejected.body.issues.some((i: { message: string }) => i.message.includes('bogus'))).toBe(true);

    const postRejected = await request(app).post('/api/qatom/catalog-search').send({ wrong: true });
    expect(postRejected.status).toBe(400);
    expect(postRejected.body.error).toBe('Invalid request.');
    expect(postRejected.body.issues.some((i: { message: string }) => i.message.includes('wrong'))).toBe(true);
  }, 10_000);

  it('catalog-search clamps the limit and filters the verified digital catalog', async () => {
    const clamped = await request(app).get('/api/qatom/catalog-search?query=cyber&limit=10');
    expect(clamped.status).toBe(200);
    expect(clamped.body.result.kind).toBe('digital');
    expect(clamped.body.result.totalMatches).toBe(1);
    expect(clamped.body.result.count).toBe(1);
    expect(clamped.body.result.items[0]).toMatchObject({
      sku: 'PB-DIG-101',
      publicCode: 'DIG101',
      name: 'Cyberpunk 2077',
      platform: 'Steam',
      priceUsd: 29.99,
      stockStatus: 'In Stock',
      source: expect.stringContaining('Cloudflare KV'),
    });
    expect(clamped.body.inputs).toEqual({ query: 'cyber', kind: 'digital', limit: 10 });
    expect(clamped.body.summary).toBe('Found 1 verified digital catalog products (1 shown).');

    // The schema rejects limits above the documented maximum instead of clamping.
    const overLimit = await request(app).get('/api/qatom/catalog-search?query=cyber&limit=50');
    expect(overLimit.status).toBe(400);
    expect(overLimit.body.error).toBe('Invalid request.');
    expect(overLimit.body.issues.some((i: { path: string }) => i.path === 'limit')).toBe(true);
  }, 10_000);

  it('POST catalog-search kind=services filters by query and max_price_usd', async () => {
    const byQuery = await request(app)
      .post('/api/qatom/catalog-search')
      .send({ kind: 'services', query: 'brand' });
    expect(byQuery.status).toBe(200);
    expect(byQuery.body.result.kind).toBe('services');
    expect(byQuery.body.result.count).toBe(1);
    expect(byQuery.body.result.items[0].sku).toBe('PB-SVC-BW-CORP');
    expect(byQuery.body.summary).toBe('Returned 1 verified PlayBeat business services.');
    expect(byQuery.body.inputs).toEqual({ query: 'brand', kind: 'services', limit: 8 });

    const byPrice = await request(app)
      .post('/api/qatom/catalog-search')
      .send({ kind: 'services', max_price_usd: 1000 });
    expect(byPrice.status).toBe(200);
    expect(byPrice.body.result.items.map((s: any) => s.sku)).toEqual(['PB-SVC-BW-CORP']);
  }, 10_000);

  it('POST catalog-search kind=livetv filters the live TV section', async () => {
    const response = await request(app)
      .post('/api/qatom/catalog-search')
      .send({ kind: 'livetv', query: 'news' });

    expect(response.status).toBe(200);
    expect(response.body.result.kind).toBe('livetv');
    expect(response.body.result.count).toBe(1);
    expect(response.body.result.items[0].id).toBe('tv-news');
    expect(response.body.summary).toBe('Returned 1 verified PlayBeat LIVE TV channels.');
  }, 10_000);

  it('POST /api/qatom/feedback records agent feedback (201)', async () => {
    const response = await request(app).post('/api/qatom/feedback').send({
      message: 'Route layer feedback loop works',
      rating: 5,
    });

    expect(response.status).toBe(201);
    expect(response.body.result.recorded).toBe(true);
    expect(response.body.result.rating).toBe(5);
    expect(response.body.result.message).toBe('Route layer feedback loop works');
    expect(typeof response.body.result.recordedAt).toBe('string');
    expect(response.body.summary).toBe(
      'Feedback recorded (5/5). Thank you for helping PlayBeat Digital improve.',
    );
  }, 10_000);

  it('POST /api/qatom/fulfil/service-quote enforces the Bearer token and issues quotes', async () => {
    vi.stubEnv('QATOM_FULFILMENT_TOKEN', 'qatom-route-secret');

    const missingHeader = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .send({ sku: 'PB-SVC-BW-CORP' });
    expect(missingHeader.status).toBe(401);
    expect(missingHeader.body.error).toEqual({
      code: 'unauthorized',
      message: 'Missing Authorization: Bearer token header.',
    });

    const wrongBearer = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .set('Authorization', 'Bearer nope')
      .send({ sku: 'PB-SVC-BW-CORP' });
    expect(wrongBearer.status).toBe(401);
    expect(wrongBearer.body.error.message).toBe('Bearer token does not match Qatom fulfilment key digest.');

    const missingSku = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({});
    expect(missingSku.status).toBe(400);
    expect(missingSku.body.error).toBe('Invalid request.');
    expect(missingSku.body.issues.some((i: { path: string }) => i.path === 'sku')).toBe(true);

    const usdQuote = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({ sku: 'PB-SVC-BW-CORP', company_name: 'Route Buyer GmbH', currency: 'USD' });
    expect(usdQuote.status).toBe(200);
    expect(usdQuote.body.result).toMatchObject({
      issuedTo: 'Route Buyer GmbH',
      sku: 'PB-SVC-BW-CORP',
      name: 'Corporate Brand Website',
      packageLevel: 'Enterprise',
      deliveryTime: '4-6 weeks',
      price: 900,
      currency: 'USD',
      deliverables: ['Design', 'Build', 'Launch'],
      source: expect.stringContaining('Cloudflare KV'),
    });
    expect(usdQuote.body.result.quoteId).toMatch(/^PB-QATOM-/);
    expect(usdQuote.body.summary).toContain('Corporate Brand Website');

    const pkrQuote = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({ sku: 'PB-SVC-BW-CORP', currency: 'PKR' });
    expect(pkrQuote.status).toBe(200);
    expect(pkrQuote.body.result.price).toBe(250000);
    expect(pkrQuote.body.result.currency).toBe('PKR');
  }, 10_000);

  it('POST /api/qatom/fulfil/sku-verify verifies SKUs behind the Bearer token', async () => {
    vi.stubEnv('QATOM_FULFILMENT_TOKEN', 'qatom-route-secret');

    const wrongBearer = await request(app)
      .post('/api/qatom/fulfil/sku-verify')
      .set('Authorization', 'Bearer wrong-token')
      .send({ sku: 'PB-DIG-101' });
    expect(wrongBearer.status).toBe(401);
    expect(wrongBearer.body.error.code).toBe('unauthorized');

    const missingSku = await request(app)
      .post('/api/qatom/fulfil/sku-verify')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({});
    expect(missingSku.status).toBe(400);
    expect(missingSku.body.error).toBe('Invalid request.');
    expect(missingSku.body.issues).toEqual([
      expect.objectContaining({ path: 'sku', message: expect.stringMatching(/string|sku/i) }),
    ]);

    const unknown = await request(app)
      .post('/api/qatom/fulfil/sku-verify')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({ sku: 'PB-DIG-999' });
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.message).toBe('SKU "PB-DIG-999" not found in confirmed storefront catalog.');

    const verified = await request(app)
      .post('/api/qatom/fulfil/sku-verify')
      .set('Authorization', 'Bearer qatom-route-secret')
      .send({ sku: 'DIG101' });
    expect(verified.status).toBe(200);
    expect(verified.body.result).toMatchObject({
      sku: 'PB-DIG-101',
      publicCode: 'DIG101',
      name: 'Cyberpunk 2077',
      platform: 'Steam',
      priceUsd: 29.99,
      stockStatus: 'In Stock',
      supplierVerified: true,
    });
    expect(typeof verified.body.result.verifiedAt).toBe('string');
    expect(verified.body.summary).toBe('Cyberpunk 2077 (DIG101) is In Stock at $29.99 USD.');
  }, 10_000);
});
