// server/salesagent/payments.ts — USDT-TRC20 on-chain verification and payment processing
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { B58, USDT_TRC20_CONTRACT } from './types.ts';
import { LEVEL } from './scoring.ts';
import { log, nowIso, uid } from './queue.ts';

const hexBytes = (h: string) => new Uint8Array(h.match(/.{2}/g)!.map((x) => parseInt(x, 16)));
const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
async function sha256(b: Uint8Array) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', b as unknown as BufferSource));
}
async function tronAddr(raw: string): Promise<string> {
  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(raw)) return raw;
  let h = raw.replace(/^0x/i, '').toLowerCase();
  if (h.length === 40) h = '41' + h;
  const payload = hexBytes(h);
  const chk = (await sha256(await sha256(payload))).slice(0, 4);
  const full = new Uint8Array([...payload, ...chk]);
  let n = BigInt('0x' + toHex(full));
  let s = '';
  while (n > 0n) {
    s = B58[Number(n % 58n)] + s;
    n /= 58n;
  }
  return s;
}

type Verdict = { state: 'verified' | 'pending' | 'rejected' | 'error'; detail: string; amount?: number };
export async function verifyUsdt(env: Env, txid: string, expected: number): Promise<Verdict> {
  if (!/^[0-9a-fA-F]{64}$/.test(txid))
    return { state: 'rejected', detail: 'txid is not a 64-hex TRON transaction hash' };
  const hdr: Record<string, string> = { 'content-type': 'application/json' };
  if (env.TRONGRID_API_KEY) hdr['TRON-PRO-API-KEY'] = env.TRONGRID_API_KEY;
  try {
    const solid: any = await (
      await fetch('https://api.trongrid.io/walletsolidity/gettransactioninfobyid', {
        method: 'POST',
        headers: hdr,
        body: JSON.stringify({ value: txid }),
      })
    ).json();
    if (!solid || !solid.id) {
      const fresh: any = await (
        await fetch('https://api.trongrid.io/wallet/gettransactioninfobyid', {
          method: 'POST',
          headers: hdr,
          body: JSON.stringify({ value: txid }),
        })
      ).json();
      return {
        state: 'pending',
        detail: fresh?.id
          ? 'tx seen on chain, not yet solidified (waiting for finality)'
          : 'tx not found yet',
      };
    }
    if (solid.receipt?.result && solid.receipt.result !== 'SUCCESS')
      return { state: 'rejected', detail: `execution status ${solid.receipt.result}` };
    const ev: any = await (
      await fetch(`https://api.trongrid.io/v1/transactions/${txid}/events`, { headers: hdr })
    ).json();
    const events: any[] = ev?.data || [];
    const hit = events.find(
      (e) =>
        e.event_name === 'Transfer' &&
        e.contract_address &&
        [USDT_TRC20_CONTRACT].includes(e.contract_address),
    );
    if (!hit)
      return {
        state: 'rejected',
        detail: 'no USDT (official contract) Transfer event in this tx — wrong token or not a token transfer',
      };
    const to = await tronAddr(String(hit.result?.to ?? hit.result?.['1'] ?? ''));
    if (to !== env.USDT_ADDRESS)
      return { state: 'rejected', detail: `recipient ${to} is not the PlayBeat wallet` };
    const micro = BigInt(hit.result?.value ?? hit.result?.['2'] ?? '0');
    const amount = Number(micro) / 1e6;
    if (micro !== BigInt(Math.round(expected * 1e6)))
      return { state: 'rejected', detail: `amount ${amount} ≠ invoiced ${expected.toFixed(2)}`, amount };
    return {
      state: 'verified',
      detail: 'official USDT-TRC20 transfer to PlayBeat wallet, exact amount, SUCCESS, solidified',
      amount,
    };
  } catch (e: any) {
    return { state: 'error', detail: `explorer unreachable: ${e.message || e}` };
  }
}

export async function checkPayment(env: Env, paymentId: string) {
  const pay = await env.DB.prepare('SELECT * FROM payments WHERE id=?').bind(paymentId).first<any>();
  if (!pay || pay.status === 'verified') return pay;
  const v = await verifyUsdt(env, pay.txid, pay.amount_expected);
  const t = nowIso();
  if (v.state === 'verified') {
    await env.DB.prepare(
      "UPDATE payments SET status='verified', confirm_level=3, amount_onchain=?, detail=?, checked_at=?, verified_at=? WHERE id=?",
    )
      .bind(v.amount, v.detail, t, t, pay.id)
      .run();
    const q = await env.DB.prepare('SELECT * FROM quotes WHERE id=?').bind(pay.quote_id).first<any>();
    await env.DB.prepare(
      'INSERT OR IGNORE INTO sales (id,lead_id,quote_id,payment_id,sku,amount,txid,registered_at) VALUES (?,?,?,?,?,?,?,?)',
    )
      .bind(uid('SALE'), q.lead_id, q.id, pay.id, q.sku, v.amount, pay.txid, t)
      .run();
    await env.DB.prepare("UPDATE quotes SET status='accepted' WHERE id=?").bind(q.id).run();
    await env.DB.prepare("UPDATE leads SET stage='Delivery in progress' WHERE id=?").bind(q.lead_id).run();
    await log(env, 'sale_confirmed', pay.id, LEVEL.VERIFIED, {
      txid: pay.txid,
      amount: v.amount,
      sku: q.sku,
    });
  } else if (v.state === 'rejected') {
    await env.DB.prepare(
      "UPDATE payments SET status='rejected', amount_onchain=?, detail=?, checked_at=? WHERE id=?",
    )
      .bind(v.amount ?? null, v.detail, t, pay.id)
      .run();
    await log(env, 'payment_rejected', pay.id, LEVEL.VERIFIED, v.detail);
  } else
    await env.DB.prepare('UPDATE payments SET detail=?, checked_at=? WHERE id=?')
      .bind(v.detail, t, pay.id)
      .run();
  return env.DB.prepare('SELECT * FROM payments WHERE id=?').bind(paymentId).first<any>();
}

export async function checkPendingPayments(env: Env) {
  const rows = await env.DB.prepare(
    "SELECT id FROM payments WHERE status='pending' AND txid IS NOT NULL",
  ).all<{ id: string }>();
  for (const r of rows.results) await checkPayment(env, r.id);
  return rows.results.length;
}
