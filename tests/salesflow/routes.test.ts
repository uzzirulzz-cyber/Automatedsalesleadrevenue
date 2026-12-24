// tests/salesflow/routes.test.ts — the complete operator path over HTTP, plus the
// approval/consent gates and the auth-exemption check.
import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getExpressApp } from '../../server.ts';

let counter = 0;
const nextSource = (label: string) => `${label}-${(counter += 1)}`;

async function capture(app: Express, overrides: Record<string, unknown> = {}) {
  const source = nextSource('flow');
  const response = await request(app)
    .post('/api/flow/leads/capture')
    .send({
      name: 'Rina Putra',
      company: `HTTP Studio ${source}`,
      email: `rina-${source}@example.test`,
      phone: '+6281234567890',
      country: 'Indonesia',
      industry: 'Logistics',
      website: `https://${source}.example.test`,
      notes: 'Requested a dispatch rebuild through the website form and shared fleet size.',
      source,
      utm: { source, medium: 'organic', campaign: 'q1-push' },
      consent: { status: 'granted', at: '2026-01-05T08:00:00.000Z', evidence: 'form-checkbox' },
      dealValue: 4000,
      currency: 'USD',
      ...overrides,
    });
  return { source, response };
}

async function quoteThroughSend(app: Express, dealId: number) {
  const created = await request(app)
    .post('/api/flow/quotes')
    .send({
      dealId,
      items: [{ label: 'Dispatch rebuild', qty: 1, unitPrice: 3600 }],
      validUntil: '2099-01-31',
      dueAt: '2099-01-20',
    });
  const quote = created.body.quote;
  const approved = await request(app)
    .post(`/api/flow/quotes/${quote.id}/approve`)
    .send({ approvalRef: 'HTTP-APPROVAL' });
  expect(approved.status).toBe(200);
  const sent = await request(app).post(`/api/flow/quotes/${quote.id}/send`).send({});
  expect(sent.status).toBe(200);
  return { quote: sent.body.quote, created, sent };
}

