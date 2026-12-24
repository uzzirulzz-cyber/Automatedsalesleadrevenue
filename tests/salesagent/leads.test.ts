// tests/salesagent/leads.test.ts — lead CRUD, scoring, verification, opt-out tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  QUALIFIED,
  scoreBody,
  createLead,
  scoreLead,
  setupSalesAgentGlobalFetch,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- leads ---------------------------------------------------------------
  it('upserts leads (single + array), skips business-less rows, rejects unknown skus', async () => {
    const { app, db } = await freshApp();
    const one = await request(app).post('/api/sales/leads').set(auth).send({
      business: 'Solo Co',
      primary_sku: 'PB-SVC-BW-CORP',
      id: 'PB-L-fixed',
      observation: 'Solo Co observation long enough for drafting later on.',
    });
    expect(one.status).toBe(200);
    expect(one.body.ids).toEqual(['PB-L-fixed']);
    const row = db.leads.get('PB-L-fixed')!;
    expect(row).toMatchObject({
      business: 'Solo Co',
      stage: 'Researched',
      do_not_contact: 0,
      primary_sku: 'PB-SVC-BW-CORP',
    });

    // re-upsert preserves created_at (COALESCE subquery)
    const firstCreated = row.created_at;
    await request(app).post('/api/sales/leads').set(auth).send({ id: 'PB-L-fixed', business: 'Solo Co v2' });
    expect(db.leads.get('PB-L-fixed')!.created_at).toBe(firstCreated);
    expect(db.leads.get('PB-L-fixed')!.business).toBe('Solo Co v2');

    const many = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send([
        { business: 'Array One' },
        { business: 'Array Two' },
        { not_business: true }, // skipped: no business
      ]);
    expect(many.status).toBe(200);
    expect(many.body.ids).toHaveLength(2);

    const badSku = await request(app)
      .post('/api/sales/leads')
      .set(auth)
      .send({ business: 'Bad Sku Co', primary_sku: 'NOPE' });
    expect(badSku.status).toBe(400);
    expect(badSku.body.error).toBe('unknown sku NOPE');
  });

  it('lists leads ordered by score descending', async () => {
    const { app } = await freshApp();
    const low = await createLead(
      app,
      {},
      { business: 'Low Co', observation: 'Low Co has a modest but real need documented here.' },
    );
    const high = await createLead(
      app,
      {},
      { business: 'High Co', observation: 'High Co has an urgent, well-documented need right now.' },
    );
    await scoreLead(app, high, scoreBody(30, 25, 25, 20)); // 100 -> Priority
    await scoreLead(app, low, scoreBody(10, 5, 5, 5)); // 25 -> Archive
    const res = await request(app).get('/api/sales/leads').set(auth);
    expect(res.status).toBe(200);
    expect(res.body[0].business).toBe('High Co');
    expect(res.body.map((l: any) => l.business)).toContain('Low Co');
  });

  it('scores a lead with full evidence into Priority and stores score details', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await request(app)
      .post(`/api/sales/leads/${leadId}/score`)
      .set(auth)
      .send(scoreBody(30, 25, 25, 20));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ total: 100, stage: 'Priority', warnings: [] });
    expect(res.body.detail.need).toEqual({ points: 30, evidence: 'https://example.com/need' });
    const row = db.leads.get(leadId)!;
    expect(row.score).toBe(100);
    expect(row.stage).toBe('Priority');
    expect(JSON.parse(row.score_detail).budget.points).toBe(25);
  });

  it('returns 404 when scoring an unknown lead', async () => {
    const { app } = await freshApp();
    const res = await request(app).post('/api/sales/leads/does-not-exist/score').set(auth).send(QUALIFIED);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not found' });
  });

  it('drops unevidenced points, caps authority without a named decision-maker, and buckets stages', async () => {
    const { app, db } = await freshApp();
    const noName = await createLead(
      app,
      {},
      {
        business: 'No Name Co',
        decision_name: undefined,
        observation: 'No Name Co needs a site rebuilt and documented properly.',
      },
    );
    const res = await request(app)
      .post(`/api/sales/leads/${noName}/score`)
      .set(auth)
      .send(scoreBody(30, 25, 25, 20));
    // authority 25 capped at 15 (no decision_name); evidence present so other points stand
    expect(res.body.total).toBe(90);
    expect(res.body.stage).toBe('Priority');
    expect(res.body.warnings.join(' ')).toMatch(/capped at 15/);

    // points without evidence URLs are dropped to zero with a warning
    const noEv = await createLead(
      app,
      {},
      { business: 'NoEv Co', observation: 'NoEv Co needs a documented site need recorded today.' },
    );
    const noEvRes = await request(app)
      .post(`/api/sales/leads/${noEv}/score`)
      .set(auth)
      .send({
        need: { points: 30 },
        authority: { points: 25 },
        budget: { points: 25, evidence: 'not-a-url' },
        timing: { points: 20, evidence: 'https://example.com/timing' },
      });
    expect(noEvRes.body.total).toBe(20); // only the evidenced timing points survive
    expect(noEvRes.body.stage).toBe('Archive');
    expect(noEvRes.body.warnings.join(' ')).toMatch(/no evidence URL/);
    expect(noEvRes.body.detail.need.points).toBe(0);

    const mid = await createLead(
      app,
      {},
      { business: 'Mid Co', observation: 'Mid Co needs a modest site with documented demand.' },
    );
    const midRes = await request(app)
      .post(`/api/sales/leads/${mid}/score`)
      .set(auth)
      .send(scoreBody(20, 10, 10, 10));
    expect(midRes.body.total).toBe(50);
    expect(midRes.body.stage).toBe('Nurture');

    const cold = await createLead(
      app,
      {},
      { business: 'Cold Co', observation: 'Cold Co has a small need documented today.' },
    );
    const coldRes = await request(app)
      .post(`/api/sales/leads/${cold}/score`)
      .set(auth)
      .send(scoreBody(5, 5, 5, 5));
    expect(coldRes.body.total).toBe(20);
    expect(coldRes.body.stage).toBe('Archive');
    expect(db.leads.get(cold)!.stage).toBe('Archive');

    // clamping: negative to 0, over-max to max
    const clamp = await createLead(
      app,
      {},
      { business: 'Clamp Co', observation: 'Clamp Co has an edge-case scoring need documented.' },
    );
    const clampRes = await request(app)
      .post(`/api/sales/leads/${clamp}/score`)
      .set(auth)
      .send(scoreBody(-5, 999, 0, 0));
    expect(clampRes.body.total).toBe(25); // need 0, authority capped to 25 (has decision_name), budget 0, timing 0
    expect(clampRes.body.detail.need.points).toBe(0);
    expect(clampRes.body.detail.authority.points).toBe(25);
  });

  it('verifies an observation at owner level', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await request(app).post(`/api/sales/leads/${leadId}/verify-observation`).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(db.leads.get(leadId)!.observation_verified).toBe(1);
  });

  it('opts a lead out: archives it and rejects its pending outreach', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    db.outreach.set('OUT-1', {
      id: 'OUT-1',
      lead_id: leadId,
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'draft',
      confirm_level: 0,
      provider_ref: null,
      error: null,
      created_at: new Date().toISOString(),
      approved_at: null,
      sent_at: null,
    });
    const res = await request(app).post(`/api/sales/leads/${leadId}/opt-out`).set(auth);
    expect(res.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ do_not_contact: 1, stage: 'Archive' });
    expect(db.outreach.get('OUT-1')!.status).toBe('rejected');
  });
});
