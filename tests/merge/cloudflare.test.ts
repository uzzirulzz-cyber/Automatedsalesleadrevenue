import { describe, expect, it } from 'vitest';
import type { Transaction } from '../../src/types.ts';
import { mergeCloudflareIntoState } from '../../server/routes/mergeState.ts';
import { makeAudit, makeBase, makeEco, makeLead } from './helpers.ts';

/* ------------------------------------------------------------------ */
/* mergeCloudflareIntoState                                            */
/* ------------------------------------------------------------------ */

describe('mergeCloudflareIntoState', () => {
  it('returns the base state unchanged when Cloudflare is not configured', () => {
    const base = makeBase();
    const eco = makeEco({ configured: false });
    expect(mergeCloudflareIntoState(base, eco)).toBe(base);
  });

  it('merges CF leads plus local-only leads without duplicating CF ids', () => {
    const base = makeBase({
      leads: [
        makeLead(1, 'Manual'), // id dup with CF → dropped
        makeLead(100, 'Manual'), // local-only → kept
        makeLead(101, 'Cloudflare D1 (playbeat-crm)'), // CF-sourced, unknown id → dropped
      ],
    });
    const eco = makeEco();
    const merged = mergeCloudflareIntoState(base, eco);
    expect(merged.leads.map((l) => l.id)).toEqual([1, 2, 100]);
    // The base state is not mutated.
    expect(base.leads.map((l) => l.id)).toEqual([1, 100, 101]);
  });

  it('keeps a local-only lead whose source merely starts with "cloudflare" (case-sensitive)', () => {
    const base = makeBase({ leads: [makeLead(200, 'cloudflare lowercase')] });
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.leads.map((l) => l.id)).toContain(200);
  });

  it('maps payments and orders into transactions with status rules and time formatting', () => {
    const base = makeBase();
    const merged = mergeCloudflareIntoState(base, makeEco());
    const txs = merged.txs;
    // 2 payments + 2 orders from CF, plus the single local-only tx (pay-1 dup dropped).
    expect(txs.map((t) => t.id)).toEqual(['pay-1', 'pay-2', 'order-1', 'order-2', 'local-tx-1']);

    const confirmed = txs.find((t) => t.id === 'pay-1') as Transaction;
    expect(confirmed).toMatchObject({
      type: 'deposit',
      amount: 100.5,
      asset: 'USDT',
      note: 'TRON · TRC20 settled (confirmed)',
      status: 'completed',
      time: '2025-01-02 03:04',
    });

    const rejected = txs.find((t) => t.id === 'pay-2') as Transaction;
    expect(rejected.note).toBe('TRON · REF-9 (rejected)'); // detail empty → falls back to reference
    expect(rejected.status).toBe('failed');

    const paidOrder = txs.find((t) => t.id === 'order-1') as Transaction;
    expect(paidOrder).toMatchObject({
      type: 'deposit',
      amount: 250,
      asset: 'USD',
      note: 'storefront · buyer@example.com (paid)',
      status: 'completed',
      time: '2025-01-04 12:00',
    });

    const pendingOrder = txs.find((t) => t.id === 'order-2') as Transaction;
    expect(pendingOrder.status).toBe('pending');
  });

  it('does not mark pending, rejected, amount-mismatched or UNPAID records completed', () => {
    const eco = makeEco();
    const payment = eco.wallets.payments[0];
    eco.wallets.payments.push(
      { ...payment, id: 'pending', status: 'pending' },
      { ...payment, id: 'mismatch', amountOnchain: 1 },
    );
    eco.wallets.orders.push({ ...eco.wallets.orders[0], orderId: 'unpaid', status: 'UNPAID' });
    const rows = mergeCloudflareIntoState(makeBase(), eco).txs;
    expect(rows.find((t) => t.id === 'pending')?.status).toBe('pending');
    expect(rows.find((t) => t.id === 'mismatch')?.status).toBe('failed');
    expect(rows.find((t) => t.id === 'unpaid')?.status).toBe('pending');
  });

  it('builds zone, D1 and worker device nodes with the expected status mapping', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    const devices = merged.devices;
    // 3 zones + 1 D1 database + 6 workers (7 provided, sliced to 6).
    expect(devices).toHaveLength(10);

    const [z1, z2, z3] = devices.slice(0, 3);
    expect(z1).toMatchObject({
      id: 'CF-ZONE-1',
      name: 'Cloudflare Zone: paused.example',
      region: 'Global Edge',
      status: 'warning',
      latencyMs: 0,
      loadPct: 0,
    });
    expect(z2).toMatchObject({ id: 'CF-ZONE-2', status: 'online' }); // active, not paused
    expect(z3).toMatchObject({ id: 'CF-ZONE-3', status: 'warning' }); // non-active, not paused

    const d1 = devices.find((d) => d.id === 'CF-D1-1');
    expect(d1).toMatchObject({
      name: 'Cloudflare D1: playbeat-crm',
      region: 'D1 Edge SQL',
      status: 'online',
      loadPct: 25, // min(100, round(250000 / 10000))
    });

    const workerIds = devices.filter((d) => d.id.startsWith('CF-WRK-')).map((d) => d.id);
    expect(workerIds).toEqual(['CF-WRK-1', 'CF-WRK-2', 'CF-WRK-3', 'CF-WRK-4', 'CF-WRK-5', 'CF-WRK-6']);
    expect(devices.find((d) => d.id === 'CF-WRK-1')).toMatchObject({
      name: 'Worker: worker-1',
      region: 'Cloudflare Workers',
      status: 'online',
      loadPct: 10, // routesCount 1 * 10
    });
  });

  it('computes waCounters from outreach sent status and WhatsApp D1 counters', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.waCounters).toEqual({ sent: 2, delivered: 40, replies: 12 });
  });

  it('merges audits (CF first) and caps the result at 60 entries', () => {
    const base = makeBase();
    // base already has 65 audits (b-1..b-65); mark one as a CF duplicate too.
    base.audits[1] = makeAudit('cf-a2');
    const eco = makeEco(); // 5 audits (cf-a1..cf-a5)
    const merged = mergeCloudflareIntoState(base, eco);
    expect(merged.audits).toHaveLength(60);
    expect(merged.audits.slice(0, 5).map((a) => a.id)).toEqual(['cf-a1', 'cf-a2', 'cf-a3', 'cf-a4', 'cf-a5']);
    // The CF duplicate that existed in base is not re-appended.
    expect(merged.audits.filter((a) => a.id === 'cf-a2')).toHaveLength(1);
    expect(merged.audits[5].id).toBe('b-1');
  });

  it('falls back to settledUsdOrders when base wallet usd is 0, keeping other assets', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.wallet.usd).toBe(1250);
    expect(merged.wallet.assets).toEqual({
      BTC: 1.5,
      ETH: 10,
      SOL: 50,
      XRP: 500,
      BNB: 20,
      USDT: 500,
    });
  });

  it('keeps the base wallet usd when it is positive', () => {
    const base = makeBase({
      wallet: { usd: 777, assets: { BTC: 0, ETH: 0, SOL: 0, XRP: 0, BNB: 0, USDT: 0 } },
    });
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.wallet.usd).toBe(777);
    expect(merged.wallet.assets.USDT).toBe(500);
  });

  it('zeroes base settings counters and keeps USD and USDT separate', () => {
    const merged = mergeCloudflareIntoState(makeBase(), makeEco());
    expect(merged.settings).toMatchObject({
      organization: 'PlayBeat Digital',
      plan: 'Enterprise Global',
      baseLeadCount: 0,
      baseVerifiedCount: 0,
      baseQualifiedCount: 0,
      baseActiveCampaigns: 0,
      baseRevenue30d: 1250, // USD only; USDT has its own balance
    });
  });

  it('preserves untouched slices of the base state by reference', () => {
    const base = makeBase();
    const merged = mergeCloudflareIntoState(base, makeEco());
    expect(merged.points).toBe(base.points);
    expect(merged.campaigns).toBe(base.campaigns);
    expect(merged.chats).toBe(base.chats);
    expect(merged.sessions).toBe(base.sessions);
    expect(merged.revenueSeries).toBe(base.revenueSeries);
    expect(merged.communications).toBe(base.communications);
    expect(merged.settings.organization).toBe(base.settings.organization);
  });
});
