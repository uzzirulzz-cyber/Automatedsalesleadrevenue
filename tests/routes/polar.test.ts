import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp, installFetch, masterFetch } from './helpersB.ts';

describe('Polar route module (server/routes/polar.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('GET /api/polar/overview degrades to the unconfigured shape and verifies when configured', async () => {
    const unconfigured = await request(app).get('/api/polar/overview');
    expect(unconfigured.status).toBe(200);
    expect(unconfigured.body.configured).toBe(false);
    expect(unconfigured.body.verifiedAt).toBeNull();
    expect(unconfigured.body.sourceEndpoint).toBe('https://api.polar.sh/v1');
    expect(unconfigured.body.organizations).toEqual([]);

    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');
    const configured = await request(app).get('/api/polar/overview');
    expect(configured.status).toBe(200);
    expect(configured.body.configured).toBe(true);
    expect(typeof configured.body.verifiedAt).toBe('string');
    expect(configured.body.organizations[0]).toMatchObject({
      id: 'org-uuid-1234',
      name: 'PlayBeat Digital',
      slug: 'playbeat-digital',
      currency: 'USD',
      source: 'api.polar.sh/v1/organizations',
    });
    expect(configured.body.products[0]).toMatchObject({
      id: 'prod-uuid-1234',
      name: 'PlayBeat Complete',
      isRecurring: false,
    });
    expect(configured.body.products[0].prices[0]).toMatchObject({
      amountType: 'fixed',
      priceAmount: 500,
      priceCurrency: 'USD',
      recurringInterval: null,
    });
    expect(configured.body.orders[0]).toMatchObject({
      id: 'ord-route-0001',
      amount: 500,
      customerEmail: 'buyer@example.org',
    });
  }, 10_000);

  it('POST /api/polar/products publishes a product (201) and rejects invalid names (400)', async () => {
    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');

    const created = await request(app).post('/api/polar/products').send({
      organizationId: 'org-uuid-1234',
      name: 'Route Layer Product',
      description: 'Created by the route test',
      priceUsdCents: 1500,
      recurringInterval: 'month',
    });

    expect(created.status).toBe(201);
    expect(created.body.product).toMatchObject({
      id: 'prod-route-5678',
      name: 'Route Layer Product',
      isRecurring: true,
      organizationId: 'org-uuid-1234',
      prices: [
        {
          id: 'price-route-1',
          amountType: 'fixed',
          priceAmount: 1500,
          priceCurrency: 'USD',
          recurringInterval: 'month',
        },
      ],
    });
    expect(created.body.overview.configured).toBe(true);

    const rejected = await request(app).post('/api/polar/products').send({
      organizationId: 'org-uuid-1234',
      name: 'ab',
      priceUsdCents: 1500,
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toBe('Product name must be 3-100 characters.');
  }, 10_000);

  it('POST /api/polar/checkout maps success (201), bad email / unconfirmed product / Polar errors to 400', async () => {
    vi.stubEnv('POLAR_ACCESS_TOKEN', 'polar-route-token');

    const badEmail = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'not-an-email' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error).toBe('Invalid request.');
    expect(
      badEmail.body.issues.some(
        (i: { path: string; message: string }) => i.path === 'customerEmail' && /email/i.test(i.message),
      ),
    ).toBe(true);

    const unconfirmed = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-unknown-9999' });
    expect(unconfirmed.status).toBe(400);
    expect(unconfirmed.body.error).toBe('Checkout blocked: product ID is not confirmed on Polar.');

    const created = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'buyer@example.org' });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({
      id: 'co-route-0001',
      url: 'https://checkout.polar.example/c/co-route-0001',
      status: 'open',
    });

    installFetch(masterFetch, (url) =>
      url.includes('/checkouts')
        ? { status: 422, body: { detail: [{ msg: 'Product unavailable in this region.' }] } }
        : undefined,
    );
    const polarError = await request(app)
      .post('/api/polar/checkout')
      .send({ productId: 'prod-uuid-1234', customerEmail: 'buyer@example.org' });
    expect(polarError.status).toBe(400);
    expect(polarError.body.error).toBe('Product unavailable in this region.');
  }, 10_000);
});
