import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../server.ts';
import { ACCT, CF_TOKEN, installFetch, masterFetch } from './helpersA.ts';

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
