import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../server.ts';
import { loadDb } from '../server/db.ts';
import {
  createPolarCheckoutSession,
  createPolarVerifiedProduct,
  getPolarVerifiedOverview,
} from '../server/polar.ts';
import type { Lead } from '../src/types.ts';

/**
 * Unit + integration coverage for the three low-coverage backend areas:
 *
 *   server/polar.ts        — Polar.sh verified billing client
 *   server/ai.ts           — NVIDIA insight/scoring/reply client
 *   server/routes/core.ts  — /api/markets (cached Coinbase spot) + /api/reset
 *
 * Hermetic by design: every outbound fetch is stubbed via vi.stubGlobal, no
 * provider credentials are configured (server/ai.ts reads NVIDIA_API_KEY at
 * module scope, so "configured" cases re-import a fresh module copy with
 * vi.resetModules + env overrides), DATABASE_URL stays unset, and the file
 * issues only ~5 HTTP requests — far below the 300 req / 15 min /api budget.
 * GET /api/state is intentionally skipped: already covered by
 * tests/serverRoutes.test.ts ("returns workspace state with wallet and leads").
 */

type AiModule = typeof import('../server/ai.ts');

const ENV_KEYS = ['NVIDIA_API_KEY', 'NVIDIA_MODEL', 'POLAR_ACCESS_TOKEN', 'POLAR_ORGANIZATION_ID'] as const;

const savedEnv: Record<string, string | undefined> = {};
const polarUrls = (): string[] => polarFetchMock.mock.calls.map((c) => String(c[0]));

// ---------------------------------------------------------------------------
// Fetch-stub helpers (plain Response-like objects: { ok, status, json }).
// ---------------------------------------------------------------------------

