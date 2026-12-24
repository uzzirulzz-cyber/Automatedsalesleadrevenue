// tests/salesagent/delivery.test.ts — delivery status update tests.
import { describe, expect, it } from 'vitest';
import { freshApp, auth, seedLeadRow, setupSalesAgentGlobalFetch } from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- delivery ---------------------------------------------------------------
  it('updates delivery status, clamps invalid statuses, and marks delivered sales + leads', async () => {
    const { app, db } = await freshApp();
    seedLeadRow(db, 'PB-L-del');
    db.sales.set('SALE-1', {
      id: 'SALE-1',
      lead_id: 'PB-L-del',
      quote_id: 'Q-1',
      payment_id: 'PAY-1',
      sku: 'PB-SVC-BW-CORP',
      amount: 1400,
      txid: 'aa'.repeat(32),
      registered_at: new Date().toISOString(),
      delivery_status: 'started',
      delivered_at: null,
      owner_confirmed_delivery: 0,
    });

    const inProgress = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'in_progress' });
    expect(inProgress.status).toBe(200);
    expect(db.sales.get('SALE-1')).toMatchObject({
      delivery_status: 'in_progress',
      delivered_at: null,
      owner_confirmed_delivery: 0,
    });

    const bogus = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'teleported' });
    expect(bogus.status).toBe(200);
    expect(db.sales.get('SALE-1')!.delivery_status).toBe('in_progress'); // clamped

    const delivered = await request(app)
      .post('/api/sales/sales/SALE-1/delivery')
      .set(auth)
      .send({ status: 'delivered' });
    expect(delivered.status).toBe(200);
    expect(db.sales.get('SALE-1')).toMatchObject({
      delivery_status: 'delivered',
      owner_confirmed_delivery: 1,
    });
    expect(db.sales.get('SALE-1')!.delivered_at).toBeTruthy();
    expect(db.leads.get('PB-L-del')!.stage).toBe('Delivered');
  });
});
