import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';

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

export const ACCT = 'accountroutetest01';
export const ZONE_ID = 'zoneroutetest0001';
export const RECORD_ID = 'recordroutetest001';
export const CF_TOKEN = randomBytes(24).toString('hex');
export const R2_HOST = 'r2-route-test.example';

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

export function installFetch(handler: FetchHandler, override?: FetchHandler) {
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

export const masterFetch: FetchHandler = (url, init) => {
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
