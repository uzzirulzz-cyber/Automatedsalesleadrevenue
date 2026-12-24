// tests/salesagent/catalog.test.ts — catalog serving + remote catalog load tests.
import { describe, expect, it, vi } from 'vitest';
import {
  freshApp,
  auth,
  remote,
  issueQuote,
  setupSalesAgentGlobalFetch,
  fetchCalls,
} from './shared/index.ts';
import express from 'express';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- catalog ---------------------------------------------------------------
  it('serves the embedded fallback catalog when the remote catalog fetch fails', async () => {
    const { app } = await freshApp();
    const res = await request(app).get('/api/sales/catalog').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(4);
    expect(res.body[0]).toMatchObject({ sku: 'PB-SVC-BW-CORP', tier: 'Basic', price: 1400, floor: 850 });
    // catalog fetch happens on first request in this isolated test module
    expect(fetchCalls.some((u: string) => u.includes('raw.githubusercontent.com'))).toBe(true);
  });

  it('loads a remote catalog when the fetch succeeds and rejects null-priced skus at quote time', async () => {
    remote.catalog = 'ok';
    // reset module cache so the remote catalog load is re-executed
    vi.resetModules();
    const mod = await import('../../server/salesagent.ts');
    const db = new (await import('./shared/index.ts')).FakeD1();
    const env = (await import('./shared/index.ts')).makeEnv(db);
    const app = express();
    app.use(express.json());
    await mod.initSalesAgentTables(env);
    await mod.registerSalesAgentRoutes(app, env);

    const catalog = await request(app).get('/api/sales/catalog').set(auth);
    expect(catalog.status).toBe(200);
    expect(catalog.body[0]).toMatchObject({ sku: 'PB-REMOTE-SKU', price: 900, floor: 500 });

    const lead = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send({ business: 'Remote Co', primary_sku: 'PB-REMOTE-SKU' });
    expect(lead.status).toBe(200);
    const ok = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-SKU', discount_pct: 10 });
    expect(ok.status).toBe(200);
    expect(ok.body.price_usd).toBe(810);
    const nullPrice = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-FREE' });
    expect(nullPrice.status).toBe(422);
    expect(nullPrice.body.error).toBe('unknown sku');

    // a tier absent from DISCOUNT_LIMIT gets limit 0: any discount breaches without an override
    const customTier = await issueQuote(app, lead.body.ids[0], { sku: 'PB-REMOTE-CUSTOM', discount_pct: 1 });
    expect(customTier.status).toBe(422);
    expect(customTier.body.breaches).toEqual(['discount 1% exceeds Custom limit 0%']);
  });
});
