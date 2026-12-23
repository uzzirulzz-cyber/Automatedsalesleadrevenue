import React from 'react';
import type { TradeAssetSymbol, NavPage } from '../../types';
import type { MarketAsset } from '../../types';
import { formatCurrencyPrice } from '../../data/markets';
import { InteractiveAreaChart } from '../Charts';

interface DashboardExchangeProps {
  markets: Record<TradeAssetSymbol, MarketAsset>;
  selectedSymbol: TradeAssetSymbol;
  onSelectSymbol: (sym: TradeAssetSymbol) => void;
  onNavigate: (page: NavPage) => void;
  onOpenTrade: (side: 'buy' | 'sell', symbol: TradeAssetSymbol) => void;
}

export const DashboardExchange: React.FC<DashboardExchangeProps> = ({
  markets,
  selectedSymbol,
  onSelectSymbol,
  onNavigate,
  onOpenTrade,
}) => {
  const market = markets[selectedSymbol];
  const SYMBOLS: TradeAssetSymbol[] = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'];
  const isUp = market.change24h >= 0;

  return (
    <section className="pb-card card rounded-2xl p-4 xl:col-span-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <h2 className="font-heading text-[15px] font-bold text-white truncate">Digital Asset Exchange</h2>
            <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300 ring-1 ring-emerald-400/30 whitespace-nowrap">
              Coinbase Spot
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('trade')}
            className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition whitespace-nowrap cursor-pointer"
          >
            View Markets →
          </button>
        </div>

        {/* Asset Selector Tabs */}
        <div className="mt-3 flex items-center gap-1.5 border-b border-sky-400/10 pb-2.5 overflow-x-auto">
          {SYMBOLS.map((sym) => {
            const active = selectedSymbol === sym;
            return (
              <button
                key={sym}
                type="button"
                onClick={() => onSelectSymbol(sym)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-sky-500 text-white shadow-[0_0_12px_rgba(14,165,233,0.45)]'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {sym}
              </button>
            );
          })}
        </div>

        {/* Quote & Telemetry */}
        <div className="mt-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-xl font-black text-white shadow-lg"
              style={{
                background: `radial-gradient(circle at 30% 30%, ${market.color}, rgba(15,23,42,0.9))`,
                boxShadow: `0 0 18px ${market.color}44`,
              }}
            >
              {market.iconChar}
            </div>
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-slate-400">{market.symbol} / USD</div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono-num text-[22px] font-extrabold text-white">
                  {formatCurrencyPrice(market.price)}
                </span>
                {market.price > 0 && market.history.length > 1 && (
                  <span
                    className={`font-mono-num text-xs font-bold ${
                      isUp ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {isUp ? '↑' : '↓'} {isUp ? '+' : ''}
                    {market.change24h.toFixed(2)}%
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="text-right text-[11px] shrink-0 space-y-0.5">
            <div className="text-slate-400">
              Session High{' '}
              <span className="font-mono-num ml-1 font-semibold text-white">
                {formatCurrencyPrice(market.high24h)}
              </span>
            </div>
            <div className="text-slate-400">
              Session Low{' '}
              <span className="font-mono-num ml-1 font-semibold text-white">
                {formatCurrencyPrice(market.low24h)}
              </span>
            </div>
            <div className="text-slate-400">
              Feed <span className="font-mono-num ml-1 font-semibold text-sky-300">{market.volumeLabel}</span>
            </div>
          </div>
        </div>

        <div className="mt-2">
          {market.history.length > 0 ? (
            <InteractiveAreaChart
              data={market.history}
              color={isUp ? '#22c55e' : '#f43f5e'}
              gradientId="dashExchangeArea"
              height={118}
              formatValue={(v) => formatCurrencyPrice(v)}
            />
          ) : (
            <div className="flex h-[118px] items-center justify-center rounded-xl border border-dashed border-sky-400/15 text-xs text-slate-400">
              Fetching live Coinbase spot feed...
            </div>
          )}
        </div>
      </div>

      {/* Order Quick Actions */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => onOpenTrade('buy', selectedSymbol)}
          className="rounded-xl bg-gradient-to-r from-emerald-500 to-green-500 py-2 text-xs font-bold text-[#031a0d] shadow-[0_4px_14px_rgba(16,185,129,0.3)] hover:brightness-110 transition cursor-pointer whitespace-nowrap"
        >
          Buy
        </button>
        <button
          type="button"
          onClick={() => onOpenTrade('sell', selectedSymbol)}
          className="rounded-xl border border-sky-400/25 bg-[#0f1d3e] py-2 text-xs font-bold text-slate-100 hover:bg-sky-500/15 transition cursor-pointer whitespace-nowrap"
        >
          Sell
        </button>
        <button
          type="button"
          onClick={() => onNavigate('trade')}
          className="rounded-xl border border-sky-400/35 bg-gradient-to-r from-sky-600/35 to-blue-700/35 py-2 text-xs font-bold text-sky-100 hover:from-sky-500/45 hover:to-blue-600/45 transition cursor-pointer whitespace-nowrap"
        >
          Trade Now →
        </button>
      </div>
    </section>
  );
};
