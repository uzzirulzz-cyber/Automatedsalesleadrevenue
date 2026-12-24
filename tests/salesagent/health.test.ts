// tests/salesagent/health.test.ts — health endpoint + auth guard tests.
import { describe, expect, it } from 'vitest';
import { freshApp, ADMIN_TOKEN, setupSalesAgentGlobalFetch } from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- health + auth -------------------------------------------------------
  it('health endpoint is public', async () => {
    const { app } = await freshApp();
    const res = await request(app).get('/api/sales/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(typeof res.body.ts).toBe('string');
    // first app bootstrap fetches the (stubbed, failing) remote catalog -> embedded fallback
    const { fetchCalls } = await import('./shared/index.ts');
    expect(fetchCalls.some((u: string) => u.includes('raw.githubusercontent.com'))).toBe(true);
  });

  it('rejects every protected route without a valid admin bearer token', async () => {
    const { app } = await freshApp();
    const protectedRoutes: Array<[string, string]> = [
      ['get', '/api/sales/leads'],
      ['post', '/api/sales/leads'],
      ['post', '/api/sales/leads/lead-1/score'],
      ['post', '/api/sales/leads/lead-1/verify-observation'],
      ['post', '/api/sales/leads/lead-1/opt-out'],
      ['get', '/api/sales/queue'],
      ['post', '/api/sales/outreach/out-1/approve'],
      ['post', '/api/sales/outreach/out-1/reject'],
      ['post', '/api/sales/outreach/out-1/mark-sent'],
      ['post', '/api/sales/replies'],
      ['post', '/api/sales/replies/rpl-1/handled'],
      ['post', '/api/sales/quotes'],
      ['post', '/api/sales/quotes/q-1/sent'],
      ['post', '/api/sales/payments'],
      ['get', '/api/sales/payments'],
      ['post', '/api/sales/sales/sale-1/delivery'],
      ['post', '/api/sales/cycle/morning'],
      ['post', '/api/sales/cycle/evening'],
      ['get', '/api/sales/report'],
      ['get', '/api/sales/catalog'],
    ];
    for (const [method, path] of protectedRoutes) {
      const res = await (request(app) as any)[method](path);
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'unauthorized' });
    }
  });

  it('rejects a wrong bearer token and a wrong-length token', async () => {
    const { app } = await freshApp();
    const sameLength = await request(app)
      .get('/api/sales/leads')
      .set('Authorization', `Bearer ${'x'.repeat(ADMIN_TOKEN.length)}`);
    const tooShort = await request(app).get('/api/sales/leads').set('Authorization', 'Bearer nope');
    const noBearer = await request(app).get('/api/sales/leads').set('Authorization', ADMIN_TOKEN);
    expect(sameLength.status).toBe(401);
    expect(tooShort.status).toBe(401);
    expect(noBearer.status).toBe(401);
  });
});
