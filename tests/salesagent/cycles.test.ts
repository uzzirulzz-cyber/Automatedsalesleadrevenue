// tests/salesagent/cycles.test.ts — morning/evening sales cycle tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  createLead,
  issueQuote,
  remote,
  setupSalesAgentGlobalFetch,
  today,
  fetchCalls,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- cycles ---------------------------------------------------------------
  it('morning cycle records a failing or unreachable storefront check', async () => {
    const { app: appA, db: dbA } = await freshApp();
    remote.site = 'fail';
    const fail = await request(appA).post('/api/sales/cycle/morning').set(auth);
    expect(fail.status).toBe(200);
    expect(fail.body.site).toBe(503);
    expect(
      [...dbA.events.values()].some(
        (e) => e.type === 'site_check' && e.detail === 'HTTP 503' && e.confirm_level === 1,
      ),
    ).toBe(true);

    const { app: appB, db: dbB } = await freshApp();
    remote.site = 'throw';
    const down = await request(appB).post('/api/sales/cycle/morning').set(auth);
    expect(down.status).toBe(200);
    expect(down.body.site).toBe(0);
    expect(
      [...dbB.events.values()].some((e) => e.type === 'site_check' && String(e.detail).startsWith('FAILED')),
    ).toBe(true);
  });

  it('evening cycle re-checks pending payments, persists the report, and skips email without a sender key', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'bb'.repeat(32) });

    const res = await request(app).post('/api/sales/cycle/evening').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.day).toBe(today());
    expect(res.body.tasks).toHaveLength(9);
    expect(res.body.targets).toHaveLength(4);
    expect(res.body.targets.find((t: any) => t.name === 'Confirmed sales today')).toMatchObject({
      actual: 0,
      target: 3,
    });
    const report = db.reports.get(today())!;
    expect(report).toBeTruthy();
    expect(report.markdown).toContain('DAILY SALES REPORT');
    expect(JSON.parse(report.json).day).toBe(today());
    expect(fetchCalls.some((u: string) => u.includes('api.resend.com'))).toBe(false); // no key -> no report email
  });

  it('evening cycle emails the owner report when a resend sender is fully configured', async () => {
    const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
    const res = await request(app).post('/api/sales/cycle/evening').set(auth);
    expect(res.status).toBe(200);
    expect(db.reports.get(today())).toBeTruthy();
    expect(fetchCalls.some((u: string) => u.includes('api.resend.com/emails'))).toBe(true);
  });
});
