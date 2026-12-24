import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createPolarCheckoutSession,
  createPolarVerifiedProduct,
  getPolarVerifiedOverview,
} from '../../server/polar.ts';
import {
  brokenJsonResponse,
  jsonResponse,
  orgRaw,
  polarFetchMock,
  polarUrls,
  productRaw,
  setupEnvLifecycle,
  stubOverviewItems,
  stubPolarFetch,
} from './helpers.ts';

setupEnvLifecycle();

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