function jsonResponse(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function brokenJsonResponse(status: number) {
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
let polarFetchMock: ReturnType<typeof vi.fn>;

function stubPolarFetch(
  handler: (url: string, init?: RequestInit) => Promise<ReturnType<typeof jsonResponse>>,
) {
  polarFetchMock = vi.fn(async (input: unknown, init?: RequestInit) => handler(String(input), init));
  vi.stubGlobal('fetch', polarFetchMock);
  return polarFetchMock;
}

function stubOverviewItems(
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

const orgRaw = {
  id: 'org-uuid-1111',
  name: 'PlayBeat Digital',
  slug: 'playbeat-digital',
  email: null,
  status: 'active',
  default_presentment_currency: 'usd',
  created_at: '2025-01-01T00:00:00Z',
  details_submitted_at: null,
};

const productRaw = {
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
async function importAiWithEnv(overrides: Record<string, string> = {}): Promise<AiModule> {
  delete process.env.NVIDIA_API_KEY;
  delete process.env.NVIDIA_MODEL;
  for (const [key, value] of Object.entries(overrides)) process.env[key] = value;
  vi.resetModules();
  return await import('../server/ai.ts');
}

const leadFixture: Lead = {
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

// ---------------------------------------------------------------------------
// server/polar.ts — Polar.sh verified billing client (unit, fetch stubbed).
// ---------------------------------------------------------------------------

describe('Polar verified billing client (server/polar.ts)', () => {
  beforeEach(() => {
    delete process.env.POLAR_ACCESS_TOKEN;
    delete process.env.POLAR_ORGANIZATION_ID;
  });

  it('returns the unconfigured overview shape without POLAR_ACCESS_TOKEN', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const overview = await getPolarVerifiedOverview();

    expect(overview).toEqual({
      configured: false,
      verifiedAt: null,
      sourceEndpoint: 'https://api.polar.sh/v1',
      organizations: [],
      products: [],
      orders: [],
    });
    expect(overview.error).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aggregates organizations, products and orders from api.polar.sh/v1', async () => {
    process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';
    stubOverviewItems({
      organizations: [orgRaw],
      products: [
        productRaw,
        // Archived products are filtered out of the verified overview.
        { ...productRaw, id: 'prod-archived-1', name: 'Old plan', is_archived: true },
        // Sparse product exercises null/defaults mapping.
        { id: 'prod-sparse-99', name: 'Sparse', is_recurring: false, is_archived: false },
      ],
      orders: [
        {
          id: 'ord-uuid-0001',
          total_amount: 4999,
          currency: 'usd',
          status: 'confirmed',
          product_id: 'prod-uuid-1234',
          customer: { email: 'buyer@example.com' },
          created_at: '2025-03-01T00:00:00Z',
        },
        // Fallback to `amount`, missing customer, uppercase currency default.
        { id: 'ord-uuid-0002', amount: 1500, currency: 'EUR', status: 'refunded' },
      ],
    });

    const overview = await getPolarVerifiedOverview();

    expect(overview.configured).toBe(true);
    expect(overview.verifiedAt).toEqual(expect.any(String));
    expect(overview.organizations).toEqual([
      {
        id: 'org-uuid-1111',
        name: 'PlayBeat Digital',
        slug: 'playbeat-digital',
        email: null,
        status: 'active',
        currency: 'USD',
        createdAt: '2025-01-01T00:00:00Z',
        detailsSubmittedAt: null,
        source: 'api.polar.sh/v1/organizations',
      },
    ]);

    expect(overview.products.map((p) => p.id)).toEqual(['prod-uuid-1234', 'prod-sparse-99']);
    expect(overview.products[0]).toEqual({
      id: 'prod-uuid-1234',
      name: 'Verified Growth Plan',
      description: 'Full ecosystem access',
      isRecurring: true,
      isArchived: false,
      organizationId: 'org-uuid-1111',
      createdAt: '2025-02-01T00:00:00Z',
      prices: [
        {
          id: 'price-uuid-0001',
          amountType: 'fixed',
          priceAmount: 1200,
          priceCurrency: 'USD',
          recurringInterval: 'month',
        },
      ],
      source: 'api.polar.sh/v1/products',
    });
    // Sparse product: no description → null, no prices → [], currency default.
    expect(overview.products[1].description).toBeNull();
    expect(overview.products[1].prices).toEqual([]);

    expect(overview.orders).toEqual([
      {
        id: 'ord-uuid-0001',
        amount: 4999,
        currency: 'USD',
        status: 'confirmed',
        productId: 'prod-uuid-1234',
        customerEmail: 'buyer@example.com',
        createdAt: '2025-03-01T00:00:00Z',
        source: 'api.polar.sh/v1/orders',
      },
      {
        id: 'ord-uuid-0002',
        amount: 1500,
        currency: 'EUR',
        status: 'refunded',
        productId: null,
        customerEmail: null,
        createdAt: '',
        source: 'api.polar.sh/v1/orders',
      },
    ]);

    // Exactly the three documented fan-out calls, Bearer-authenticated.
    const urls = polarUrls().sort();
    expect(urls).toEqual([
      'https://api.polar.sh/v1/orders',
      'https://api.polar.sh/v1/organizations',
      'https://api.polar.sh/v1/products?is_archived=false',
    ]);
    for (const [, init] of polarFetchMock.mock.calls) {
      expect((init?.headers as Record<string, string>)['Authorization']).toBe('Bearer polar-test-token');
      expect((init?.headers as Record<string, string>)['Accept']).toBe('application/json');
      expect((init?.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    }
  });

  it('adds organization_id filters when POLAR_ORGANIZATION_ID is a safe UUID', async () => {
    process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';
    process.env.POLAR_ORGANIZATION_ID = 'org-uuid-2222';
    stubOverviewItems({});

    const overview = await getPolarVerifiedOverview();

    expect(overview.error).toBeUndefined();
    const urls = polarUrls().sort();
    expect(urls).toContain(
      'https://api.polar.sh/v1/products?is_archived=false&organization_id=org-uuid-2222',
    );
    expect(urls).toContain('https://api.polar.sh/v1/orders?organization_id=org-uuid-2222');
    expect(urls).toContain('https://api.polar.sh/v1/organizations');
  });

  it('ignores an organization filter that fails the safe-UUID guard', async () => {
    process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';
    process.env.POLAR_ORGANIZATION_ID = '../injected?query=1';
    stubOverviewItems({});

    const overview = await getPolarVerifiedOverview();

    expect(overview.error).toBeUndefined();
    const urls = polarUrls().sort();
    expect(urls).toContain('https://api.polar.sh/v1/products?is_archived=false');
    expect(urls).toContain('https://api.polar.sh/v1/orders');
    expect(urls.join(' ')).not.toContain('organization_id=');
  });

  it('translates Polar error payloads into overview.error variants', async () => {
    process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';

    const variants: Array<[unknown, number, string]> = [
      // FastAPI-style detail array → first msg.
      [{ detail: [{ msg: 'Organization is suspended.' }] }, 422, 'Organization is suspended.'],
      // Plain string detail.
      [{ detail: 'Token lacks required scope.' }, 403, 'Token lacks required scope.'],
      // OAuth-style error_description.
      [{ error_description: 'Access token has expired.' }, 401, 'Access token has expired.'],
      // Generic error key.
      [{ error: 'polar_internal_failure' }, 500, 'polar_internal_failure'],
      // Unparsable body → status-coded fallback message.
      [{ ignored: 'never parsed' }, 502, 'Polar API request failed (502)'],
    ];

    for (const [body, status, expectedError] of variants) {
      const mock = vi.fn(async () =>
        status === 502 ? brokenJsonResponse(status) : jsonResponse(status, body),
      );
      vi.stubGlobal('fetch', mock);

      const overview = await getPolarVerifiedOverview();

      expect(overview.configured).toBe(true);
      expect(overview.verifiedAt).toBeNull();
      expect(overview.error).toBe(expectedError);
      expect(overview.products).toEqual([]);
    }
  });

  describe('createPolarVerifiedProduct', () => {
    beforeEach(() => {
      process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';
    });

    it('rejects product creation without an access token', async () => {
      delete process.env.POLAR_ACCESS_TOKEN;
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'org-uuid-1111',
          name: 'Valid Name',
          priceUsdCents: 500,
        }),
      ).rejects.toThrow('POLAR_ACCESS_TOKEN is not configured in Settings > Secrets.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('rejects invalid organization ids, bad names and sub-dollar prices', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'DROP TABLE',
          name: 'Valid Name',
          priceUsdCents: 500,
        }),
      ).rejects.toThrow('Invalid verified Polar organization ID.');

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'org-uuid-1111',
          name: '  ab  ',
          priceUsdCents: 500,
        }),
      ).rejects.toThrow('Product name must be 3-100 characters.');

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'org-uuid-1111',
          name: 'x'.repeat(101),
          priceUsdCents: 500,
        }),
      ).rejects.toThrow('Product name must be 3-100 characters.');

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'org-uuid-1111',
          name: 'Valid Name',
          priceUsdCents: 99,
        }),
      ).rejects.toThrow('Minimum Polar price is $1.00 USD (100 cents).');

      // All validation happens client-side before any network call.
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('creates a verified product and maps the Polar response', async () => {
      stubPolarFetch(async (url) => {
        expect(url).toBe('https://api.polar.sh/v1/products');
        return jsonResponse(201, {
          id: 'prod-new-99999',
          name: 'PlayBeat Pro',
          description: null,
          is_recurring: true,
          is_archived: false,
          organization_id: 'org-uuid-1111',
          created_at: '2025-04-01T00:00:00Z',
          prices: [
            {
              id: 'price-uuid-0009',
              amount_type: 'fixed',
              price_amount: 1500,
              price_currency: 'usd',
              recurring_interval: 'month',
            },
          ],
        });
      });

      const product = await createPolarVerifiedProduct({
        organizationId: 'org-uuid-1111',
        name: '  PlayBeat Pro  ',
        description: '   ',
        priceUsdCents: 1499.6, // rounded to 1500 cents
        recurringInterval: 'month',
      });

      expect(product).toEqual({
        id: 'prod-new-99999',
        name: 'PlayBeat Pro',
        description: null,
        isRecurring: true,
        isArchived: false,
        organizationId: 'org-uuid-1111',
        createdAt: '2025-04-01T00:00:00Z',
        prices: [
          {
            id: 'price-uuid-0009',
            amountType: 'fixed',
            priceAmount: 1500,
            priceCurrency: 'USD',
            recurringInterval: 'month',
          },
        ],
        source: 'api.polar.sh/v1/products',
      });

      const init = polarFetchMock.mock.calls[0][1]!;
      expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer polar-test-token');
      expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
      const body = JSON.parse(String(init.body));
      expect(body).toEqual({
        organization_id: 'org-uuid-1111',
        name: 'PlayBeat Pro', // trimmed; whitespace-only description omitted
        recurring_interval: 'month',
        prices: [{ amount_type: 'fixed', price_amount: 1500, price_currency: 'usd' }],
      });
    });

    it('omits the description and recurring interval when not supplied', async () => {
      stubPolarFetch(async () => jsonResponse(201, { id: 'prod-new-88888', name: 'One-off report' }));

      await createPolarVerifiedProduct({
        organizationId: 'org-uuid-1111',
        name: 'One-off report',
        priceUsdCents: 2500,
      });

      const body = JSON.parse(String(polarFetchMock.mock.calls[0][1]!.body));
      expect(body.description).toBeUndefined();
      expect(body.recurring_interval).toBeUndefined();
    });

    it('maps Polar error payloads into thrown errors', async () => {
      stubPolarFetch(async () => jsonResponse(422, { detail: [{ msg: 'Organization does not exist.' }] }));

      await expect(
        createPolarVerifiedProduct({
          organizationId: 'org-uuid-1111',
          name: 'Valid Name',
          priceUsdCents: 500,
        }),
      ).rejects.toThrow('Organization does not exist.');
    });
  });

  describe('createPolarCheckoutSession', () => {
    beforeEach(() => {
      process.env.POLAR_ACCESS_TOKEN = 'polar-test-token';
    });

    it('rejects unsafe product ids before any network call', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        createPolarCheckoutSession({
          productId: '../../etc/passwd',
          successUrl: 'https://app.example/success',
        }),
      ).rejects.toThrow('Invalid verified Polar product ID.');
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('blocks checkout when the product is not confirmed on Polar', async () => {
      stubOverviewItems({ products: [productRaw] });

      await expect(
        createPolarCheckoutSession({
          productId: 'prod-unknown-77',
          successUrl: 'https://app.example/success',
        }),
      ).rejects.toThrow('Checkout blocked: product ID is not confirmed on Polar.');
      // Only the overview verification fan-out ran; no /checkouts POST.
      expect(polarUrls().some((u) => u.includes('/checkouts'))).toBe(false);
    });

    it('creates a checkout session composing success_url and optional customer_email', async () => {
      stubPolarFetch(async (url) => {
        if (url.includes('/products')) return jsonResponse(200, { items: [productRaw] });
        if (url.includes('/checkouts')) {
          return jsonResponse(201, {
            id: 'checkout-uuid-1',
            url: 'https://checkout.polar.sh/checkout-uuid-1',
            status: 'open',
          });
        }
        return jsonResponse(200, { items: [] });
      });

      const session = await createPolarCheckoutSession({
        productId: 'prod-uuid-1234',
        successUrl: 'https://app.example/checkout/success?plan=pro',
        customerEmail: '  buyer@example.com  ',
      });

      expect(session).toEqual({
        id: 'checkout-uuid-1',
        url: 'https://checkout.polar.sh/checkout-uuid-1',
        status: 'open',
      });

      const checkoutCall = polarFetchMock.mock.calls.find(([url]) => String(url).includes('/checkouts'))!;
      expect(checkoutCall[0]).toBe('https://api.polar.sh/v1/checkouts');
      const body = JSON.parse(String(checkoutCall[1]!.body));
      expect(body).toEqual({
        products: ['prod-uuid-1234'],
        success_url: 'https://app.example/checkout/success?plan=pro',
        customer_email: 'buyer@example.com', // trimmed
      });
    });

    it('omits customer_email when none is supplied and defaults the status', async () => {
      stubPolarFetch(async (url) => {
        if (url.includes('/products')) return jsonResponse(200, { items: [productRaw] });
        if (url.includes('/checkouts')) {
          return jsonResponse(201, { id: 'checkout-uuid-2', url: 'https://checkout.polar.sh/x' });
        }
        return jsonResponse(200, { items: [] });
      });

      const session = await createPolarCheckoutSession({
        productId: 'prod-uuid-1234',
        successUrl: 'https://app.example/success',
      });

      expect(session.status).toBe('open');
      expect(session.url).toBe('https://checkout.polar.sh/x');
      const checkoutCall = polarFetchMock.mock.calls.find(([url]) => String(url).includes('/checkouts'))!;
      const body = JSON.parse(String(checkoutCall[1]!.body));
      expect(body.customer_email).toBeUndefined();
      expect(body.success_url).toBe('https://app.example/success');
    });

    it('surfaces Polar checkout API failures as thrown errors', async () => {
      stubPolarFetch(async (url) => {
        if (url.includes('/checkouts')) {
          return jsonResponse(400, { error: 'success_url is not a valid URL.' });
        }
        if (url.includes('/products')) return jsonResponse(200, { items: [productRaw] });
        return jsonResponse(200, { items: [] });
      });

      await expect(
        createPolarCheckoutSession({ productId: 'prod-uuid-1234', successUrl: 'not-a-url' }),
      ).rejects.toThrow('success_url is not a valid URL.');
    });
  });
});

