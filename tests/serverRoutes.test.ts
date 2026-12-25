import request from 'supertest';
import type { Express } from 'express';
import { beforeAll, describe, expect, it } from 'vitest';
import { getExpressApp } from '../server.ts';
import { loadDb, saveDb } from '../server/db.ts';

/**
 * End-to-end business route coverage against the file-backed workspace store.
 *
 * Hermetic by design: no provider credentials (Cloudflare / NVIDIA / Google /
 * Qatom / Meta) are configured in the test environment, so every external
 * integration degrades to its documented error path — exactly what these
 * tests assert. The Express app singleton is created once per file (vitest
 * isolates test files), and the total request count stays far below the
 * 300 req / 15 min /api rate-limit budget.
 */

const hasId = (items: Array<{ id: unknown }>, id: unknown): boolean => items.some((item) => item.id === id);

describe('Express business routes (file-backed workspace)', () => {
  let app: Express;

  beforeAll(async () => {
    // Keep credential-dependent routes on their unconfigured error paths.
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    app = await getExpressApp();
  }, 30_000);

  it('returns workspace state with wallet and leads', async () => {
    const response = await request(app).get('/api/state');

    expect(response.status).toBe(200);
    expect(typeof response.body.wallet.usd).toBe('number');
    expect(Array.isArray(response.body.leads)).toBe(true);
  }, 10_000);

  it('manages a lead through create, update, enrich, and delete', async () => {
    const created = await request(app).post('/api/leads').send({
      name: 'Ada Lovelace',
      company: 'Analytical Engines',
      email: 'ada@example.com',
      phone: '+15550001234',
      country: 'United Kingdom',
      industry: 'Technology',
    });
    expect(created.status).toBe(201);
    const leadId: number = created.body.lead.id;
    expect(typeof leadId).toBe('number');
    expect(hasId(created.body.state.leads, leadId)).toBe(true);

    const patched = await request(app).patch(`/api/leads/${leadId}`).send({ stage: 'Qualified' });
    expect(patched.status).toBe(200);
    expect(patched.body.leads.find((lead: any) => lead.id === leadId).stage).toBe('Qualified');

    const enriched = await request(app).post('/api/leads/enrich-all');
    expect(enriched.status).toBe(200);
    expect(enriched.body.updatedCount).toBe(0);
    expect(enriched.body.message).toContain('No provider verification performed');
    const beforeCheck = patched.body.leads.find((lead: any) => lead.id === leadId);
    const afterCheck = enriched.body.state.leads.find((lead: any) => lead.id === leadId);
    expect(afterCheck).toMatchObject({
      enriched: beforeCheck.enriched,
      whatsappVerified: beforeCheck.whatsappVerified,
      score: beforeCheck.score,
    });

    const deleted = await request(app).delete(`/api/leads/${leadId}`);
    expect(deleted.status).toBe(200);
    expect(hasId(deleted.body.leads, leadId)).toBe(false);
  }, 10_000);

  it('rejects invalid lead payloads and bad or missing lead ids', async () => {
    const badEmail = await request(app).post('/api/leads').send({ name: 'Ada', email: 'not-an-email' });
    expect(badEmail.status).toBe(400);
    expect(badEmail.body.error).toBe('email must be a valid email address.');

    const blankName = await request(app).post('/api/leads').send({ name: '   ', email: 'valid@example.com' });
    expect(blankName.status).toBe(400);
    expect(blankName.body.error).toBe('Lead name must be a non-empty string of at most 120 characters.');

    const nonNumericId = await request(app).patch('/api/leads/abc').send({ stage: 'Qualified' });
    expect(nonNumericId.status).toBe(400);
    expect(nonNumericId.body.error).toBe('Lead ID must be a positive integer.');

    const missingId = await request(app).patch('/api/leads/999999').send({ stage: 'Qualified' });
    expect(missingId.status).toBe(404);
    expect(missingId.body.error).toBe('Lead not found.');

    const zeroId = await request(app).delete('/api/leads/0');
    expect(zeroId.status).toBe(400);
    expect(zeroId.body.error).toBe('Lead ID must be a positive integer.');
  }, 10_000);

  it('creates and toggles campaigns, rejecting malformed ids', async () => {
    const created = await request(app).post('/api/campaigns').send({
      name: 'Route Test Campaign',
      industry: 'Fintech',
      region: 'EU',
    });
    expect(created.status).toBe(201);
    const campaign = (created.body.campaigns as Array<Record<string, any>>).find(
      (c) => c.name === 'Route Test Campaign',
    )!;
    expect(campaign).toBeTruthy();
    expect(campaign.status).toBe('Running');

    const toggled = await request(app).post(`/api/campaigns/${campaign.id}/toggle`).send();
    expect(toggled.status).toBe(200);
    expect(
      (toggled.body.campaigns as Array<Record<string, any>>).find((c) => c.id === campaign.id)?.status,
    ).toBe('Paused');

    const badToggle = await request(app).post('/api/campaigns/x/toggle').send();
    expect(badToggle.status).toBe(400);
    expect(badToggle.body.error).toBe('Campaign ID must be a positive integer.');
  }, 10_000);

  it('processes wallet deposits and rejects invalid kinds and amounts', async () => {
    const deposit = await request(app).post('/api/wallet/transaction').send({
      kind: 'deposit',
      amount: 100,
      destination: 'Treasury',
    });
    expect(deposit.status).toBe(200);
    expect(deposit.body.wallet.usd).toBeGreaterThanOrEqual(100);
    expect(deposit.body.txs[0].type).toBe('deposit');
    expect(deposit.body.txs[0].amount).toBe(100);

    const invalidKind = await request(app).post('/api/wallet/transaction').send({
      kind: 'steal',
      amount: 100,
      destination: 'Offshore',
    });
    expect(invalidKind.status).toBe(400);
    expect(invalidKind.body.error).toBe('Invalid transaction type.');

    const negativeAmount = await request(app)
      .post('/api/wallet/transaction')
      .send({ kind: 'deposit', amount: -5, destination: 'Treasury' });
    expect(negativeAmount.status).toBe(400);
    expect(negativeAmount.body.error).toBe('Amount must be at least 0.01 and no greater than 1,000,000,000.');
  }, 10_000);

  it('executes funded trades and rejects unsupported symbols', async () => {
    // Buying needs cash: fund the wallet first, then place a small BTC order.
    const deposit = await request(app).post('/api/wallet/transaction').send({
      kind: 'deposit',
      amount: 500,
      destination: 'Trading Desk',
    });
    expect(deposit.status).toBe(200);

    const buy = await request(app).post('/api/trade').send({
      side: 'buy',
      symbol: 'BTC',
      quantity: 0.01,
      unitPrice: 100,
    });
    expect(buy.status).toBe(200);
    expect(buy.body.wallet.assets.BTC).toBeGreaterThanOrEqual(0.01);

    const invalidSymbol = await request(app).post('/api/trade').send({
      side: 'buy',
      symbol: 'DOGE',
      quantity: 1,
      unitPrice: 1,
    });
    expect(invalidSymbol.status).toBe(400);
    expect(invalidSymbol.body.error).toBe('Invalid trade asset symbol.');
  }, 10_000);

  it('credits, redeems, and refuses to overspend points', async () => {
    const earned = await request(app).post('/api/points/action').send({
      action: 'earn',
      points: 50,
      reason: 'Verified sale',
    });
    expect(earned.status).toBe(200);
    const balanceAfterEarn: number = earned.body.points.balance;
    expect(balanceAfterEarn).toBeGreaterThanOrEqual(50);

    const redeemed = await request(app).post('/api/points/action').send({
      action: 'redeem',
      points: 20,
      rewardName: 'Route test reward',
    });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body.points.balance).toBe(balanceAfterEarn - 20);

    const overspend = await request(app).post('/api/points/action').send({
      action: 'redeem',
      points: 999999,
    });
    expect(overspend.status).toBe(400);
    expect(overspend.body.error).toMatch(/Insufficient points balance/);
  }, 10_000);

  it('sends WhatsApp messages to seeded conversations and validates chat ids', async () => {
    const seededChatId = 424242;
    const state = await loadDb();
    state.chats.push({
      id: seededChatId,
      from: '+15550001111',
      company: 'Route Test Co',
      phone: '+15550001111',
      country: 'US',
      avatarIndex: 0,
      unread: 1,
      msgs: [],
    });
    await saveDb(state);

    const sent = await request(app).post('/api/whatsapp/send').send({
      chatId: seededChatId,
      text: 'Hello from the route test',
    });
    expect(sent.status).toBe(200);
    const chat = (sent.body.chats as Array<Record<string, any>>).find((c) => c.id === seededChatId)!;
    expect(chat.msgs).toHaveLength(1);
    expect(sent.body.waCounters.sent).toBeGreaterThanOrEqual(1);

    const noConversation = await request(app).post('/api/whatsapp/send').send({
      chatId: 555001,
      text: 'Nobody home',
    });
    expect(noConversation.status).toBe(400);
    expect(noConversation.body.error).toBe('No verified WhatsApp conversation selected.');

    const active = await request(app).patch('/api/whatsapp/active').send({ chatId: seededChatId });
    expect(active.status).toBe(200);
    expect(active.body.activeChat).toBe(seededChatId);

    const zeroChat = await request(app).patch('/api/whatsapp/active').send({ chatId: 0 });
    expect(zeroChat.status).toBe(400);
    expect(zeroChat.body.error).toBe('chatId must be a positive integer.');

    const unknownChat = await request(app).patch('/api/whatsapp/active').send({ chatId: 999999 });
    expect(unknownChat.status).toBe(404);
    expect(unknownChat.body.error).toBe('Chat not found.');
  }, 10_000);

  it('toggles real automation rules and 404s on unknown keys', async () => {
    const unknown = await request(app).post('/api/automation/WRONGKEY/toggle');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('Automation rule not found.');

    const enabled = await request(app).post('/api/automation/leadscore/toggle');
    expect(enabled.status).toBe(200);
    const rule = (enabled.body.automationRules as Array<Record<string, any>>).find(
      (r) => r.key === 'leadscore',
    )!;
    expect(rule.enabled).toBe(true);

    // Toggle back to keep the default-state rule disabled for other tests.
    const disabled = await request(app).post('/api/automation/leadscore/toggle');
    expect(disabled.status).toBe(200);
  }, 10_000);

  it('marks all notifications as read', async () => {
    const response = await request(app).post('/api/notifications/read-all');
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body.notifications)).toBe(true);
  }, 10_000);

  it('enforces session revocation rules for active, remote, and unknown sessions', async () => {
    const state = await loadDb();
    state.sessions.push(
      {
        id: 'route-test-current',
        device: 'Primary Workstation',
        location: 'Local',
        ip: '127.0.0.1',
        lastActive: 'now',
        current: true,
      },
      {
        id: 'route-test-remote',
        device: 'Laptop',
        location: 'Remote',
        ip: '10.0.0.5',
        lastActive: 'now',
        current: false,
      },
    );
    await saveDb(state);

    const activeRevoke = await request(app).delete('/api/security/sessions/route-test-current');
    expect(activeRevoke.status).toBe(400);
    expect(activeRevoke.body.error).toBe('Cannot revoke active primary workstation session.');

    const remoteRevoke = await request(app).delete('/api/security/sessions/route-test-remote');
    expect(remoteRevoke.status).toBe(200);
    expect(hasId(remoteRevoke.body.sessions, 'route-test-remote')).toBe(false);

    const unknownRevoke = await request(app).delete('/api/security/sessions/route-test-unknown');
    expect(unknownRevoke.status).toBe(404);
    expect(unknownRevoke.body.error).toBe('Session not found.');
  }, 10_000);

  it('applies valid settings patches and rejects unsupported keys', async () => {
    const patched = await request(app).patch('/api/settings').send({ organization: 'Route Test Org' });
    expect(patched.status).toBe(200);
    expect(patched.body.settings.organization).toBe('Route Test Org');

    const invalid = await request(app).patch('/api/settings').send({ bogusKey: 'nope' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toBe('At least one supported setting is required.');
  }, 10_000);

  it('records qatom feedback and rejects malformed input', async () => {
    const recorded = await request(app).post('/api/qatom/feedback').send({
      message: 'Great service',
      rating: 5,
    });
    expect(recorded.status).toBe(201);
    expect(recorded.body.result.recorded).toBe(true);
    expect(recorded.body.result.rating).toBe(5);

    const shortMessage = await request(app).post('/api/qatom/feedback').send({ message: 'ab' });
    expect(shortMessage.status).toBe(400);
    expect(shortMessage.body.error).toBe('Invalid request.');
    expect(shortMessage.body.issues.some((i: { path: string }) => i.path === 'message')).toBe(true);

    const outOfRange = await request(app)
      .post('/api/qatom/feedback')
      .send({ message: 'Great service', rating: 9 });
    expect(outOfRange.status).toBe(400);
    expect(outOfRange.body.error).toBe('Invalid request.');
    expect(outOfRange.body.issues.some((i: { path: string }) => i.path === 'rating')).toBe(true);

    const fractionalString = await request(app)
      .post('/api/qatom/feedback')
      .send({ message: 'Great service', rating: '4.5' });
    expect(fractionalString.status).toBe(400);
    expect(fractionalString.body.error).toBe('Invalid request.');
    expect(fractionalString.body.issues.some((i: { path: string }) => i.path === 'rating')).toBe(true);
  }, 10_000);

  it('requires a configured Bearer token on qatom fulfilment endpoints', async () => {
    const noAuth = await request(app).post('/api/qatom/fulfil/service-quote').send({ sku: 'anything' });
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.error.code).toBe('unauthorized');

    const wrongBearer = await request(app)
      .post('/api/qatom/fulfil/service-quote')
      .set('Authorization', 'Bearer wrong')
      .send({ sku: 'anything' });
    expect(wrongBearer.status).toBe(401);
    expect(wrongBearer.body.error.code).toBe('unauthorized');
  }, 10_000);

  it('degrades AI insights to a 503 without the NVIDIA API key', async () => {
    const response = await request(app).post('/api/ai/insights');
    expect(response.status).toBe(503);
    expect(response.body.error).toMatch(/NVIDIA_API_KEY/);
  }, 10_000);

  it('reports unconfigured auth status and 500s on auth url without client id', async () => {
    const status = await request(app).get('/api/auth/status');
    expect(status.status).toBe(200);
    expect(status.body.configured).toBe(false);
    expect(status.body.connected).toBe(false);

    const url = await request(app).get('/api/auth/url');
    expect(url.status).toBe(500);
    expect(url.body.error).toBe('GOOGLE_CLIENT_ID is not configured in Settings > Secrets.');
  }, 10_000);

  it('rejects logout from a disallowed origin', async () => {
    const response = await request(app).post('/api/auth/logout').set('Origin', 'https://attacker.example');
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Forbidden origin');
  }, 10_000);
});
