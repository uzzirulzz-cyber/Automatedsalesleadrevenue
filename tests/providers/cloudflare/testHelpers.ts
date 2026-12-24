import { randomBytes } from 'node:crypto';
import { vi } from 'vitest';

/**
 * Hermetic unit + integration tests for the Cloudflare provider adapters
 * (client / d1 / r2sig / zonesDnsR2 / ecosystem / extractors) and the Google
 * OAuth callback route. Every outbound `fetch` is stubbed via vi.stubGlobal and
 * every credential comes from vi.stubEnv, restored after each test. No network
 * access, no DATABASE_URL, and the supertest request count stays far below
 * the 300 req / 15 min /api rate-limit budget.
 */

export const ACCOUNT = 'acct1234567890abcdef';
export const ZONE_ID = 'zone1234567890abcdef';
export const API_TOKEN = randomBytes(24).toString('hex');
export const R2_KEY_ID = 'r2-access-key-id';
export const R2_SECRET = randomBytes(24).toString('hex');
export const R2_ENDPOINT = 'https://playbeat.r2.cloudflarestorage.com';
export const R2_HOST = 'playbeat.r2.cloudflarestorage.com';
export const TRON_WALLET = 'TLjfbTbpKvD7v1XtnnqCb4KQ3Ya8PUM5vA';

export interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string;
}

/** JSON body helper for Cloudflare REST envelope responses. */
export function cfJson(result: unknown, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ success: true, result, ...extra }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

export function cfError(status: number, message: string): Response {
  return new Response(JSON.stringify({ success: false, errors: [{ message }] }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function textResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: { 'content-type': 'text/plain' } });
}

/**
 * Stubs the global fetch with a small router. Unmatched requests get a 404
 * Cloudflare-style error so accidental leaks surface clearly in assertions.
 */
export function stubFetch(handler: (url: URL, call: CapturedCall) => Response | null | undefined): {
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fn = vi.fn(async (input: any, init?: any) => {
    const url = new URL(String(input));
    const headers = { ...((init?.headers || {}) as Record<string, string>) };
    const call: CapturedCall = {
      url: url.href,
      method: String(init?.method || 'GET'),
      headers,
      bodyText: typeof init?.body === 'string' ? init.body : String(init?.body ?? ''),
    };
    calls.push(call);
    const res = handler(url, call);
    if (res) return res;
    return cfError(404, `unstubbed fetch: ${url.pathname}`);
  });
  vi.stubGlobal('fetch', fn);
  return { calls };
}

export function stubCfEnv(opts: { token?: boolean; account?: boolean; r2?: boolean; domain?: string } = {}) {
  if (opts.token !== false) vi.stubEnv('CLOUDFLARE_API_TOKEN', API_TOKEN);
  if (opts.account !== false) vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', ACCOUNT);
  if (opts.r2 !== false) {
    vi.stubEnv('CLOUDFLARE_R2_ACCESS_KEY_ID', R2_KEY_ID);
    vi.stubEnv('CLOUDFLARE_R2_SECRET_ACCESS_KEY', R2_SECRET);
    vi.stubEnv('CLOUDFLARE_R2_ENDPOINT', R2_ENDPOINT);
  }
  if (opts.domain) vi.stubEnv('CLOUDFLARE_ZONE_DOMAIN', opts.domain);
}

