// tests/salesagent/payments.test.ts — payment claim + verification tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  createLead,
  issueQuote,
  remote,
  setupSalesAgentGlobalFetch,
  USDT_ADDRESS,
  USDT_TRC20_CONTRACT,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- payments -------------------------------------------------------------
  it('rejects payment claims with unknown quote, malformed txid, and duplicate txid', async () => {
    const { app, db } = await freshApp();
    const noQuote = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: 'NOPE', txid: 'a'.repeat(64) });
    expect(noQuote.status).toBe(404);
    expect(noQuote.body).toEqual({ error: 'quote/reference not found' });

    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const badTx = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'not-a-hash' });
    expect(badTx.status).toBe(400);
    expect(badTx.body.error).toBe('txid must be a 64-hex TRON hash — screenshots are never proof');

    const txid = 'ab'.repeat(32);
    remote.solid = {}; // tx not found -> pending
    const first = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(first.status).toBe(200);
    const dup = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toBe('this txid is already registered against a payment');
    expect(db.payments.size).toBe(1);
  });

  it('verifies a valid USDT payment end to end: payment verified, quote accepted, sale recorded, lead in delivery', async () => {
    const { app, db } = await freshApp({ TRONGRID_API_KEY: 'tron-key' });
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    const txid = 'cd'.repeat(32);
    remote.solid = { id: txid, receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: USDT_ADDRESS, value: '1400000000' },
        },
      ],
    };
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'verified', amount_onchain: 1400, amount_expected: 1400 });
    expect(res.body.detail).toContain('official USDT-TRC20 transfer');
    expect(res.body.verified_at).toBeTruthy();

    const pay = [...db.payments.values()][0];
    expect(pay).toMatchObject({ status: 'verified', confirm_level: 3 });
    expect(db.quotes.get(quote.body.quote_id)!.status).toBe('accepted');
    expect(db.leads.get(leadId)!.stage).toBe('Delivery in progress');
    const sale = [...db.sales.values()][0];
    expect(sale).toMatchObject({
      lead_id: leadId,
      quote_id: quote.body.quote_id,
      sku: 'PB-SVC-BW-CORP',
      amount: 1400,
      txid,
      delivery_status: 'started',
    });
  });

  it('keeps payments pending when the tx is not found or not yet solidified', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    const missing = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: 'ef'.repeat(32) });
    expect(missing.status).toBe(200);
    expect(missing.body).toMatchObject({ status: 'pending' });
    expect(missing.body.detail).toBe('tx not found yet');
    expect(missing.body.checked_at).toBeTruthy();

    remote.solid = {};
    remote.fresh = { id: 'ff'.repeat(32) };
    const unsolid = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: 'ff'.repeat(32) });
    expect(unsolid.status).toBe(200);
    expect(unsolid.body).toMatchObject({ status: 'pending' });
    expect(unsolid.body.detail).toBe('tx seen on chain, not yet solidified (waiting for finality)');
    expect(db.sales.size).toBe(0);
  });

  it('rejects payments with wrong amount, wrong recipient, no USDT transfer event, or failed receipt', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });

    const caseTx = async (txid: string, solid: any, events: any) => {
      remote.solid = { id: txid, ...solid };
      remote.events = events;
      const res = await request(app)
        .post('/api/sales/payments')
        .set(auth)
        .send({ reference: quote.body.reference, txid });
      expect(res.status).toBe(200);
      return res.body;
    };

    const wrongAmount = await caseTx(
      '01'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: USDT_TRC20_CONTRACT,
            result: { to: USDT_ADDRESS, value: '999' },
          },
        ],
      },
    );
    expect(wrongAmount).toMatchObject({ status: 'rejected' });
    expect(wrongAmount.detail).toBe('amount 0.000999 ≠ invoiced 1400.00');
    expect(wrongAmount.amount_onchain).toBe(0.000999);

    const wrongRecipient = await caseTx(
      '02'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: USDT_TRC20_CONTRACT,
            result: { to: 'T' + 'a'.repeat(33), value: '1400000000' },
          },
        ],
      },
    );
    expect(wrongRecipient).toMatchObject({ status: 'rejected' });
    expect(wrongRecipient.detail).toContain('is not the PlayBeat wallet');

    const noUsdt = await caseTx(
      '03'.repeat(32),
      { receipt: { result: 'SUCCESS' } },
      {
        data: [
          {
            event_name: 'Transfer',
            contract_address: 'TSOMEOTHERCONTRACT0000000000000000000',
            result: { to: USDT_ADDRESS, value: '1400000000' },
          },
        ],
      },
    );
    expect(noUsdt.detail).toContain('no USDT (official contract) Transfer event');

    const failedReceipt = await caseTx(
      '04'.repeat(32),
      { receipt: { result: 'OUT_OF_ENERGY' } },
      { data: [] },
    );
    expect(failedReceipt).toMatchObject({ status: 'rejected' });
    expect(failedReceipt.detail).toBe('execution status OUT_OF_ENERGY');
    expect([...db.sales.values()]).toHaveLength(0);
  });

  it('records explorer-unreachable payments as pending with an error detail', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = 'throw';
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: '05'.repeat(32) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'pending' });
    expect(res.body.detail).toContain('explorer unreachable');
    expect([...db.payments.values()][0].status).toBe('pending');
  });

  it('accepts hex-form (0x-prefixed and uppercase) TRON recipient addresses by re-encoding them', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    // base58-decode the configured wallet to its 21-byte hex form (41 + addr + checksum)
    const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    let n = 0n;
    for (const ch of USDT_ADDRESS) n = n * 58n + BigInt(B58.indexOf(ch));
    const hex = n.toString(16).padStart(50, '0');
    const addrHex = hex.slice(2, 42); // 40-char address hex without the 0x41 prefix

    remote.solid = { id: '06'.repeat(32), receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: `0x${addrHex}`, value: '1400000000' },
        },
      ],
    };
    const first = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid: '06'.repeat(32) });
    expect(first.status).toBe(200);
    expect(first.body.status).toBe('verified');

    remote.solid = { id: '07'.repeat(32), receipt: { result: 'SUCCESS' } };
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { to: hex.slice(0, 42).toUpperCase(), value: '1400000000' },
        },
      ],
    };
    const second = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: '07'.repeat(32) });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe('verified');

    // indexed event-result keys ({'1': to, '2': value}) and a receipt-less solidity payload also verify
    remote.solid = { id: '08'.repeat(32) }; // no receipt field at all
    remote.events = {
      data: [
        {
          event_name: 'Transfer',
          contract_address: USDT_TRC20_CONTRACT,
          result: { '1': USDT_ADDRESS, '2': '1400000000' },
        },
      ],
    };
    const third = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ quote_id: quote.body.quote_id, txid: '08'.repeat(32) });
    expect(third.status).toBe(200);
    expect(third.body.status).toBe('verified');
  });

  it('accepts uppercase txids (normalized to lowercase) and lists payments newest first', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    const quote = await issueQuote(app, leadId, { sku: 'PB-SVC-BW-CORP' });
    remote.solid = {};
    remote.fresh = {};
    const txid = 'AB'.repeat(32);
    const res = await request(app)
      .post('/api/sales/payments')
      .set(auth)
      .send({ reference: quote.body.reference, txid });
    expect(res.status).toBe(200);
    expect([...db.payments.values()][0].txid).toBe(txid.toLowerCase());

    const list = await request(app).get('/api/sales/payments').set(auth);
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ reference: quote.body.reference, status: 'pending' });
  });
});