// ---------------------------------------------------------------------------
// server/ai.ts — NVIDIA insight/scoring/reply client (unit, fetch stubbed).
// ---------------------------------------------------------------------------

describe('AI insight & scoring client (server/ai.ts)', () => {
  beforeEach(() => {
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_MODEL;
  });

  it('degrades callNvidia to an exact 503 without NVIDIA_API_KEY', async () => {
    const ai = await importAiWithEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await ai.callNvidia([{ role: 'user', content: 'hello' }]);

    expect(result).toEqual({
      error: 'NVIDIA_API_KEY is not configured in Settings > Secrets.',
      statusCode: 503,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the configured model, system prompt and JSON mode to NVIDIA', async () => {
    const ai = await importAiWithEnv({
      NVIDIA_API_KEY: 'nvidia-test-key',
      NVIDIA_MODEL: 'playbeat-test-model',
    });
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        choices: [{ message: { content: '{"summary":"All clear."}' } }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const state = await loadDb();

    const result = await ai.generateExecutiveInsights(state);

    expect(result.report?.summary).toBe('All clear.');
    const [url, init] = (fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0];
    expect(String(url)).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer nvidia-test-key');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('playbeat-test-model'); // from NVIDIA_MODEL env
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('chief financial and growth intelligence engine');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContain(`$${state.wallet.usd.toFixed(2)}`);
    expect(body.response_format).toEqual({ type: 'json_object' }); // jsonMode
    expect(body.max_tokens).toBe(8192);
    expect(body.reasoning_budget).toBe(4096);
    expect(body.stream).toBe(false);
  });

  it('parses a fenced JSON executive report and normalizes recommendations', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    const report = {
      summary: 'Growth is accelerating.',
      leadQualityPct: 72,
      campaignRoiPct: 31,
      projectedGrowthPct: 12.5,
      recommendations: [
        { title: 'Double down', impact: 'high', module: 'Campaigns' },
        'not-an-object', // filtered out
        { impact: 'medium' }, // defaults for title/module
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          choices: [{ message: { content: '```json\n' + JSON.stringify(report) + '\n```' } }],
        }),
      ),
    );
    const state = await loadDb();

    const result = await ai.generateExecutiveInsights(state);

    expect(result.error).toBeUndefined();
    expect(result.report).toEqual({
      summary: 'Growth is accelerating.',
      leadQualityPct: 72,
      campaignRoiPct: 31,
      projectedGrowthPct: 12.5,
      recommendations: [
        { title: 'Double down', impact: 'high', module: 'Campaigns' },
        { title: 'Recommendation', impact: 'medium', module: 'CRM' },
      ],
      generatedAt: expect.any(String),
    });
  });

  it('maps NVIDIA API errors: 4xx status passthrough, 429/5xx to 502, unparsable to fallback', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    const state = await loadDb();

    const cases: Array<[unknown, number, number | undefined, string]> = [
      // 429 (rate limited) → translated to 502.
      [{ error: { message: 'rate limited' } }, 429, 502, 'rate limited'],
      // 5xx → translated to 502.
      [{ error: { message: 'model overloaded' } }, 500, 502, 'model overloaded'],
      // Other 4xx statuses pass through untouched.
      [{ error: { message: 'invalid request body' } }, 400, 400, 'invalid request body'],
    ];
    for (const [payload, status, statusCode, error] of cases) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(status, payload)),
      );
      expect(await ai.generateExecutiveInsights(state)).toEqual({ error, statusCode });
    }

    // Non-JSON error body → status-coded fallback message.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => brokenJsonResponse(503)),
    );
    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'NVIDIA API request failed (503).',
      statusCode: 502,
    });

    // Network-level rejection → 502 with the thrown message.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNRESET');
      }),
    );
    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'ECONNRESET',
      statusCode: 502,
    });
  });

  it('reports empty, refused, and truncated NVIDIA content as 502 errors', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

    const cases: Array<Record<string, unknown>> = [
      { choices: [{ message: { content: '', refusal: 'Cannot comply with that request.' } }] },
      { choices: [{ finish_reason: 'length', message: { content: '' } }] },
      { choices: [] },
      {},
    ];
    const expected = [
      'Cannot comply with that request.',
      'NVIDIA response exceeded its token budget.',
      'NVIDIA returned an empty response.',
      'NVIDIA returned an empty response.',
    ];
    for (const [payload, error] of cases.map((p, i) => [p, expected[i]] as const)) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(200, payload)),
      );
      const result = await ai.draftWhatsAppReply('Ada', 'Analytical Engines', []);
      expect(result).toEqual({ error, statusCode: 502 });
    }
  });

  it('returns an unparsable-report error when the model returns no JSON', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: 'no json here' } }] })),
    );
    const state = await loadDb();

    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'NVIDIA returned an unparsable executive report.',
      statusCode: 502,
    });
  });

  describe('scoreAndEnrichLead', () => {
    it('scores a lead and echoes its fields in the prompt', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      const fetchMock = vi.fn(async () =>
        jsonResponse(200, {
          choices: [
            {
              message: {
                content:
                  '{"score": 88, "rationale": "Strong buying signals", "nextAction": "Send pilot pricing"}',
              },
            },
          ],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await ai.scoreAndEnrichLead(leadFixture);

      expect(result).toEqual({
        score: 88,
        rationale: 'Strong buying signals',
        nextAction: 'Send pilot pricing',
      });
      const body = JSON.parse(
        String((fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0][1]!.body),
      );
      expect(body.messages[1].content).toContain(`Name: ${leadFixture.name}`);
      expect(body.messages[1].content).toContain(`Company: ${leadFixture.company}`);
      expect(body.messages[1].content).toContain(`Deal Value: $${leadFixture.dealValue}`);
      expect(body.messages[0].content).toContain('Return ONLY compact JSON');
    });

    it('clamps scores into 1-100 and falls back to the stored score on bad data', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

      const replyWith = async (content: string) => {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => jsonResponse(200, { choices: [{ message: { content } }] })),
        );
        return ai.scoreAndEnrichLead(leadFixture);
      };

      expect((await replyWith('{"score": 250, "rationale": "r", "nextAction": "a"}')).score).toBe(100);
      expect((await replyWith('{"score": 0.5, "rationale": "r", "nextAction": "a"}')).score).toBe(1);
      // Non-numeric score falls back to the lead's existing score.
      expect((await replyWith('{"score": "not-a-number", "rationale": "r", "nextAction": "a"}')).score).toBe(
        42,
      );
    });

    it('propagates API failures and unparsable scoring payloads', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(401, { error: { message: 'bad key' } })),
      );
      expect(await ai.scoreAndEnrichLead(leadFixture)).toEqual({ error: 'bad key', statusCode: 401 });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: 'totally not json' } }] })),
      );
      expect(await ai.scoreAndEnrichLead(leadFixture)).toEqual({
        error: 'AI lead scoring returned an unparsable response.',
        statusCode: 502,
      });
    });
  });

  describe('draftWhatsAppReply', () => {
    it('drafts a reply from the last six transcript messages', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      const fetchMock = vi.fn(async () =>
        jsonResponse(200, {
          choices: [{ message: { content: 'Sure, your pilot starts Monday at 9am.' } }],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const messages = Array.from({ length: 8 }, (_, i) => ({
        direction: i % 2 === 0 ? 'in' : 'out',
        text: `transcript-message-${i + 1}`,
      }));
      const result = await ai.draftWhatsAppReply('Ada Lovelace', 'Analytical Engines', messages);

      expect(result).toEqual({ reply: 'Sure, your pilot starts Monday at 9am.' });
      const prompt = JSON.parse(
        String((fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0][1]!.body),
      ).messages[1].content;
      expect(prompt).toContain(
        'Draft a crisp, professional WhatsApp Business reply to Ada Lovelace (Analytical Engines)',
      );
      // Only the last six messages make it into the transcript.
      for (let i = 3; i <= 8; i++) expect(prompt).toContain(`transcript-message-${i}`);
      expect(prompt).not.toContain('transcript-message-1');
      expect(prompt).not.toContain('transcript-message-2');
      // Inbound messages are attributed to the contact, outbound to the agent.
      expect(prompt).toContain('Ada Lovelace: transcript-message-3');
      expect(prompt).toContain('PlayBeat Agent: transcript-message-4');
    });

    it('propagates drafting failures', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(503, { error: { message: 'upstream down' } })),
      );

      expect(await ai.draftWhatsAppReply('Ada', 'Analytical Engines', [])).toEqual({
        error: 'upstream down',
        statusCode: 502,
      });
    });
  });
});

