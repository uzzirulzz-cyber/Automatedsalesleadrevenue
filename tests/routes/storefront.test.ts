import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../server.ts';
import { ACCT, CF_TOKEN, installFetch, masterFetch } from './helpersA.ts';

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
