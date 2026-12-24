// tests/salesflow/webhooks.test.ts — signed provider webhook ingestion: signature
// verification, organization attribution, replay, out-of-order and refund handling.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, closeRelationalDatabases, openSqliteDatabase } from '../../server/db/relational.ts';
import { bootstrapTenantFoundation, createOrg } from '../../server/tenant/identity.ts';
import { ensureTenantState, loadTenantState } from '../../server/tenant/store.ts';
import { flow } from '../../server/salesflow/state.ts';
import { saveTenantState } from '../../server/tenant/store.ts';
import { listAudit } from '../../server/tenant/audit.ts';
import { bindCheckout, handlePolarWebhook, resolveBinding } from '../../server/salesflow/webhooks.ts';
import { seedLead, sentQuote } from './helpers.ts';

const SECRET = 'test-polar-webhook-secret';

async function fixture() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playbeat-hook-')), 'crm.sqlite');
  const db = openSqliteDatabase(file);
  await applyMigrations(db);
  const boot = await bootstrapTenantFoundation(db, { ownerEmail: 'owner@a.example' });
  const beta = await createOrg(db, { name: 'Beta', slug: 'beta' });
  await ensureTenantState(db, boot.orgId);
  await ensureTenantState(db, beta.id);

  // Build an accepted quote inside organization A and persist it to the tenant document.
  const state = await loadTenantState(db, boot.orgId);
  const lead = seedLead(state, { company: 'Hook Freight' });
  const quote = sentQuote(state, lead.deal.id, { total: 1800 });
  await saveTenantState(db, boot.orgId, state);
  await bindCheckout(db, {
    provider: 'polar',
    reference: quote.reference,
    orgId: boot.orgId,
    dealId: lead.deal.id,
    quoteId: quote.id,
    amount: quote.total,
    currency: quote.currency,
  });
  return { db, orgId: boot.orgId, otherOrgId: beta.id, quote, deal: lead.deal };
}

function deliver(body: unknown) {
  const rawBody = JSON.stringify(body);
  return {
    body,
    rawBody,
    signature: crypto.createHmac('sha256', SECRET).update(rawBody, 'utf8').digest('hex'),
  };
}

function polarEvent(overrides: Record<string, unknown> = {}) {
  return {
    id: 'evt-777',
    type: 'order.paid',
    timestamp: '2026-04-01T10:00:00.000Z',
    data: {
      id: 'ord_1',
      amount: 180000,
      currency: 'usd',
      created_at: '2026-04-01T10:00:00.000Z',
      metadata: { quote_reference: 'PF-PLACEHOLDER' },
    },
    ...overrides,
  };
}

afterEach(() => {
  closeRelationalDatabases();
});