// ---------------------------------------------------------------------------
// server/routes/core.ts — /api/markets cached Coinbase feed + /api/reset.
// The Express app is a per-file singleton: the FIRST getExpressApp() call in
// this file wins, so no other describe above issues HTTP requests.
// ---------------------------------------------------------------------------

describe('Core routes (server/routes/core.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    // Keep the app on its unconfigured provider error paths.
    delete process.env.NVIDIA_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.POLAR_ACCESS_TOKEN;
    app = await getExpressApp();
  }, 30_000);

  it('GET /api/markets serves live Coinbase spot quotes with api.coinbase.com source', async () => {
    const spot: Record<string, string> = {
      BTC: '65000.25',
      ETH: '3400.5',
      XRP: '0.55',
      BNB: '610.75',
    };
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      const match = url.match(/\/v2\/prices\/([A-Z]+)-USD\/spot$/);
      if (!match) return jsonResponse(200, {});
      if (match[1] === 'SOL') throw new Error('spot feed unreachable'); // degrades to 0
      return jsonResponse(200, { data: { amount: spot[match[1]] } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const first = await request(app).get('/api/markets');

    expect(first.status).toBe(200);
    expect(first.body.source).toBe('api.coinbase.com');
    expect(first.body.quotes).toEqual({
      BTC: 65000.25,
      ETH: 3400.5,
      SOL: 0, // failed symbol stays at the 0 fallback
      XRP: 0.55,
      BNB: 610.75,
    });
    expect(first.body.at).toEqual(expect.any(Number));

    // One fan-out per symbol, hitting the exact Coinbase spot URL pattern.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    const urls = fetchMock.mock.calls.map((c) => String(c[0])).sort();
    expect(urls).toEqual([
      'https://api.coinbase.com/v2/prices/BNB-USD/spot',
      'https://api.coinbase.com/v2/prices/BTC-USD/spot',
      'https://api.coinbase.com/v2/prices/ETH-USD/spot',
      'https://api.coinbase.com/v2/prices/SOL-USD/spot',
      'https://api.coinbase.com/v2/prices/XRP-USD/spot',
    ]);

    // Immediate second request is served from the 25s cache — no refetch.
    const callsBeforeCacheHit = fetchMock.mock.calls.length;
    const second = await request(app).get('/api/markets');
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeCacheHit);
  }, 10_000);

  it('GET /api/markets refetches Coinbase once the 25s TTL expires', async () => {
    const first = await request(app).get('/api/markets');
    expect(first.status).toBe(200);
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      const match = url.match(/\/v2\/prices\/([A-Z]+)-USD\/spot$/);
      if (!match) return jsonResponse(200, {});
      return jsonResponse(200, { data: { amount: '1.23' } });
    });
    vi.stubGlobal('fetch', fetchMock);

    // The cache TTL check is `Date.now() - cachedMarkets.at < 25_000`; fake
    // only the clock (not the timers) so supertest keeps working.
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(first.body.at + 25_500);

    const third = await request(app).get('/api/markets');

    expect(third.status).toBe(200);
    expect(third.body.at).toBe(first.body.at + 25_500); // fresh timestamp from the faked clock
    expect(third.body.quotes).toEqual({ BTC: 1.23, ETH: 1.23, SOL: 1.23, XRP: 1.23, BNB: 1.23 });
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(nowSpy).toHaveBeenCalled();
  }, 10_000);

  it('GET /api/health probes the file-backed workspace adapter and reports ready', async () => {
    // Overlaps tests/server.test.ts, but re-exercised here because the
    // /api/health handler lives in routes/core.ts and this file must reach
    // its own core.ts statement-coverage target.
    const response = await request(app).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      ok: true,
      dbReady: true,
      storage: 'configured-workspace-adapter',
      mockMode: false,
      operatorAuth: false,
      timestamp: expect.any(String),
    });
  }, 10_000);

  it('GET /api/state merges the file-backed base with the unconfigured ecosystem feed', async () => {
    // GET /api/state is already asserted end-to-end in serverRoutes.test.ts;
    // included once here only because the handler's three statements live in
    // routes/core.ts and count toward this file's core.ts coverage target.
    const response = await request(app).get('/api/state');

    expect(response.status).toBe(200);
    expect(typeof response.body.wallet.usd).toBe('number');
    expect(Array.isArray(response.body.leads)).toBe(true);
    expect(typeof response.body.points.balance).toBe('number');
  }, 10_000);

  it('POST /api/reset restores the default workspace state', async () => {
    // NOTE: intentionally the LAST HTTP test in this file — resetDb()
    // rewrites the shared file-backed store to factory defaults, which would
    // disturb any stateful assertions made after it. (GET /api/state is
    // skipped here because tests/serverRoutes.test.ts already covers it.)
    const response = await request(app).post('/api/reset');

    expect(response.status).toBe(200);
    expect(response.body.wallet.usd).toBe(0);
    expect(response.body.points.balance).toBe(0);
    expect(Array.isArray(response.body.leads)).toBe(true);
    expect(Array.isArray(response.body.campaigns)).toBe(true);
    expect(response.body.waCounters).toEqual({ sent: 0, delivered: 0, replies: 0 });
  }, 10_000);
});