describe('salesflow HTTP workflow', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 60_000);

  beforeEach(() => {
    vi.stubEnv('OPERATOR_AUTH_MODE', 'off');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('runs lead → assignment → quote → checkout → payment with revenue counted once', async () => {
    const { source, response: captured } = await capture(app);
    expect(captured.status).toBe(201);
    expect(captured.body.outcome).toBe('created');
    expect(captured.body.dealId).toBeGreaterThan(0);
    expect(captured.body.signals.length).toBeGreaterThan(0);
    const { leadId, dealId } = captured.body;

    const rep = await request(app)
      .post('/api/flow/reps')
      .send({ id: `rep-${source}`, name: `Rep ${source}` });
    expect(rep.status).toBe(201);

    const assigned = await request(app)
      .post(`/api/flow/deals/${dealId}/assign`)
      .send({ repId: `rep-${source}` });
    expect(assigned.status).toBe(200);
    expect(assigned.body.deal.repId).toBe(`rep-${source}`);
    expect(assigned.body.deal.nextAction?.text).toMatch(/first touch/i);

    const queue = await request(app).get(`/api/flow/queue?repId=rep-${source}`);
    expect(queue.status).toBe(200);
    expect(queue.body.queue.counts.assignedLeads).toBe(1);
    expect(queue.body.queue.assignedLeads[0]).toMatchObject({
      dealId,
      leadId,
      stage: 'prospecting',
      owner: { name: `Rep ${source}` },
    });
    expect(queue.body.queue.assignedLeads[0].lastActivityAt).toBeTruthy();
    expect(queue.body.reps.some((row: { id: string }) => row.id === `rep-${source}`)).toBe(true);

    const { quote } = await quoteThroughSend(app, dealId);
    expect(quote.status).toBe('sent');

    const checkout = await request(app).post('/api/flow/checkout').send({ quoteId: quote.id });
    expect(checkout.status).toBe(201);
    expect(checkout.body.live).toBe(false);
    expect(checkout.body.currency).toBe('USD');

    const paymentBody = {
      dealId,
      quoteId: quote.id,
      amount: quote.total,
      currency: 'USD',
      provider: 'manual',
      externalId: `evt-${source}`,
      receivedAt: '2026-04-02T10:00:00.000Z',
    };
    const first = await request(app).post('/api/flow/payments').send(paymentBody);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ outcome: 'recorded', counted: true });
    expect(first.body.netCollected).toEqual({
      gross: quote.total,
      refunded: 0,
      net: quote.total,
      currency: 'USD',
    });

    // Replayed webhook delivery for the same provider event.
    const replay = await request(app).post('/api/flow/payments').send(paymentBody);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ outcome: 'duplicate', counted: false });
    expect(replay.body.note).toMatch(/revenue unchanged/i);

    const revenue = await request(app).get(`/api/flow/revenue?source=${source}`);
    expect(revenue.status).toBe(200);
    const bucket = revenue.body.perCurrency.find((row: { currency: string }) => row.currency === 'USD');
    expect(bucket).toMatchObject({
      pipelineValue: 0,
      closedWonValue: quote.total,
      collectedRevenue: quote.total,
      refunds: 0,
      netCollected: quote.total,
      paymentsCount: 1,
      dealsWon: 1,
    });
    const confirmed = revenue.body.funnel.find((row: { event: string }) => row.event === 'payment_confirmed');
    expect(confirmed.count).toBe(1);
    expect(revenue.body.conversion).toMatchObject({ leads: 1, deals: 1, won: 1, leadToWonPct: 100 });

    const refunded = await request(app)
      .post(`/api/flow/payments/${first.body.payment.id}/refund`)
      .send({ amount: 600, currency: 'USD', reason: 'phase 2 dropped', externalId: `evt-${source}-refund` });
    expect(refunded.status).toBe(200);
    expect(refunded.body.netCollected.net).toBe(quote.total - 600);

    const afterRefund = await request(app).get(`/api/flow/revenue?source=${source}`);
    const refundBucket = afterRefund.body.perCurrency.find(
      (row: { currency: string }) => row.currency === 'USD',
    );
    expect(refundBucket).toMatchObject({
      collectedRevenue: quote.total,
      refunds: 600,
      netCollected: quote.total - 600,
    });

    const detail = await request(app).get(`/api/flow/deals/${dealId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.deal.stage).toBe('closed_won');
    expect(detail.body.payments).toHaveLength(1);
    expect(detail.body.refunds).toHaveLength(1);
    expect(detail.body.netCollected.net).toBe(quote.total - 600);
    expect(detail.body.quotes[0].reference).toBe(quote.reference);

    const me = await request(app).get('/api/tenant/me');
    expect(me.status).toBe(200);
    expect(me.body.principal.orgSlug).toBe('default');
    // The legacy single-workspace document keeps serving the existing CRM screens.
    const legacyState = await request(app).get('/api/state');
    expect(legacyState.status).toBe(200);
    expect(Array.isArray(legacyState.body.leads)).toBe(true);
  });

  it('enforces the pricing-commitment approval gate', async () => {
    const { response } = await capture(app);
    const dealId = response.body.dealId;

    const created = await request(app)
      .post('/api/flow/quotes')
      .send({ dealId, items: [{ label: 'Portal build', qty: 1, unitPrice: 2400 }] });
    expect(created.status).toBe(201);
    expect(created.body.quote.status).toBe('pending_approval');

    const earlySend = await request(app).post(`/api/flow/quotes/${created.body.quote.id}/send`).send({});
    expect(earlySend.status).toBe(403);
    expect(earlySend.body.error).toMatch(/approval/i);

    const noRef = await request(app).post(`/api/flow/quotes/${created.body.quote.id}/approve`).send({});
    expect(noRef.status).toBe(403);

    const checkoutEarly = await request(app)
      .post('/api/flow/checkout')
      .send({ quoteId: created.body.quote.id });
    expect(checkoutEarly.status).toBe(409);

    const approved = await request(app)
      .post(`/api/flow/quotes/${created.body.quote.id}/approve`)
      .send({ approvalRef: 'PRICE-1', approvedBy: 'Owner' });
    expect(approved.status).toBe(200);

    const terms = await request(app).patch(`/api/flow/deals/${dealId}/terms`).send({ pipelineValue: 5000 });
    expect(terms.status).toBe(403);
    expect(terms.body.error).toMatch(/operator approval/i);
    const termsOk = await request(app)
      .patch(`/api/flow/deals/${dealId}/terms`)
      .send({ pipelineValue: 5000, approvalRef: 'TERMS-1' });
    expect(termsOk.status).toBe(200);

    const closeNoApproval = await request(app)
      .post(`/api/flow/deals/${dealId}/stage`)
      .send({ stage: 'closed_won' });
    expect(closeNoApproval.status).toBe(403);

    const revised = await request(app)
      .patch(`/api/flow/quotes/${created.body.quote.id}`)
      .send({ discountPct: 20 });
    expect(revised.status).toBe(200);
    expect(revised.body.quote.status).toBe('pending_approval');
  });

  it('gates outreach on approval and consent, and never transmits', async () => {
    const { response } = await capture(app);
    const { leadId, dealId } = response.body;

    const draft = await request(app).post('/api/flow/outreach/drafts').send({ leadId, kind: 'first' });
    expect(draft.status).toBe(201);
    expect(draft.body.draft.status).toBe('draft');
    expect(draft.body.draft.body).toMatch(/reply STOP/);

    const sentDirect = await request(app)
      .post(`/api/flow/outreach/drafts/${draft.body.draft.id}/mark-sent`)
      .send({});
    expect(sentDirect.status).toBe(403);
    const approveNoRef = await request(app)
      .post(`/api/flow/outreach/drafts/${draft.body.draft.id}/approve`)
      .send({});
    expect(approveNoRef.status).toBe(403);

    const approved = await request(app)
      .post(`/api/flow/outreach/drafts/${draft.body.draft.id}/approve`)
      .send({ approvalRef: 'OUT-1' });
    expect(approved.status).toBe(200);
    const sent = await request(app)
      .post(`/api/flow/outreach/drafts/${draft.body.draft.id}/mark-sent`)
      .send({});
    expect(sent.status).toBe(200);
    expect(sent.body.note).toMatch(/recorded only/i);
    expect(sent.body.draft.status).toBe('sent');

    const optedOut = await request(app)
      .post(`/api/flow/leads/${leadId}/opt-out`)
      .send({ reason: 'replied STOP' });
    expect(optedOut.status).toBe(200);
    const blocked = await request(app).post('/api/flow/outreach/drafts').send({ leadId, kind: 'first' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/opted out/i);

    const queue = await request(app).get(`/api/flow/queue?repId=rep-${dealId}`);
    expect(queue.status).toBe(200);
  });

  it('rejects unknown drafts and leads with 404', async () => {
    expect((await request(app).post('/api/flow/outreach/drafts').send({ leadId: 999999 })).status).toBe(404);
    expect((await request(app).post('/api/flow/leads/999999/opt-out').send({})).status).toBe(404);
    expect((await request(app).post('/api/flow/leads/999999/score').send({})).status).toBe(404);
    expect((await request(app).get('/api/flow/deals/999999')).status).toBe(404);
    expect((await request(app).post('/api/flow/checkout').send({ quoteId: 999999 })).status).toBe(404);
    expect((await request(app).post('/api/flow/deals/999999/assign').send({ repId: 'x' })).status).toBe(404);
    expect((await request(app).post('/api/flow/reps').send({})).status).toBe(400);
  });

  it('rescores leads with explainable signals', async () => {
    const { response } = await capture(app, { source: nextSource('scored') });
    const scored = await request(app)
      .post(`/api/flow/leads/${response.body.leadId}/score?applyStage=true`)
      .send({});

    expect(scored.status).toBe(200);
    expect(scored.body.method).toBe('flow-rules-v1');
    expect(scored.body.signals.every((row: { reason: string }) => row.reason.length > 0)).toBe(true);
    expect(scored.body.total).toBe(
      scored.body.signals.reduce((sum: number, row: { points: number }) => sum + row.points, 0),
    );
  });

  it('stores only aggregate funnel analytics and reports dropped keys', async () => {
    const accepted = await request(app)
      .post('/api/flow/analytics/events')
      .send({ event: 'lead_submitted', source: 'website-form', campaign: 'q1', currency: 'USD', value: 100 });
    expect(accepted.status).toBe(201);
    expect(accepted.body.droppedKeys).toEqual([]);

    const leaky = await request(app).post('/api/flow/analytics/events').send({
      event: 'lead_submitted',
      email: 'rina@example.test',
      name: 'Rina',
      notes: 'private',
      leadId: 4,
    });
    expect(leaky.status).toBe(201);
    expect(leaky.body.droppedKeys).toEqual(['email', 'name', 'notes', 'leadId']);

    const rejected = await request(app).post('/api/flow/analytics/events').send({ event: 'purchase_made' });
    expect(rejected.status).toBe(400);
    expect(rejected.body.droppedKeys).toEqual([]);

    const dealId = (await capture(app)).response.body.dealId;
    expect(dealId).toBeGreaterThan(0);
  });

  it('keeps ad reporting separate and ads disabled', async () => {
    const config = await request(app)
      .patch('/api/flow/ad-revenue/config')
      .send({
        adsense: { publisherId: 'pub-999', earningsSource: 'manual', reportDelayDays: 120 },
        googleAds: { customerId: '111-222-3333', hasPaidCampaigns: true, spendSource: 'api' },
        placement: { publicPageAllowlist: ['/blog', 42, 'bad'] },
      });
    expect(config.status).toBe(200);
    expect(config.body.adsDisabled).toBe(true);
    expect(config.body.config.adsense.enabled).toBe(false);
    expect(config.body.config.googleAds.enabled).toBe(false);
    expect(config.body.config.adsense.reportDelayDays).toBe(90);
    expect(config.body.config.placement.publicPageAllowlist).toEqual(['/blog']);

    const earning = await request(app).post('/api/flow/ad-revenue/adsense').send({
      day: '2026-04-01',
      revenue: 42.5,
      currency: 'USD',
      impressions: 1200,
      clicks: 12,
      source: 'api',
    });
    expect(earning.status).toBe(201);
    const repeat = await request(app)
      .post('/api/flow/ad-revenue/adsense')
      .send({ day: '2026-04-01', revenue: 45, source: 'api' });
    expect(repeat.status).toBe(200);
    expect(repeat.body.replaced).toBe(true);

    const spend = await request(app)
      .post('/api/flow/ad-revenue/spend')
      .send({ day: '2026-04-01', spend: 300, currency: 'USD', campaign: 'brand', source: 'api' });
    expect(spend.status).toBe(201);

    const list = await request(app).get('/api/flow/ad-revenue');
    expect(list.status).toBe(200);
    expect(list.body.adsenseEarnings.some((row: { revenue: number }) => row.revenue === 45)).toBe(true);
    expect(list.body.adSpend).toHaveLength(1);
    expect(list.body.note).toMatch(/separately/i);

    expect(
      (await request(app).post('/api/flow/ad-revenue/adsense').send({ day: 'bad', revenue: 1 })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/flow/ad-revenue/adsense').send({ day: '2026-04-02', revenue: -1 }))
        .status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/flow/ad-revenue/spend').send({ day: 'nope', spend: 1 })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/flow/ad-revenue/spend').send({ day: '2026-04-02', spend: -5 })).status,
    ).toBe(400);
  });

  it('gates authorized imports on recorded consent', async () => {
    const source = nextSource('import');
    const result = await request(app)
      .post('/api/flow/leads/import')
      .send({
        source,
        requireConsent: true,
        items: [
          {
            company: 'Consented Ltd',
            email: 'a@consented.example',
            consent: { status: 'granted', evidence: 'signup' },
          },
          { company: 'Silent Ltd', email: 'b@silent.example' },
          {
            company: 'Consented Ltd',
            email: 'a@consented.example',
            consent: { status: 'granted', evidence: 'signup' },
          },
          'nope',
        ],
      });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ created: 1, duplicates: 1 });
    expect(result.body.rejected).toHaveLength(2);
    expect((await request(app).post('/api/flow/leads/import').send({ items: [] })).status).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/flow/leads/import')
          .send({ items: new Array(501).fill({ company: 'x' }) })
      ).status,
    ).toBe(400);
  });

  it('expires due quotes and reports agent availability without D1', async () => {
    const { response } = await capture(app);
    const created = await request(app)
      .post('/api/flow/quotes')
      .send({
        dealId: response.body.dealId,
        items: [{ label: 'Audit', qty: 1, unitPrice: 900 }],
        validUntil: '2020-01-01',
      });
    await request(app)
      .post(`/api/flow/quotes/${created.body.quote.id}/approve`)
      .send({ approvalRef: 'EXP-1' });
    await request(app).post(`/api/flow/quotes/${created.body.quote.id}/send`).send({});

    const expired = await request(app).post('/api/flow/quotes/expire-check').send({});
    expect(expired.status).toBe(200);
    expect(expired.body.expired).toContain(created.body.quote.reference);

    const report = await request(app).get('/api/flow/agent-report');
    expect(report.status).toBe(200);
    expect(['ok', 'unavailable']).toContain(report.body.status);
    if (report.body.status === 'unavailable') {
      expect(report.body.fallback).toMatch(/\/api\/flow\/revenue/);
    }
  });

  it('seeds labelled synthetic demo data', async () => {
    const seeded = await request(app).post('/api/flow/demo/seed').send({ reps: 1, leadsPerRep: 2 });
    expect(seeded.status).toBe(200);
    expect(seeded.body).toMatchObject({ leads: 2, quotes: 1, payments: 1 });
    expect(seeded.body.note).toMatch(/demo:true/);

    const reps = await request(app).get('/api/flow/reps');
    expect(reps.body.reps.some((row: { demo: boolean }) => row.demo)).toBe(true);
  });

  it('does not inherit the /api/sales operator-auth exemption', async () => {
    vi.stubEnv('OPERATOR_AUTH_MODE', 'required');

    const unauthenticated = await request(app).post('/api/flow/leads/capture').send({ company: 'Locked Co' });
    expect(unauthenticated.status).toBe(401);

    // Tenant-scoped reads need identity too: they return org data.
    const reads = await request(app).get('/api/flow/reps');
    expect(reads.status).toBe(401);
  });
});