describe('polar webhook ingestion', () => {
  it('binds a checkout reference to its organization only', async () => {
    const { db, orgId, otherOrgId, quote } = await fixture();

    expect((await resolveBinding(db, 'polar', quote.reference))?.orgId).toBe(orgId);
    expect(await resolveBinding(db, 'polar', 'PF-nope')).toBeNull();
    expect(flow(await loadTenantState(db, otherOrgId)).flowPayments).toEqual([]);
  });

  it('rejects deliveries without a configured secret or a valid signature', async () => {
    const { db, quote } = await fixture();
    const event = polarEvent({
      data: { amount: 180000, currency: 'usd', metadata: { quote_reference: quote.reference } },
    });

    const noSecret = await handlePolarWebhook(db, {}, deliver(event));
    expect(noSecret.status).toBe(503);
    expect(String(noSecret.body.error)).toMatch(/not configured/);

    const missingHeader = { body: event, rawBody: JSON.stringify(event), signature: null };
    expect((await handlePolarWebhook(db, { POLAR_WEBHOOK_SECRET: SECRET }, missingHeader)).status).toBe(401);

    const tampered = { body: event, rawBody: JSON.stringify(event), signature: 'deadbeef' };
    expect((await handlePolarWebhook(db, { POLAR_WEBHOOK_SECRET: SECRET }, tampered)).status).toBe(401);
  });

  it('records a confirmed payment in the owning organization exactly once', async () => {
    const { db, orgId, quote, deal } = await fixture();
    const env = { POLAR_WEBHOOK_SECRET: SECRET };
    const event = polarEvent({
      data: {
        amount: 180000,
        currency: 'usd',
        created_at: '2026-04-01T10:00:00.000Z',
        metadata: { quote_reference: quote.reference },
      },
    });

    const first = await handlePolarWebhook(db, env, deliver(event));
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ recorded: true, counted: true, status: 'confirmed' });

    const replay = await handlePolarWebhook(db, env, deliver(event));
    expect(replay.body).toMatchObject({ recorded: false, counted: false });

    const state = await loadTenantState(db, orgId);
    expect(state.flowPayments).toHaveLength(1);
    expect(state.flowPayments![0].amount).toBe(1800);
    expect(state.flowDeals!.find((row) => row.id === deal.id)?.stage).toBe('closed_won');
    expect(state.leads.find((lead) => lead.id === deal.leadId)?.stage).toBe('Won');

    const audit = await listAudit(db, orgId, { limit: 50 });
    expect(audit.map((row) => row.action)).toEqual(
      expect.arrayContaining(['webhook.payment_recorded', 'webhook.payment_replayed']),
    );
  });

  it('treats a pending order as unpaid and ignores unrelated event types', async () => {
    const { db, orgId, quote } = await fixture();
    const env = { POLAR_WEBHOOK_SECRET: SECRET };

    const created = await handlePolarWebhook(
      db,
      env,
      deliver(
        polarEvent({
          id: 'evt-p1',
          type: 'order.created',
          data: { amount: 180000, currency: 'usd', metadata: { quote_reference: quote.reference } },
        }),
      ),
    );
    expect(created.body).toMatchObject({ recorded: true, counted: false, status: 'pending' });
    const state = await loadTenantState(db, orgId);
    expect(state.flowDeals![0].stage).toBe('awaiting_payment');

    const ignored = await handlePolarWebhook(
      db,
      env,
      deliver(
        polarEvent({
          id: 'evt-x',
          type: 'product.updated',
          data: { metadata: { quote_reference: quote.reference } },
        }),
      ),
    );
    expect(ignored.body).toMatchObject({ counted: false, outcome: 'ignored' });
  });

  it('flags out-of-order deliveries without mutating the ledger', async () => {
    const { db, orgId, quote } = await fixture();
    const env = { POLAR_WEBHOOK_SECRET: SECRET };
    const base = { amount: 180000, currency: 'usd', metadata: { quote_reference: quote.reference } };

    await handlePolarWebhook(
      db,
      env,
      deliver(polarEvent({ id: 'evt-new', timestamp: '2026-04-05T00:00:00.000Z', data: base })),
    );
    const stale = await handlePolarWebhook(
      db,
      env,
      deliver(
        polarEvent({
          id: 'evt-new',
          type: 'order.created',
          timestamp: '2026-04-01T00:00:00.000Z',
          data: base,
        }),
      ),
    );

    expect(stale.body).toMatchObject({ counted: false, outcome: 'out_of_order' });
    const state = await loadTenantState(db, orgId);
    expect(state.flowPayments).toHaveLength(1);
    const row = await db
      .prepare(`SELECT status FROM provider_events WHERE external_id = ?`)
      .bind('evt-new')
      .first<{ status: string }>();
    expect(row?.status).toBe('out_of_order');
  });

  it('refunds a matched payment and refuses unmatched or unknown references', async () => {
    const { db, orgId, quote } = await fixture();
    const env = { POLAR_WEBHOOK_SECRET: SECRET };
    const data = { amount: 180000, currency: 'usd', metadata: { quote_reference: quote.reference } };

    const earlyRefund = await handlePolarWebhook(
      db,
      env,
      deliver(polarEvent({ id: 'evt-r0', type: 'refund.created', data })),
    );
    expect(earlyRefund).toMatchObject({ status: 409 });
    expect(earlyRefund.body.outcome).toBe('unmatched_refund');

    await handlePolarWebhook(db, env, deliver(polarEvent({ id: 'evt-pay', type: 'order.paid', data })));
    const refunded = await handlePolarWebhook(
      db,
      env,
      deliver(
        polarEvent({
          id: 'evt-r1',
          type: 'refund.created',
          timestamp: '2026-04-02T00:00:00.000Z',
          data: { ...data, amount: 30000 },
        }),
      ),
    );
    expect(refunded).toMatchObject({ status: 200, body: { counted: true } });

    const state = await loadTenantState(db, orgId);
    expect(state.flowRefunds).toHaveLength(1);
    expect(state.flowDeals![0].refundedAmount).toBe(300);
    const audit = await listAudit(db, orgId, { action: 'webhook.refund_recorded' });
    expect(audit).toHaveLength(1);

    const unknown = await handlePolarWebhook(
      db,
      env,
      deliver(
        polarEvent({
          id: 'evt-u',
          data: { amount: 100, currency: 'usd', metadata: { quote_reference: 'PF-UNKNOWN' } },
        }),
      ),
    );
    expect(unknown).toMatchObject({ status: 404, body: { counted: false } });

    const malformed = await handlePolarWebhook(db, env, deliver({ id: 'evt-m', type: 'order.paid' }));
    expect(malformed).toMatchObject({ status: 400 });
  });
});
