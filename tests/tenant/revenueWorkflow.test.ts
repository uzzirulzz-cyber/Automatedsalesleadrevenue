// tests/tenant/revenueWorkflow.test.ts — the definition-of-done run: two organizations,
// the full lead→payment→refund flow, cross-tenant denial, RBAC and audit evidence,
// all through the real HTTP routes.
import { createHmac, randomBytes } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { listAudit } from '../../server/tenant/audit.ts';
import { setupTenantHttp, leadPayload } from './httpFixture';
let fixture: Awaited<ReturnType<typeof setupTenantHttp>>;
beforeAll(async () => {
  fixture = await setupTenantHttp();
}, 120_000);
describe('lead-to-payment workflow across two organizations', () => {
  let leadId = 0;
  let dealId = 0;
  let quoteId = 0;
  let paymentId = 0;

  it('captures an attributed lead, deduplicates it, and assigns a rep', async () => {
    const { tokens, bearer } = fixture;
    const rep = await bearer(tokens.alphaAdmin)
      .post('/api/flow/reps')
      .send({ id: 'rep-lena', name: 'Lena', region: 'APAC' });
    expect(rep.status).toBe(201);

    const captured = await bearer(tokens.alphaRep)
      .post('/api/flow/leads/capture')
      .send(leadPayload('rina@acmefreight.example'));
    expect(captured.status).toBe(201);
    expect(captured.body).toMatchObject({ outcome: 'created', score: { tier: 'hot' } });
    expect(captured.body.signals.length).toBeGreaterThan(0);
    leadId = captured.body.leadId;
    dealId = captured.body.dealId;
    expect(leadId).toBeGreaterThan(0);

    const duplicate = await bearer(tokens.alphaAdmin)
      .post('/api/flow/leads/capture')
      .send(
        leadPayload('rina@acmefreight.example', {
          source: 'purchased_list',
          utm: { campaign: 'bought-list' },
        }),
      );
    expect(duplicate.status).toBe(200);
    expect(duplicate.body).toMatchObject({ outcome: 'duplicate', firstTouchPreserved: true });

    const lead = await bearer(tokens.alphaManager).get(`/api/flow/deals/${dealId}`);
    expect(lead.body.lead).toMatchObject({ source: 'webinar', dedupeKey: 'email:rina@acmefreight.example' });
    expect(lead.body.lead.utm.campaign).toBe('q1-dispatch');

    const assigned = await bearer(tokens.alphaAdmin)
      .post(`/api/flow/deals/${dealId}/assign`)
      .send({ repId: 'rep-lena' });
    expect(assigned.status).toBe(200);
    expect(assigned.body.deal.repId).toBe('rep-lena');

    const queue = await bearer(tokens.alphaRep, 'default').get('/api/flow/queue?repId=rep-lena');
    expect(queue.body.queue.counts.assignedLeads).toBe(1);
    expect(queue.body.queue.assignedLeads[0]).toMatchObject({ dealId, stage: 'prospecting' });
  });

  it('requires approval before a pricing commitment is sent', async () => {
    const { db, tokens, bearer, alphaOrgId } = fixture;
    const created = await bearer(tokens.alphaRep)
      .post('/api/flow/quotes')
      .send({ dealId, items: [{ label: 'Dispatch rebuild', qty: 1, unitPrice: 3600 }], discountPct: 10 });
    expect(created.status).toBe(201);
    quoteId = created.body.quote.id;
    expect(created.body.quote).toMatchObject({
      status: 'pending_approval',
      currency: 'USD',
      subtotal: 3600,
      total: 3240,
    });

    const earlySend = await bearer(tokens.alphaRep).post(`/api/flow/quotes/${quoteId}/send`).send({});
    expect(earlySend.status).toBe(403);

    // A rep cannot approve their own pricing commitment.
    const selfApprove = await bearer(tokens.alphaRep)
      .post(`/api/flow/quotes/${quoteId}/approve`)
      .send({ approvalRef: 'X' });
    expect(selfApprove.status).toBe(403);
    const deniedAudit = await listAudit(db, alphaOrgId, { action: 'quote.approved' });
    expect(deniedAudit[0]).toMatchObject({ outcome: 'denied', actor_role: 'rep' });

    const approved = await bearer(tokens.alphaManager)
      .post(`/api/flow/quotes/${quoteId}/approve`)
      .send({ approvalRef: 'PRICE-2026-02-01', approvedBy: 'Manager' });
    expect(approved.status).toBe(200);

    const sent = await bearer(tokens.alphaRep).post(`/api/flow/quotes/${quoteId}/send`).send({});
    expect(sent.status).toBe(200);
    expect(sent.body.quote.status).toBe('sent');
  });

  it('processes a sandbox payment twice and records revenue exactly once', async () => {
    const { tokens, bearer } = fixture;
    const checkout = await bearer(tokens.alphaRep).post('/api/flow/checkout').send({ quoteId });
    expect(checkout.status).toBe(201);
    expect(checkout.body.live).toBe(false);

    const delivery = {
      dealId,
      quoteId,
      amount: 3240,
      currency: 'USD',
      provider: 'manual',
      demo: false,
      externalId: 'sandbox-ch-0001',
      receivedAt: '2026-02-10T09:00:00.000Z',
    };
    const first = await bearer(tokens.alphaFinance).post('/api/flow/payments').send(delivery);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ outcome: 'recorded', counted: true });
    expect(first.body.delivery.disposition).toBe('new');
    paymentId = first.body.payment.id;

    // Provider retry of the same event.
    const replay = await bearer(tokens.alphaFinance).post('/api/flow/payments').send(delivery);
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ outcome: 'duplicate', counted: false });
    expect(replay.body.delivery.attempts).toBe(2);
    expect(replay.body.netCollected.gross).toBe(3240);

    const revenue = await bearer(tokens.alphaManager).get('/api/flow/revenue?includeDemo=true');
    expect(revenue.status).toBe(200);
    const bucket = revenue.body.perCurrency.find((row: { currency: string }) => row.currency === 'USD');
    expect(bucket).toMatchObject({
      collectedRevenue: 3240,
      closedWonValue: 3240,
      pipelineValue: 0,
      refunds: 0,
      netCollected: 3240,
      paymentsCount: 1,
      dealsWon: 1,
    });

    // Production metrics are the same here because the delivery is real org data, and
    // synthetic rows would be dropped unless includeDemo=true.
    const production = await bearer(tokens.alphaManager).get('/api/flow/revenue');
    expect(production.body.perCurrency[0]).toMatchObject({ collectedRevenue: 3240, paymentsCount: 1 });
    expect(production.body.labels.demoIncluded).toBe(false);
    expect(production.body.labels.demoCounts.payments).toBe(0);

    const betaRevenue = await bearer(tokens.betaAdmin).get('/api/flow/revenue');
    expect(betaRevenue.body.perCurrency).toEqual([]);
    expect(betaRevenue.body.conversion).toMatchObject({ leads: 0, deals: 0, won: 0 });

    const betaQueue = await bearer(tokens.betaAdmin).get('/api/flow/queue');
    expect(betaQueue.body.queue.assignedLeads).toEqual([]);

    const crossOrgDeal = await bearer(tokens.betaAdmin).get(`/api/flow/deals/${dealId}`);
    expect(crossOrgDeal.status).toBe(404);
  });

  it('refunds and reconciles the dashboard inside the owning organization only', async () => {
    const { db, tokens, bearer, alphaOrgId } = fixture;
    const refund = await bearer(tokens.alphaFinance).post(`/api/flow/payments/${paymentId}/refund`).send({
      amount: 240,
      currency: 'USD',
      reason: 'phase 1 scope cut',
      externalId: 'sandbox-re-0001',
      refundedAt: '2026-02-12T09:00:00.000Z',
    });
    expect(refund.status).toBe(200);
    expect(refund.body).toMatchObject({ outcome: 'recorded', counted: true });
    expect(refund.body.netCollected).toEqual({ gross: 3240, refunded: 240, net: 3000, currency: 'USD' });

    const replayRefund = await bearer(tokens.alphaFinance)
      .post(`/api/flow/payments/${paymentId}/refund`)
      .send({
        amount: 240,
        currency: 'USD',
        externalId: 'sandbox-re-0001',
        refundedAt: '2026-02-12T09:00:00.000Z',
      });
    expect(replayRefund.body).toMatchObject({ outcome: 'duplicate', counted: false });

    const revenue = await bearer(tokens.alphaManager).get('/api/flow/revenue?includeDemo=true');
    const bucket = revenue.body.perCurrency.find((row: { currency: string }) => row.currency === 'USD');
    expect(bucket).toMatchObject({
      collectedRevenue: 3240,
      refunds: 240,
      netCollected: 3000,
      refundsCount: 1,
    });

    const deal = await bearer(tokens.alphaManager).get(`/api/flow/deals/${dealId}`);
    expect(deal.body.netCollected.net).toBe(3000);
    expect(deal.body.refunds).toHaveLength(1);

    // The other organization still sees nothing.
    const beta = await bearer(tokens.betaAdmin).get('/api/flow/revenue?includeDemo=true');
    expect(beta.body.perCurrency).toEqual([]);

    const audit = await listAudit(db, alphaOrgId, { limit: 200 });
    expect(audit.map((row) => row.action)).toEqual(
      expect.arrayContaining([
        'payment.recorded',
        'payment.replayed',
        'payment.refunded',
        'quote.approved',
        'quote.sent',
        'lead.captured',
        'lead.deduplicated',
      ]),
    );
  });

  it('exposes exports per organization and audits them', async () => {
    const { db, tokens, bearer, alphaOrgId } = fixture;
    const alphaExport = await bearer(tokens.alphaAdmin)
      .post('/api/tenant/exports/leads')
      .send({ format: 'csv' });
    expect(alphaExport.status).toBe(200);
    expect(alphaExport.text).toContain('Acme Freight');

    const betaExport = await bearer(tokens.betaAdmin)
      .post('/api/tenant/exports/leads')
      .send({ format: 'json' });
    expect(betaExport.status).toBe(200);
    expect(betaExport.body.rows).toEqual([]);

    const badKind = await bearer(tokens.alphaAdmin).post('/api/tenant/exports/nope').send({});
    expect(badKind.status).toBe(400);
    expect(badKind.body.supported).toContain('payments');

    const audit = await listAudit(db, alphaOrgId, { action: 'data.exported' });
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(audit[0].actor_role).toBe('admin');
  });

  it('applies role restrictions to tenant-scoped writes', async () => {
    const { tokens, bearer } = fixture;
    const viewerCapture = await bearer(tokens.alphaViewer)
      .post('/api/flow/leads/capture')
      .send(leadPayload('viewer@new.example'));
    expect(viewerCapture.status).toBe(403);

    const financeInvite = await bearer(tokens.alphaFinance)
      .post('/api/tenant/invitations')
      .send({ email: 'x@y.example', role: 'rep' });
    expect(financeInvite.status).toBe(403);

    const repTerms = await bearer(tokens.alphaRep)
      .patch(`/api/flow/deals/${dealId}/terms`)
      .send({ pipelineValue: 9000, approvalRef: 'nope' });
    expect(repTerms.status).toBe(403);

    const viewerAudit = await bearer(tokens.alphaViewer).get('/api/tenant/audit');
    expect(viewerAudit.status).toBe(403);

    const adminAudit = await bearer(tokens.alphaAdmin).get('/api/tenant/audit?limit=5');
    expect(adminAudit.status).toBe(200);
    expect(adminAudit.body.events.length).toBeLessThanOrEqual(5);
  });

  it('keeps synthetic analytics aggregate-only and reports dropped keys', async () => {
    const { db, tokens, bearer } = fixture;
    const posted = await bearer(tokens.alphaRep).post('/api/flow/analytics/events').send({
      event: 'quote_sent',
      source: 'webinar',
      campaign: 'q1-dispatch',
      currency: 'USD',
      value: 3240,
      email: 'rina@acmefreight.example',
    });
    expect(posted.status).toBe(201);
    expect(posted.body.droppedKeys).toEqual(['email']);

    const revenue = await bearer(tokens.alphaManager).get('/api/flow/revenue?includeDemo=true');
    const quoteSent = revenue.body.funnel.find((row: { event: string }) => row.event === 'quote_sent');
    expect(quoteSent.count).toBeGreaterThanOrEqual(2);

    const stored = (await db.prepare('SELECT COUNT(*) AS n FROM audit_events').first<{ n: number }>())!;
    expect(Number(stored.n)).toBeGreaterThan(0);
  });

  it('reports integration health including retry visibility', async () => {
    const { tokens, bearer } = fixture;
    const health = await bearer(tokens.alphaAdmin).get('/api/tenant/integrations');
    expect(health.status).toBe(200);
    expect(health.body.storage.dialect).toBe('sqlite');
    expect(health.body.storage.migrationsApplied).toBeGreaterThanOrEqual(4);
    expect(health.body.retries.providerEvents).toBeGreaterThanOrEqual(2);
    expect(health.body.retries.duplicateDeliveries).toBeGreaterThanOrEqual(2);
    const byKey = Object.fromEntries(health.body.integrations.map((row: { key: string }) => [row.key, row]));
    expect(byKey.adsense.status).toBe('unavailable');
    expect(byKey['google-ads'].status).toBe('unavailable');
    expect(byKey.cloudflare.status).toBe('unavailable');
    expect(byKey['tenant-store'].status).toBe('connected');
  });

  it('keeps ad configuration non-activating', async () => {
    const { tokens, bearer } = fixture;
    const patched = await bearer(tokens.alphaAdmin)
      .patch('/api/flow/ad-revenue/config')
      .send({
        adsense: { publisherId: 'pub-123', earningsSource: 'manual' },
        googleAds: { customerId: '123-456', hasPaidCampaigns: true, spendSource: 'manual' },
      });
    expect(patched.status).toBe(200);
    expect(patched.body.adsDisabled).toBe(true);
    expect(patched.body.config.adsense.enabled).toBe(false);

    const repPatch = await bearer(tokens.alphaRep)
      .patch('/api/flow/ad-revenue/config')
      .send({ adsense: { publisherId: 'pub-999' } });
    expect(repPatch.status).toBe(403);

    const earnings = await bearer(tokens.alphaFinance)
      .post('/api/flow/ad-revenue/adsense')
      .send({ day: '2026-02-01', revenue: 12.5, currency: 'USD' });
    expect(earnings.status).toBe(201);
    const spend = await bearer(tokens.alphaFinance)
      .post('/api/flow/ad-revenue/spend')
      .send({ day: '2026-02-01', spend: 90, currency: 'USD', campaign: 'q1' });
    expect(spend.status).toBe(201);

    const both = await bearer(tokens.alphaAdmin).get('/api/flow/ad-revenue');
    expect(both.body.adsenseEarnings[0].revenue).toBe(12.5);
    expect(both.body.adSpend[0].spend).toBe(90);

    const revenue = await bearer(tokens.alphaManager).get('/api/flow/revenue');
    expect(revenue.body.adsense.value).toBe(12.5);
    expect(revenue.body.adSpend.value).toBe(90);

    const beta = await bearer(tokens.betaAdmin).get('/api/flow/revenue');
    expect(beta.body.adsense.value).toBeNull();
    expect(beta.body.adSpend.value).toBeNull();
  });

  it('reports assignment rules and can auto-route a deal', async () => {
    const { tokens, bearer } = fixture;
    const rules = await bearer(tokens.alphaAdmin).get('/api/flow/assignment/rules');
    expect(rules.status).toBe(200);
    expect(rules.body.strategy).toBe('least-loaded-round-robin');
    expect(rules.body.repCap).toBeGreaterThan(0);
    expect(Array.isArray(rules.body.loads)).toBe(true);

    const lead = await bearer(tokens.alphaAdmin)
      .post('/api/flow/leads/capture')
      .send(leadPayload('auto-route@a.example', { source: 'referral' }));
    const assigned = await bearer(tokens.alphaAdmin)
      .post(`/api/flow/deals/${lead.body.dealId}/assign`)
      .send({ auto: true, repId: '' });
    expect(assigned.status).toBe(200);
    expect(assigned.body.mode).toBe('auto');
    expect(assigned.body.reason).toMatch(/least-loaded-round-robin|does not move owned deals/);
  });

  it('verifies provider webhook signatures on the HTTP surface', async () => {
    const { app, tokens, bearer } = fixture;
    const lead = await bearer(tokens.alphaAdmin)
      .post('/api/flow/leads/capture')
      .send(leadPayload('webhook-route@a.example', { source: 'partner', currency: 'USD' }));
    const quote = await bearer(tokens.alphaManager)
      .post('/api/flow/quotes')
      .send({ dealId: lead.body.dealId, items: [{ label: 'Integration sprint', qty: 1, unitPrice: 900 }] });
    await bearer(tokens.alphaManager)
      .post(`/api/flow/quotes/${quote.body.quote.id}/approve`)
      .send({ approvalRef: 'WH-1' });
    await bearer(tokens.alphaRep).post(`/api/flow/quotes/${quote.body.quote.id}/send`).send({});
    const checkout = await bearer(tokens.alphaRep)
      .post('/api/flow/checkout')
      .send({ quoteId: quote.body.quote.id });
    expect(checkout.status).toBe(201);

    const reference = quote.body.quote.reference;
    const event = {
      id: 'evt-http-1',
      type: 'order.paid',
      timestamp: '2026-05-01T00:00:00.000Z',
      data: { amount: 90000, currency: 'usd', metadata: { quote_reference: reference } },
    };
    const rawBody = JSON.stringify(event);
    const secret = randomBytes(32).toString('hex');
    const signature = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');

    vi.stubEnv('POLAR_WEBHOOK_SECRET', secret);
    try {
      const unsigned = await request(app).post('/api/flow/webhooks/polar').send(event);
      expect(unsigned.status).toBe(401);

      const paid = await request(app)
        .post('/api/flow/webhooks/polar')
        .set('Content-Type', 'application/json')
        .set('webhook-secret', signature)
        .send(rawBody);
      expect(paid.status).toBe(200);
      expect(paid.body).toMatchObject({ recorded: true, counted: true, status: 'confirmed' });

      const replay = await request(app)
        .post('/api/flow/webhooks/polar')
        .set('Content-Type', 'application/json')
        .set('webhook-secret', signature)
        .send(rawBody);
      expect(replay.body).toMatchObject({ recorded: false, counted: false });

      const revenue = await bearer(tokens.alphaManager).get('/api/flow/revenue?source=partner');
      const bucket = revenue.body.perCurrency.find((row: { currency: string }) => row.currency === 'USD');
      expect(bucket).toMatchObject({ collectedRevenue: 900, paymentsCount: 1, netCollected: 900 });

      const other = await bearer(tokens.betaAdmin).get('/api/flow/revenue');
      expect(other.body.perCurrency).toEqual([]);

      const health = await bearer(tokens.alphaAdmin).get('/api/tenant/integrations');
      expect(health.body.retries.providerEvents).toBeGreaterThanOrEqual(1);
    } finally {
      vi.unstubAllEnvs();
    }

    vi.stubEnv('POLAR_WEBHOOK_SECRET', '');
    try {
      const unconfigured = await request(app)
        .post('/api/flow/webhooks/polar')
        .set('Content-Type', 'application/json')
        .set('webhook-secret', signature)
        .send(rawBody);
      expect(unconfigured.status).toBe(503);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
