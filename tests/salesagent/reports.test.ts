// tests/salesagent/reports.test.ts — daily sales report tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  createLead,
  issueQuote,
  scoreLead,
  seedLeadRow,
  remote,
  setupSalesAgentGlobalFetch,
  today,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- reports ---------------------------------------------------------------
  it('daily report markdown reflects stubbed CRM state (0 sales, 1 pending claim)', async () => {
    const { app, db } = await freshApp({ SENDER_CHANNEL: undefined });
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'cc'.repeat(32) });

    // a qualified lead with a short observation, an unevidenced qualified score, and a rejected payment
    const shortObs = await createLead(app, {}, { business: 'ShortObs Report Co', observation: 'too short' });
    await scoreLead(app, shortObs);
    seedLeadRow(db, 'PB-L-unevidenced', { score_detail: null });
    const rejectedQuote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 0 });
    remote.solid = { id: 'dd'.repeat(32), receipt: { result: 'OUT_OF_ENERGY' } };
    remote.events = { data: [] };
    await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: rejectedQuote.body.reference, txid: 'dd'.repeat(32) });

    const res = await request(app).get('/api/sales/report').set(auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/markdown');
    expect(res.text).toContain('# PLAYBEAT DIGITAL — DAILY SALES REPORT');
    expect(res.text).toContain('Confirmed sales | **0**');
    expect(res.text).toContain('1 awaiting finality ($1400.00)');
    // Pending claims are separately tracked, but a rejected attempt must not hide an open invoice.
    expect(res.text).toContain('invoiced-open $1400.00');
    expect(res.text).toContain('storefront HTTP 200 not recorded today');
    // problems board: missing observations, unevidenced scores, manual sending, rejected payment
    expect(res.text).toContain('lack a verified observation');
    expect(res.text).toContain('qualified score(s) have no evidence breakdown');
    expect(res.text).toContain('no automated sender channel');
    expect(res.text).toContain('1 payment(s) rejected (wrong amount/token/recipient)');
    expect(res.text).toContain('1 payment(s) rejected today');
  });

  it('report json honors the date query parameter and falls back to default targets on malformed env vars', async () => {
    const { app } = await freshApp({
      DAILY_SALES_TARGET: 'bogus',
      DAILY_REVENUE_TARGET: '',
      MONTHLY_REVENUE_TARGET: 'x',
      MONTHLY_TX_TARGET: 'also-bogus',
      DAILY_OUTREACH_CAP: 'nope',
    });
    const res = await request(app)
      .get('/api/sales/report')
      .set(auth)
      .query({ format: 'json', date: '2020-01-01' });
    expect(res.status).toBe(200);
    expect(res.body.day).toBe('2020-01-01');
    expect(res.body.tasks).toHaveLength(9);
    expect(res.body.metrics).toMatchObject({ confirmedSalesToday: 0, verifiedRevenueUsdt: 0, openQuotes: 0 });
    expect(res.body.targets.find((t: any) => t.name === 'Verified revenue today')).toMatchObject({
      actual: 0,
      target: 5000,
    });
    // malformed numeric env vars fall back to the coded defaults (3 / 5000 / 150000 / 90)
    const names = res.body.targets.map((t: any) => [t.name, t.target]);
    expect(names).toEqual([
      ['Confirmed sales today', 3],
      ['Verified revenue today', 5000],
      ['Month-to-date revenue', 150000],
      ['Month-to-date transactions', 90],
    ]);
    const todayRes = await request(app).get('/api/sales/report').set(auth).query({ format: 'json' });
    expect(todayRes.body.day).toBe(today());
    // empty CRM: 0 sales, 0 pending claims, all problems surfaced
    const problems = todayRes.body.tasks.find((t: any) => t.key === 'report');
    expect(problems).toMatchObject({ actual: 1, target: 1 });
  });

  it('morning-verified site check is reflected in the report task board', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/sales/cycle/morning').set(auth);
    const res = await request(app).get('/api/sales/report').set(auth).query({ format: 'json' });
    const catalogTask = res.body.tasks.find((t: any) => t.key === 'catalog_live');
    expect(catalogTask).toMatchObject({ actual: 1, level: 3 });
  });
});
