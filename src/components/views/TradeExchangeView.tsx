import React, { useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { formatCurrencyPrice, formatMoney } from '../../data/markets';
import type { EcosystemState, MarketAsset, TradeAssetSymbol } from '../../types';
import { InteractiveAreaChart } from '../Charts';

const TRADE_SYMBOLS: TradeAssetSymbol[] = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'];

interface TradeExchangeViewProps {
  state: EcosystemState;
  markets: Record<TradeAssetSymbol, MarketAsset>;
  selectedSymbol: TradeAssetSymbol;
  onSelectSymbol: (sym: TradeAssetSymbol) => void;
  onSubmitTrade: (
    side: 'buy' | 'sell',
    symbol: TradeAssetSymbol,
    qty: number,
    unitPrice: number,
  ) => Promise<void>;
}

export const TradeExchangeView: React.FC<TradeExchangeViewProps> = ({
  state,
  markets,
  selectedSymbol,
  onSelectSymbol,
  onSubmitTrade,
}) => {
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [quantity, setQuantity] = useState<string>('0.05');
  const [submitting, setSubmitting] = useState(false);

  const market = markets[selectedSymbol];
  const qtyNum = Math.max(0, Number(quantity) || 0);
  const estTotal = qtyNum * market.price;
  const currentHolding = state.wallet.assets[selectedSymbol] || 0;
  const tradeTxs = state.txs.filter((t) => t.type === 'trade');

  const handleQuickPct = (pct: number) => {
    if (side === 'buy') {
      if (market.price <= 0) {
        setQuantity('0');
        return;
      }
      const allocUsd = state.wallet.usd * pct;
      const q = allocUsd / market.price;
      setQuantity(q > 0 ? q.toFixed(4) : '0');
    } else {
      const q = currentHolding * pct;
      setQuantity(q > 0 ? q.toFixed(4) : '0');
    }
  };

  const handleExecute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (qtyNum <= 0 || market.price <= 0) return;
    setSubmitting(true);
    try {
      await onSubmitTrade(side, selectedSymbol, qtyNum, market.price);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">Trade &amp; Digital Asset Exchange</h1>
          <p className="text-xs text-slate-400">
            Live Coinbase spot market feed connected to your PlayBeat Treasury wallet
          </p>
        </div>
        <div className="flex items-center gap-3 rounded-xl border border-sky-400/20 bg-[#0b1736] px-3.5 py-2 text-xs">
          <span className="text-slate-400">Buying Power:</span>
          <span className="font-mono-num font-bold text-emerald-400">
            ${formatMoney(state.wallet.usd)} USD
          </span>
        </div>
      </div>

      {/* Market Selector Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {TRADE_SYMBOLS.map((sym) => {
          const m = markets[sym];
          const active = sym === selectedSymbol;
          const up = m.change24h >= 0;
          return (
            <button
              key={sym}
              type="button"
              onClick={() => onSelectSymbol(sym)}
              className={`pb-card rounded-2xl p-3.5 text-left transition cursor-pointer ${
                active ? 'ring-2 ring-sky-400/70 bg-sky-500/10' : 'hover:border-sky-400/40'
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-heading text-sm font-bold text-white">{m.symbol}/USD</span>
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold text-white"
                  style={{ backgroundColor: m.color }}
                >
                  {m.iconChar}
                </span>
              </div>
              <div className="font-mono-num mt-2 text-lg font-bold text-white">
                {formatCurrencyPrice(m.price)}
              </div>
              <div
                className={`font-mono-num mt-0.5 flex items-center gap-1 text-xs font-semibold ${
                  m.history.length < 2 ? 'text-slate-400' : up ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {m.history.length >= 2 ? (
                  <>
                    {up ? (
                      <ArrowUpRight className="h-3.5 w-3.5" />
                    ) : (
                      <ArrowDownRight className="h-3.5 w-3.5" />
                    )}
                    {up ? '+' : ''}
                    {m.change24h.toFixed(2)}%
                  </>
                ) : (
                  <span>Coinbase Spot</span>
                )}
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Chart + Order Ticket */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="pb-card rounded-2xl p-5 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-sky-400/15 pb-4">
            <div className="flex items-center gap-3">
              <div
                className="flex h-11 w-11 items-center justify-center rounded-full text-xl font-black text-white"
                style={{ backgroundColor: market.color }}
              >
                {market.iconChar}
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-heading text-lg font-bold text-white">
                    {market.name} ({market.symbol}/USD)
                  </span>
                  <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                    Coinbase Spot Feed
                  </span>
                </div>
                <div className="font-mono-num text-xs text-slate-400">
                  Your Position:{' '}
                  <span className="text-sky-300 font-semibold">
                    {currentHolding.toFixed(4)} {market.symbol}
                  </span>{' '}
                  (${formatMoney(currentHolding * market.price)})
                </div>
              </div>
            </div>

            <div className="flex gap-5 text-xs">
              <div>
                <div className="text-slate-400">Session High</div>
                <div className="font-mono-num font-bold text-white">
                  {formatCurrencyPrice(market.high24h)}
                </div>
              </div>
              <div>
                <div className="text-slate-400">Session Low</div>
                <div className="font-mono-num font-bold text-white">{formatCurrencyPrice(market.low24h)}</div>
              </div>
              <div>
                <div className="text-slate-400">Source</div>
                <div className="font-mono-num font-bold text-sky-300">{market.volumeLabel}</div>
              </div>
            </div>
          </div>

          <div className="mt-4">
            {market.history.length > 0 ? (
              <InteractiveAreaChart
                data={market.history}
                color={market.change24h >= 0 ? '#22c55e' : '#f43f5e'}
                gradientId="tradeTerminalArea"
                height={230}
                formatValue={(v) => formatCurrencyPrice(v)}
              />
            ) : (
              <div className="flex h-[230px] items-center justify-center rounded-xl border border-dashed border-sky-400/15 text-xs text-slate-400">
                Waiting for live Coinbase spot feed ticks...
              </div>
            )}
          </div>
        </div>

        {/* Order Execution Ticket */}
        <form
          onSubmit={handleExecute}
          className="pb-card rounded-2xl p-5 xl:col-span-4 flex flex-col justify-between"
        >
          <div>
            <h2 className="font-heading text-base font-bold text-white">Order Execution</h2>
            <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-[#060f24] p-1 border border-sky-400/15">
              <button
                type="button"
                onClick={() => setSide('buy')}
                className={`rounded-lg py-2 text-xs font-bold transition cursor-pointer ${
                  side === 'buy' ? 'bg-emerald-500 text-[#031a0d] shadow' : 'text-slate-300 hover:text-white'
                }`}
              >
                Buy {selectedSymbol}
              </button>
              <button
                type="button"
                onClick={() => setSide('sell')}
                className={`rounded-lg py-2 text-xs font-bold transition cursor-pointer ${
                  side === 'sell' ? 'bg-rose-500 text-white shadow' : 'text-slate-300 hover:text-white'
                }`}
              >
                Sell {selectedSymbol}
              </button>
            </div>

            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="block text-slate-400 mb-1">Live Spot Price</label>
                <div className="font-mono-num rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 font-semibold text-white">
                  {formatCurrencyPrice(market.price)} USD
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-400">Quantity ({selectedSymbol})</label>
                  <span className="font-mono-num text-[11px] text-slate-400">
                    {side === 'buy'
                      ? `Max ${market.price > 0 ? (state.wallet.usd / market.price).toFixed(4) : '0.0000'}`
                      : `Avail ${currentHolding.toFixed(4)}`}
                  </span>
                </div>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                  className="font-mono-num w-full rounded-xl border border-sky-400/25 bg-[#08132c] px-3.5 py-2.5 text-sm font-bold text-white focus:border-sky-400 focus:outline-none"
                />
                <div className="mt-2 grid grid-cols-4 gap-1.5">
                  {[0.25, 0.5, 0.75, 1].map((pct) => (
                    <button
                      key={pct}
                      type="button"
                      onClick={() => handleQuickPct(pct)}
                      className="font-mono-num rounded-lg border border-sky-400/20 bg-sky-500/10 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/20 cursor-pointer"
                    >
                      {pct * 100}%
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-sky-400/15 bg-[#08132c]/90 p-3 space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-400">Estimated Total</span>
                  <span className="font-mono-num font-bold text-white">${formatMoney(estTotal)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-400">Settlement Fee</span>
                  <span className="font-mono-num text-emerald-400">$0.00</span>
                </div>
              </div>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting || qtyNum <= 0 || market.price <= 0}
            className={`mt-4 w-full rounded-xl py-3 text-xs font-extrabold transition cursor-pointer disabled:opacity-50 ${
              side === 'buy'
                ? 'bg-gradient-to-r from-emerald-500 to-green-500 text-[#031a0d] shadow-[0_4px_16px_rgba(16,185,129,0.3)]'
                : 'bg-gradient-to-r from-rose-500 to-red-600 text-white shadow-[0_4px_16px_rgba(244,63,94,0.3)]'
            }`}
          >
            {submitting
              ? 'Settling Order...'
              : `${side === 'buy' ? 'Buy' : 'Sell'} ${qtyNum || 0} ${selectedSymbol} Now`}
          </button>
        </form>
      </div>

      {/* Holdings & Order History */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="pb-card rounded-2xl p-4">
          <h3 className="font-heading text-sm font-bold text-white mb-3">Custody Asset Balances</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/15 text-slate-400">
                  <th className="py-2 font-medium">Asset</th>
                  <th className="py-2 font-medium text-right">Holdings</th>
                  <th className="py-2 font-medium text-right">Live Price</th>
                  <th className="py-2 font-medium text-right">USD Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sky-400/10">
                {TRADE_SYMBOLS.map((sym) => {
                  const qty = state.wallet.assets[sym] || 0;
                  const price = markets[sym].price;
                  return (
                    <tr key={sym} className="hover:bg-white/5">
                      <td className="py-2.5 font-semibold text-white">{sym}</td>
                      <td className="font-mono-num py-2.5 text-right text-slate-200">{qty.toFixed(4)}</td>
                      <td className="font-mono-num py-2.5 text-right text-slate-300">
                        {formatCurrencyPrice(price)}
                      </td>
                      <td className="font-mono-num py-2.5 text-right font-semibold text-emerald-300">
                        ${formatMoney(qty * price)}
                      </td>
                    </tr>
                  );
                })}
                <tr className="hover:bg-white/5">
                  <td className="py-2.5 font-semibold text-white">USDT (TRC-20)</td>
                  <td className="font-mono-num py-2.5 text-right text-slate-200">
                    {(state.wallet.assets.USDT || 0).toFixed(2)}
                  </td>
                  <td className="font-mono-num py-2.5 text-right text-slate-300">$1.00</td>
                  <td className="font-mono-num py-2.5 text-right font-semibold text-emerald-300">
                    ${formatMoney(state.wallet.assets.USDT || 0)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div className="pb-card rounded-2xl p-4">
          <h3 className="font-heading text-sm font-bold text-white mb-3">Recent Exchange Executions</h3>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {tradeTxs.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">No trade executions yet.</p>
            ) : (
              tradeTxs.map((tx) => (
                <div
                  key={tx.id}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2.5 text-xs"
                >
                  <div>
                    <div className="font-semibold text-white">{tx.note}</div>
                    <div className="font-mono-num text-[11px] text-slate-400">
                      {tx.id} · {tx.time}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-num font-bold text-sky-300">${formatMoney(tx.amount)}</div>
                    <div className="text-[10.5px] text-emerald-400 capitalize">{tx.status}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
