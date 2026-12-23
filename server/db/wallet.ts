// server/db/wallet.ts — wallet and transaction mutations
// Extracted from server/db.ts (Phase 1: module separation)

import type { EcosystemState, TradeAssetSymbol } from '../../src/types.ts';
import { appendAudit } from './state.ts';
import { loadDb, nowStamp, saveDb } from './connection.ts';

export async function mutateWalletTransaction(
  kind: 'deposit' | 'withdraw' | 'transfer',
  amount: number,
  destination: string,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  if (!Number.isFinite(amount) || amount <= 0) {
    return { state, error: 'Enter a valid positive USD amount.' };
  }
  if ((kind === 'withdraw' || kind === 'transfer') && amount > state.wallet.usd) {
    return { state, error: 'Insufficient available USD balance.' };
  }

  if (kind === 'deposit') {
    state.wallet.usd = Number((state.wallet.usd + amount).toFixed(2));
  } else {
    state.wallet.usd = Number((state.wallet.usd - amount).toFixed(2));
  }

  const txId = `TX-${Date.now().toString().slice(-6)}`;
  state.txs.unshift({
    id: txId,
    type: kind,
    amount: Number(amount.toFixed(2)),
    asset: 'USD',
    note: `${kind === 'deposit' ? 'via' : 'to'} ${destination}`,
    status: 'completed',
    time: nowStamp(),
  });

  appendAudit(state, 'PlayBeat Admin', `Wallet ${kind} #${txId}: $${amount.toFixed(2)} USD (${destination})`);
  return { state: await saveDb(state) };
}

export async function mutateTrade(
  side: 'buy' | 'sell',
  symbol: TradeAssetSymbol,
  quantity: number,
  unitPrice: number,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
    return { state, error: 'Invalid trade quantity or market quote.' };
  }

  const totalUsd = Number((quantity * unitPrice).toFixed(2));
  const currentHolding = state.wallet.assets[symbol] || 0;

  if (side === 'buy') {
    if (totalUsd > state.wallet.usd) {
      return { state, error: `Insufficient USD balance. Need $${totalUsd.toLocaleString()} USD.` };
    }
    state.wallet.usd = Number((state.wallet.usd - totalUsd).toFixed(2));
    state.wallet.assets[symbol] = Number((currentHolding + quantity).toFixed(6));
  } else {
    if (quantity > currentHolding) {
      return { state, error: `Insufficient ${symbol} holdings.` };
    }
    state.wallet.assets[symbol] = Number((currentHolding - quantity).toFixed(6));
    state.wallet.usd = Number((state.wallet.usd + totalUsd).toFixed(2));
  }

  const txId = `TX-${Date.now().toString().slice(-6)}`;
  state.txs.unshift({
    id: txId,
    type: 'trade',
    amount: totalUsd,
    asset: 'USD',
    note: `${side.toUpperCase()} ${quantity.toFixed(4)} ${symbol} @ $${unitPrice.toFixed(2)}`,
    status: 'completed',
    time: nowStamp(),
  });

  appendAudit(
    state,
    'PlayBeat Admin',
    `Exchange order ${side.toUpperCase()} ${quantity.toFixed(4)} ${symbol} ($${totalUsd.toFixed(2)})`,
  );
  return { state: await saveDb(state) };
}
