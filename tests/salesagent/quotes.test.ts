// tests/salesagent/quotes.test.ts — quote issuance, pricing rules, floors tests.
import { describe, expect, it } from 'vitest';
import { freshApp, auth, createLead, issueQuote, setupSalesAgentGlobalFetch } from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- quotes: validation, floors, discount limits --------------------------
  it('rejects quotes for unknown lead, do-not-contact lead, unknown sku, and negative discount', async () => {
    const { app, db } = await freshApp();
    const noLead = await issueQuote(app, 'missing', { sku: 'PB-SVC-BW-CORP' });
    expect(noLead.status).toBe(422);
    expect(noLead.body.error).toBe('lead not found');

    const leadId = await createLead(app);
    await request(app).post(`/api/sales/leads/${leadId}/opt-out`).set(auth).send({});
    const dnc = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(dnc.status).toBe(422);
    expect(dnc.body.error).toBe('lead is do_not_contact');

    const fresh = await createLead(
      app,
      {},
      { business: 'Quote Co', observation: 'Quote Co needs a corporate website with documented demand.' },
    );
    const sku = await issueQuote(app, fresh, { sku: 'NOT-A-SKU' });
    expect(sku.status).toBe(422);
    expect(sku.body.error).toBe('unknown sku');

    const neg = await issueQuote(app, fresh, { sku: 'PB-SVC-BW-CORP', discount_pct: -5 });
    expect(neg.status).toBe(422);
    expect(neg.body.error).toBe('negative discount');
    expect(db.quotes.size).toBe(0);
  });

  it('issues a quote at list price with a sequential reference and TRC-20 payment block', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(res.status).toBe(200);
    const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    expect(res.body).toMatchObject({
      reference: `PB-${day}-001`,
      sku: 'PB-SVC-BW-CORP',
      price_usd: 1400,
      breaches: [],
    });
    expect(res.body.payment).toEqual({
      network: 'TRON (TRC-20) ONLY',
      token: 'USDT',
      address: 'TGTiqyvzVeJ2epbcugsY5o2YdbAX6k4M59',
      send_exactly: '1400.00',
      reference: `PB-${day}-001`,
    });
    expect(res.body.note).toContain('mark sent via POST /api/quotes/:id/sent');
    const row = [...db.quotes.values()][0];
    expect(row).toMatchObject({
      list_price: 1400,
      discount_pct: 0,
      price: 1400,
      floor: 850,
      status: 'issued',
      override_ref: null,
    });

    // second quote today gets sequence 002
    const second = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    expect(second.body.reference).toBe(`PB-${day}-002`);
  });

  it('allows discounts within the tier limit and prices them correctly', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const basic = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 10 }); // Basic limit 10
    expect(basic.status).toBe(200);
    expect(basic.body.price_usd).toBe(1260);
    expect(basic.body.breaches).toEqual([]);

    // a benign override reference on an in-limit quote is recorded but adds no breaches
    const withOverride = await issueQuote(app, leadId, {
      sku: 'PB-SVC-BW-CORP',
      discount_pct: 5,
      override_ref: 'OWNER-NOTE',
    });
    expect(withOverride.status).toBe(200);
    expect(withOverride.body.breaches).toEqual([]);

    const pro = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CMS', discount_pct: 12 }); // Professional limit 12
    expect(pro.status).toBe(200);
    expect(pro.body.price_usd).toBe(2464);

    const ent = await issueQuote(app, leadId, { sku: 'PB-SVC-RE-PORTAL', discount_pct: 15 }); // Enterprise limit 15
    expect(ent.status).toBe(200);
    expect(ent.body.price_usd).toBe(4420);
  });

  it('blocks discounts above the tier limit without an owner override reference', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const over = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 20 });
    expect(over.status).toBe(422);
    expect(over.body.error).toBe(
      'blocked by pricing rules — owner approval reference required (override_ref)',
    );
    expect(over.body.breaches).toEqual(['discount 20% exceeds Basic limit 10%']);
    expect(db.quotes.size).toBe(0);

    const proOver = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CMS', discount_pct: 13 });
    expect(proOver.status).toBe(422);
    expect(proOver.body.breaches).toEqual(['discount 13% exceeds Professional limit 12%']);
  });

  it('blocks prices below the floor and reports both breaches when limits are also exceeded', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const belowFloor = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP', discount_pct: 45 }); // 770 < floor 850
    expect(belowFloor.status).toBe(422);
    expect(belowFloor.body.breaches).toEqual([
      'discount 45% exceeds Basic limit 10%',
      'price $770 below floor $850',
    ]);
  });

  it('issues rule-breaching quotes when an owner override reference is supplied', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const res = await issueQuote(app, leadId, {
      sku: 'PB-SVC-BW-CORP',
      discount_pct: 45,
      override_ref: 'OWNER-2025-001',
    });
    expect(res.status).toBe(200);
    expect(res.body.price_usd).toBe(770);
    expect(res.body.breaches).toHaveLength(2);
    const row = [...db.quotes.values()][0];
    expect(row.override_ref).toBe('OWNER-2025-001');
    expect(row.price).toBe(770);
  });

  it('marks a quote sent and moves its lead to Payment pending', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const res = await request(app).post(`/api/sales/quotes/${quote.body.quote_id}/sent`).set(auth).send({});
    expect(res.status).toBe(200);
    expect(db.quotes.get(quote.body.quote_id)).toMatchObject({ status: 'sent' });
    expect(db.quotes.get(quote.body.quote_id)!.sent_at).toBeTruthy();
    expect(db.leads.get(leadId)!.stage).toBe('Payment pending');
  });
});
