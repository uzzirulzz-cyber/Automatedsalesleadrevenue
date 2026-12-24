import React, { useState } from 'react';
import { formatCurrencyPrice, formatMoney } from '../data/markets';
import type { MarketAsset, TradeAssetSymbol } from '../types';

import { ModalFrame } from './ModalFrame';
export const TradeModal: React.FC<{
  initialSide: 'buy' | 'sell';
  symbol: TradeAssetSymbol;
  markets: Record<TradeAssetSymbol, MarketAsset>;
  usdBalance: number;
  holdingQty: number;
  onClose: () => void;
  onConfirm: (side: 'buy' | 'sell', symbol: TradeAssetSymbol, qty: number, price: number) => Promise<void>;
}> = ({ initialSide, symbol, markets, usdBalance, holdingQty, onClose, onConfirm }) => {
  const [side, setSide] = useState<'buy' | 'sell'>(initialSide);
  const [sym, setSym] = useState<TradeAssetSymbol>(symbol);
  const [qty, setQty] = useState('0.025');
  const [busy, setBusy] = useState(false);

  const market = markets[sym];
  const qtyNum = Math.max(0, Number(qty) || 0);
  const totalUsd = qtyNum * market.price;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qtyNum <= 0) return;
    setBusy(true);
    try {
      await onConfirm(side, sym, qtyNum, market.price);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={`Spot Exchange — ${sym}/USDT`}
      subtitle={`Available Cash: $${formatMoney(usdBalance)} USD`}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#071127] p-1 border border-sky-400/15">
          <button
            type="button"
            onClick={() => setSide('buy')}
            className={`rounded-lg py-2 font-bold cursor-pointer ${
              side === 'buy' ? 'bg-emerald-500 text-[#031a0d]' : 'text-slate-300'
            }`}
          >
            Buy
          </button>
          <button
            type="button"
            onClick={() => setSide('sell')}
            className={`rounded-lg py-2 font-bold cursor-pointer ${
              side === 'sell' ? 'bg-rose-500 text-white' : 'text-slate-300'
            }`}
          >
            Sell
          </button>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Asset</label>
            <select
              value={sym}
              onChange={(e) => setSym(e.target.value as TradeAssetSymbol)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white font-semibold"
            >
              {(['BTC', 'ETH', 'SOL', 'XRP', 'BNB'] as TradeAssetSymbol[]).map((s) => (
                <option key={s} value={s}>
                  {s} ({formatCurrencyPrice(markets[s].price)})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">
              Quantity ({sym === symbol ? `Held: ${holdingQty.toFixed(4)}` : sym})
            </label>
            <input
              type="number"
              step="0.0001"
              min="0.0001"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              className="font-mono-num w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white font-bold"
            />
          </div>
        </div>

        <div className="pb-subtile rounded-xl p-3 flex items-center justify-between">
          <span className="text-slate-400">Order Settlement Total</span>
          <span className="font-mono-num text-sm font-extrabold text-white">
            ${formatMoney(totalUsd)} USD
          </span>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || qtyNum <= 0}
            className={`rounded-xl px-5 py-2 font-extrabold cursor-pointer ${
              side === 'buy' ? 'bg-emerald-500 text-[#031a0d]' : 'bg-rose-500 text-white'
            }`}
          >
            {busy ? 'Settling...' : `Confirm ${side.toUpperCase()}`}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
};

export const WalletTxModal: React.FC<{
  kind: 'deposit' | 'withdraw' | 'transfer';
  usdBalance: number;
  onClose: () => void;
  onConfirm: (
    kind: 'deposit' | 'withdraw' | 'transfer',
    amount: number,
    destination: string,
  ) => Promise<void>;
}> = ({ kind, usdBalance, onClose, onConfirm }) => {
  const [amount, setAmount] = useState('');
  const [destination, setDestination] = useState(
    kind === 'deposit'
      ? 'PlayBeat Merchant E-Wallet (pay@playbeat.digital)'
      : kind === 'withdraw'
        ? 'PlayBeat Digital Corporate Settlement'
        : 'Internal Treasury Allocation',
  );
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(amount);
    if (!num || num <= 0) return;
    setBusy(true);
    try {
      await onConfirm(kind, num, destination);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title={`Treasury ${kind.charAt(0).toUpperCase() + kind.slice(1)}`}
      subtitle={`Available USD Cash: $${formatMoney(usdBalance)}`}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <div>
          <label className="block text-slate-400 mb-1">Amount (USD)</label>
          <input
            type="number"
            min="1"
            step="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="font-mono-num w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 text-sm font-bold text-white"
          />
        </div>
        <div>
          <label className="block text-slate-400 mb-1">
            {kind === 'deposit' ? 'Funding Source' : 'Destination'}
          </label>
          <input
            type="text"
            value={destination}
            onChange={(e) => setDestination(e.target.value)}
            className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 text-white"
          />
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-5 py-2 font-extrabold text-[#041024] cursor-pointer"
          >
            {busy ? 'Processing...' : `Execute ${kind}`}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
};

export const ConvertPointsModal: React.FC<{
  pointsBalance: number;
  onClose: () => void;
  onConvert: (pts: number) => Promise<void>;
}> = ({ pointsBalance, onClose, onConvert }) => {
  const [pts, setPts] = useState('1000');
  const [busy, setBusy] = useState(false);
  const ptsNum = Math.max(0, Math.round(Number(pts) || 0));
  const usdOut = ptsNum / 100;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (ptsNum <= 0) return;
    setBusy(true);
    try {
      await onConvert(ptsNum);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Convert Loyalty Points to USD"
      subtitle={`Rate: 100 pts = $1.00 USD · Available: ${pointsBalance.toLocaleString()} pts`}
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-4 text-xs">
        <div>
          <label className="block text-slate-400 mb-1">Points to Convert</label>
          <input
            type="number"
            min="100"
            step="100"
            max={pointsBalance}
            value={pts}
            onChange={(e) => setPts(e.target.value)}
            className="font-mono-num w-full rounded-xl border border-amber-400/30 bg-[#08132c] px-3.5 py-2.5 text-sm font-bold text-white"
          />
        </div>
        <div className="pb-subtile rounded-xl p-3 flex items-center justify-between">
          <span className="text-slate-300">Instant Wallet Settlement</span>
          <span className="font-mono-num text-sm font-extrabold text-emerald-400">
            +${formatMoney(usdOut)} USD
          </span>
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy || ptsNum <= 0 || ptsNum > pointsBalance}
            className="rounded-xl bg-gradient-to-r from-amber-400 to-yellow-300 px-5 py-2 font-extrabold text-[#1c1303] disabled:opacity-40 cursor-pointer"
          >
            {busy ? 'Converting...' : 'Convert to USD'}
          </button>
        </div>
      </form>
    </ModalFrame>
  );
};