export const R2_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<ListBucketResult>
<Contents><Key>reports/2025 q1.pdf</Key><LastModified>2025-01-15T10:00:00.000Z</LastModified><Size>2048</Size></Contents>
<Contents><Key>logo.png</Key><LastModified>2025-02-01T08:30:00.000Z</LastModified><Size>91</Size></Contents>
</ListBucketResult>`;

/**
 * File-level beforeEach hook body for every split test module — keeps the
 * original single-file suite's hermeticity guarantees identical.
 */
export function hermeticBeforeEach() {
  // Belt-and-braces hermeticity: keep the file-backed workspace store selected
  // even if the host environment leaks a stray Postgres/Mongo URL.
  vi.stubEnv('DATABASE_URL', '');
  vi.stubEnv('MONGODB_URI', '');
}

/** File-level afterEach hook body for every split test module. */
export function hermeticAfterEach() {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
}

/* ------------------------------------------------------------------ */
/* server/providers/cloudflare/ecosystem.ts + extractors.ts             */
/* ------------------------------------------------------------------ */

export const SALES_UUID = 'uuid-sales-agent-1';
export const CRM_UUID = 'uuid-crm-1';
export const ADMIN_UUID = 'uuid-admin-1';
export const KV_NS = 'kv-ns-0001';

/**
 * Full-fidelity Cloudflare router for one ecosystem snapshot: zones, D1
 * databases, KV namespaces, workers, per-SQL D1 rows and KV values.
 */
export function stubEcosystemFetch() {
  return stubFetch((url, call) => {
    const p = url.pathname;
    if (p === '/client/v4/zones' && url.searchParams.get('per_page') === '50') {
      return cfJson([
        {
          id: 'zone1111111111111',
          name: 'playbeat.digital',
          status: 'active',
          name_servers: ['ns1.cloudflare.com'],
          plan: { name: 'Pro' },
          paused: false,
        },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database` && call.method === 'GET') {
      return cfJson([
        {
          uuid: SALES_UUID,
          name: 'playbeat-sales-agent',
          file_size: 2048,
          created_at: '2025-01-01T00:00:00Z',
        },
        { uuid: CRM_UUID, name: 'playbeat-crm', file_size: 4096, created_at: '2025-01-02T00:00:00Z' },
        { uuid: ADMIN_UUID, name: 'playbeat-admin-db', file_size: 512 },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces`) {
      return cfJson([{ id: KV_NS, title: 'playbeat-digital-kv' }]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/workers/scripts`) {
      return cfJson([
        { id: 'worker-1', routes: [{ pattern: 'x' }, { pattern: 'y' }] },
        { id: 'worker-2', routes: null },
      ]);
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${SALES_UUID}/query` && call.method === 'POST') {
      const sql = JSON.parse(call.bodyText).sql as string;
      if (sql.includes('FROM leads')) {
        return cfJson([
          {
            results: [
              {
                id: 'PB-L-1001',
                business: 'Acme Logistics',
                industry: 'Logistics',
                country: 'KE',
                website: 'https://acme.example',
                channel: 'WhatsApp',
                email: 'buyer@acme.example',
                decision_name: 'Jane Doe',
                decision_role: 'CEO',
                primary_sku: 'consulting',
                score: 88,
                stage: 'payment',
                expected_value: 1200,
                observation: 'Verified buyer — official wallet ' + TRON_WALLET,
                notes: 'Prefers USDT settlement',
                last_contacted: '2025-01-01',
                next_follow_up: '2025-02-01T09:00:00.000Z',
                created_at: '2025-01-02T10:00:00.000Z',
              },
              {
                id: 'PB-L-9999',
                business: 'Probe Corp',
                email: 'flood1@example.com',
                stage: 'new',
                created_at: '2025-01-03T10:00:00.000Z',
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM quotes')) {
        return cfJson([
          {
            results: [
              {
                id: 'Q-1',
                lead_id: 'PB-L-1001',
                sku: 'Consulting',
                price: 500,
                status: 'issued',
                reference: 'REF-1',
                created_at: '2025-01-03',
                sent_at: '2025-01-04',
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM outreach')) {
        return cfJson([
          {
            results: [
              {
                id: 'O-1',
                lead_id: 'PB-L-1001',
                kind: 'email',
                channel: 'email',
                subject: 'Intro',
                status: 'sent',
                created_at: '2025-01-05',
                sent_at: null,
              },
            ],
          },
        ]);
      }
      if (sql.includes('FROM payments')) {
        return cfJson([
          {
            results: [
              {
                id: 'P-1',
                quote_id: 'Q-1',
                reference: 'REF-1',
                txid: 'tx9f2',
                network: 'TRON-TRC20',
                amount_expected: 500,
                amount_onchain: 495.5,
                status: 'confirmed',
                detail: 'onchain',
                created_at: '2025-01-06',
              },
            ],
          },
        ]);
      }
      return null;
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${CRM_UUID}/query` && call.method === 'POST') {
      const sql = JSON.parse(call.bodyText).sql as string;
      if (sql.includes('FROM "Lead"')) {
        return cfJson([
          {
            results: [
              {
                id: 'crm-1',
                businessName: 'CRM Co',
                contactPerson: 'Sam Smith',
                email: 'sam@crmco.example',
                whatsapp: '+254700000000',
                phone: '+254700000000',
                country: 'US',
                industry: 'Retail',
                status: 'won',
                score: 70,
                emailVerified: 1,
                whatsappAvailable: 1,
                notes: 'Repeat buyer',
                createdAt: '2025-01-07T08:00:00.000Z',
              },
              {
                id: 'crm-2',
                businessName: 'Probe Lead',
                email: 'x@example.com',
                notes: '',
                createdAt: '2025-01-08T08:00:00.000Z',
              },
            ],
          },
        ]);
      }
      if (sql.includes('COUNT(*) as c FROM "Conversation"')) return cfJson([{ results: [{ c: 12 }] }]);
      if (sql.includes('COUNT(*) as c FROM "Message"')) return cfJson([{ results: [{ c: 34 }] }]);
      if (sql.includes('COUNT(*) as c FROM "PhoneNumber"')) return cfJson([{ results: [{ c: 2 }] }]);
      if (sql.includes('COUNT(*) as c FROM "Integration"')) return cfJson([{ results: [{ c: 1 }] }]);
      if (sql.includes('FROM "AuditLog"')) {
        return cfJson([
          {
            results: [
              {
                id: 'audit-0001-aaaa',
                userName: 'Admin',
                action: 'login',
                entity: 'auth',
                details: 'signed in',
                ip: '10.0.0.1',
                createdAt: '2025-01-08T09:00:00Z',
              },
              {
                id: 'audit-0002-bbbb',
                userName: 'probe tester',
                action: 'login',
                entity: 'auth',
                details: '',
                ip: '10.0.0.2',
                createdAt: '2025-01-08T09:05:00Z',
              },
            ],
          },
        ]);
      }
      return null;
    }
    if (p === `/client/v4/accounts/${ACCOUNT}/d1/database/${ADMIN_UUID}/query` && call.method === 'POST') {
      return cfJson([
        {
          results: [
            {
              key: 'payment_instructions',
              value:
                'Bank: HSBC Hong Kong\nBeneficiary: PlayBeat Ltd\ne-wallet: PB-EWALLET-99\nThank you for your business.',
            },
          ],
        },
      ]);
    }
    if (p.startsWith(`/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces/${KV_NS}/values/`)) {
      const key = decodeURIComponent(p.split('/values/')[1]);
      if (key === 'pb:meta:config:v1') {
        return textResponse(
          JSON.stringify({ wabaId: 'waba-1', waPhoneNumberId: 'phone-1', datasetId: 'ds-1' }),
        );
      }
      if (key === 'pb:admin:channels:v1') {
        return textResponse(
          JSON.stringify({
            facebook: { connected: true, connectedEmail: 'meta@example.org', accountId: 'act-777' },
          }),
        );
      }
      if (key === 'pb:admin:meta-logs:v1') {
        return textResponse(
          JSON.stringify([
            {
              id: 'ml-1',
              timestamp: '2025-01-09T10:00:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'delivered',
              detail: 'ok',
              entityRef: 'wa-123',
              eventId: 'ev-1',
            },
            {
              id: 'ml-2',
              timestamp: '2025-01-09T10:01:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'failed',
              detail: 'probe run',
              entityRef: 'probe-flow',
              eventId: 'ev-2',
            },
            {
              id: 'ml-3',
              timestamp: '2025-01-09T10:02:00Z',
              channel: 'whatsapp',
              eventName: 'messages',
              status: 'read',
              detail: 'third',
              entityRef: 'wa-456',
              eventId: 'ev-3',
            },
          ]),
        );
      }
      if (key === 'orders:v1') {
        return textResponse(
          JSON.stringify({
            orders: [
              {
                orderId: 'ORD-1',
                customerEmail: 'a@shop.example',
                customerMobile: '+254700111222',
                paymentRail: 'USDT',
                manualChannel: 'WhatsApp',
                totalUsd: 100,
                status: 'PAID',
                createdAt: '2025-01-09',
              },
              {
                orderId: 'ORD-2',
                customerEmail: 'c@shop.example',
                customerMobile: '',
                paymentRail: 'bank_transfer',
                totalUsd: 50,
                status: 'pending',
                createdAt: '2025-01-10',
              },
              {
                orderId: 'ORD-3',
                customerEmail: 'flood3@example.com',
                customerMobile: '',
                paymentRail: 'USDT',
                totalUsd: 999,
                status: 'PAID',
                createdAt: '2025-01-11',
              },
            ],
          }),
        );
      }
      return null;
    }
    return null;
  });
}
