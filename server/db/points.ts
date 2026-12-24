// server/db/points.ts — points mutations
// Extracted from server/db.ts (Phase 1: module separation)

import type { EcosystemState } from '../../src/types.ts';
import { appendAudit } from './state.ts';
import { loadDb, nowStamp, saveDb } from './connection.ts';

export async function mutatePointsAction(
  action: 'earn' | 'redeem' | 'convert',
  payload: { points?: number; reason?: string; rewardName?: string; creditWallet?: boolean },
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();

  if (action === 'earn') {
    const pts = Math.max(1, Math.round(payload.points || 0));
    state.points.balance += pts;
    state.points.ledger.unshift({
      id: `PT-${Date.now().toString().slice(-6)}`,
      type: 'credit',
      pts,
      reason: payload.reason || 'Verified activity credit',
      time: nowStamp(),
      status: 'completed',
    });
    appendAudit(state, 'PlayBeat Admin', `Points credited: +${pts} pts (${payload.reason || 'Activity'})`);
    return { state: await saveDb(state) };
  }

  const pts = Math.max(1, Math.round(payload.points || 0));
  if (pts > state.points.balance) {
    return { state, error: `Insufficient points balance. Need ${pts.toLocaleString()} pts.` };
  }

  state.points.balance -= pts;
  state.points.redeemed += pts;

  if (action === 'convert') {
    const usd = Number((pts / 100).toFixed(2));
    state.wallet.usd = Number((state.wallet.usd + usd).toFixed(2));
    state.points.ledger.unshift({
      id: `PT-${Date.now().toString().slice(-6)}`,
      type: 'debit',
      pts: -pts,
      reason: `Converted ${pts.toLocaleString()} pts -> $${usd.toFixed(2)} USD`,
      time: nowStamp(),
      status: 'completed',
    });
    state.txs.unshift({
      id: `TX-${Date.now().toString().slice(-6)}`,
      type: 'points-convert',
      amount: usd,
      asset: 'USD',
      note: `Points conversion (${pts.toLocaleString()} pts)`,
      status: 'completed',
      time: nowStamp(),
    });
    appendAudit(state, 'PlayBeat Admin', `Converted ${pts.toLocaleString()} pts to $${usd.toFixed(2)} USD`);
    return { state: await saveDb(state) };
  }

  state.points.ledger.unshift({
    id: `PT-${Date.now().toString().slice(-6)}`,
    type: 'debit',
    pts: -pts,
    reason: `Redeemed: ${payload.rewardName || 'Settlement'}`,
    time: nowStamp(),
    status: 'completed',
  });
  appendAudit(state, 'PlayBeat Admin', `Points debited: ${pts.toLocaleString()} pts`);
  return { state: await saveDb(state) };
}
