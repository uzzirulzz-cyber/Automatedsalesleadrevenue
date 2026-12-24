import { afterEach, beforeAll, vi } from 'vitest';
import type { Lead } from '../../src/types.ts';

/**
 * Shared header for the polarai test split (formerly the single
 * tests/polarAiCore.test.ts). Unit + integration coverage for the three
 * low-coverage backend areas:
 *
 *   server/polar.ts        — Polar.sh verified billing client
 *   server/ai.ts           — NVIDIA insight/scoring/reply client
 *   server/routes/core.ts  — /api/markets (cached Coinbase spot) + /api/reset
 *
 * Hermetic by design: every outbound fetch is stubbed via vi.stubGlobal, no
 * provider credentials are configured (server/ai.ts reads NVIDIA_API_KEY at
 * module scope, so "configured" cases re-import a fresh module copy with
 * vi.resetModules + env overrides), DATABASE_URL stays unset, and the split
 * files issue only ~5 HTTP requests — far below the 300 req / 15 min /api
 * budget. GET /api/state is intentionally skipped: already covered by
 * tests/serverRoutes.test.ts ("returns workspace state with wallet and leads").
 */

type AiModule = typeof import('../../server/ai.ts');

const ENV_KEYS = ['NVIDIA_API_KEY', 'NVIDIA_MODEL', 'POLAR_ACCESS_TOKEN', 'POLAR_ORGANIZATION_ID'] as const;

const savedEnv: Record<string, string | undefined> = {};
export const polarUrls = (): string[] => polarFetchMock.mock.calls.map((c) => String(c[0]));

// ---------------------------------------------------------------------------
// Fetch-stub helpers (plain Response-like objects: { ok, status, json }).
// ---------------------------------------------------------------------------

export function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

export function brokenJsonResponse(status: number) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error('invalid json body');
    },
  };
}

// Shared, reconfigured per test: the Polar overview fans out to /organizations,
// /products?is_archived=false and /orders on api.polar.sh/v1.
// NOTE: live `let` binding on purpose — `stubPolarFetch` below reassigns it and
// importing test files must observe the latest mock instance.
export let polarFetchMock: ReturnType<typeof vi.fn>;

export function stubPolarFetch(
  handler: (url: string, init?: RequestInit) => Promise<ReturnType<typeof jsonResponse>>,
) {
  polarFetchMock = vi.fn(async (input: unknown, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal('fetch', polarFetchMock);
  return polarFetchMock;
}

export function stubOverviewItems(
  overrides: {
    organizations?: unknown[];
    products?: unknown[];
    orders?: unknown[];
  } = {},
) {
  return stubPolarFetch(async (url) => {
    if (url.includes('/organizations')) return jsonResponse(200, { items: overrides.organizations ?? [] });
    if (url.includes('/products')) return jsonResponse(200, { items: overrides.products ?? [] });
    if (url.includes('/orders')) return jsonResponse(200, { items: overrides.orders ?? [] });
    return jsonResponse(200, { items: [] });
  });
}

export const orgRaw = {
  id: 'org-uuid-1111',
  name: 'PlayBeat Digital',
  slug: 'playbeat-digital',
  email: null,
  status: 'active',
  default_presentment_currency: 'usd',
  created_at: '2025-01-01T00:00:00Z',
  details_submitted_at: null,
};

export const productRaw = {
  id: 'prod-uuid-1234',
  name: 'Verified Growth Plan',
  description: 'Full ecosystem access',
  is_recurring: true,
  is_archived: false,
  organization_id: 'org-uuid-1111',
  created_at: '2025-02-01T00:00:00Z',
  prices: [
    {
      id: 'price-uuid-0001',
      amount_type: 'fixed',
      price_amount: 1200,
      price_currency: 'usd',
      recurring_interval: 'month',
    },
  ],
};

// server/ai.ts captures NVIDIA_API_KEY / NVIDIA_MODEL at module scope, so each
// "configured" test installs env overrides and re-imports a pristine copy.
export async function importAiWithEnv(overrides: Record<string, string> = {}): Promise<AiModule> {
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_MODEL;
  for (const [key, value] of Object.entries(overrides)) process.env[key] = value;
  vi.resetModules();
  return await import('../../server/ai.ts');
}

export const leadFixture: Lead = {
  id: 7,
  name: 'Grace Hopper',
  company: 'COBOL Corporation',
  email: 'grace@example.com',
  phone: '+15550009999',
  country: 'United States',
  industry: 'Defense',
  stage: 'Qualified',
  score: 42,
  dealValue: 25000,
  enriched: false,
  whatsappVerified: true,
  notes: 'Intro call done',
  followUp: '2025-03-01',
  createdAt: '2025-01-01T00:00:00Z',
};

/**
 * File-level beforeAll/afterEach env + global-stub lifecycle from the original
 * single-file suite. Every split test file calls this once at module scope so
 * the hooks keep applying exactly as they did in tests/polarAiCore.test.ts.
 */
export function setupEnvLifecycle() {
  beforeAll(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key]!;
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
