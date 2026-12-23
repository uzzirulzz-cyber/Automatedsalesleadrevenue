import React from 'react';
import { Wallet, ArrowDownToLine, ArrowUpFromLine, ArrowLeftRight } from 'lucide-react';
import type { EcosystemState, CloudflareEcosystemData, TradeAssetSymbol, NavPage } from '../../types';
import type { MarketAsset } from '../../types';
import { formatMoney, formatCurrencyPrice } from '../../data/markets';

interface DashboardWalletProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  markets: Record<TradeAssetSymbol, MarketAsset>;
  onNavigate: (page: NavPage) => void;
  onOpenWalletModal: (kind: 'deposit' | 'withdraw' | 'transfer') => void;
}

export const DashboardWallet: React.FC<DashboardWalletProps> = ({
  state,
  cfEcosystem,
  markets,
  onNavigate,
  onOpenWalletModal,
}) => {
  const totalBalance = state.wallet.usd;
  const tronRail = cfEcosystem?.wallets.rails.find((r) => r.type === 'tron_trc20');

  const assets: Array<{
    sym: string;
    icon: string;
    color: string;
    price: string;
    qty: string;
  }> = [
    {
      sym: 'BTC',
      icon: '₿',
      color: '#F7931A',
      price: formatCurrencyPrice(markets.BTC.price),
      qty: `${(state.wallet.assets.BTC || 0).toFixed(4)} BTC`,
    },
    {
      sym: 'USDT',
      icon: '₮',
      color: '#26A17B',
      price: '$1.00',
      qty: `${(state.wallet.assets.USDT || 0).toFixed(2)} USDT`,
    },
    {
      sym: 'ETH',
      icon: 'Ξ',
      color: '#627EEA',
      price: formatCurrencyPrice(markets.ETH.price),
      qty: `${(state.wallet.assets.ETH || 0).toFixed(4)} ETC`,
    },
  ];

  return (
    <section className="pb-card card rounded-2xl p-4 xl:col-span-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
              <Wallet className="h-4 w-4" />
            </div>
            <h2 className="font-heading text-[15px] font-bold text-white">Wallet & Payments</h2>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('wallet')}
            className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition whitespace-nowrap cursor-pointer"
          >
            View Wallet →
          </button>
        </div>

        <div className="mt-3 flex items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-400 to-blue-600 text-[#041024] shadow-[0_0_20px_rgba(56,189,248,0.35)]">
            <Wallet className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <div className="font-mono-num text-[24px] font-extrabold tracking-tight text-white leading-none">
              ${formatMoney(totalBalance)}
            </div>
            <div className="mt-1 text-xs text-slate-400 truncate">
              {tronRail
                ? `TRC-20: ${tronRail.addressOrAccount.slice(0, 8)}…${tronRail.addressOrAccount.slice(-6)}`
                : `Available USD Cash: $${formatMoney(state.wallet.usd)}`}
            </div>
          </div>
        </div>

        <div className="mt-3.5 grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => onOpenWalletModal('deposit')}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-500 py-2 text-xs font-bold text-[#041024] hover:brightness-110 transition cursor-pointer whitespace-nowrap"
          >
            <ArrowDownToLine className="h-3.5 w-3.5" />
            <span>Deposit</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenWalletModal('withdraw')}
            className="flex items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-[#0f1d3e] py-2 text-xs font-bold text-slate-100 hover:bg-sky-500/15 transition cursor-pointer whitespace-nowrap"
          >
            <ArrowUpFromLine className="h-3.5 w-3.5" />
            <span>Withdraw</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenWalletModal('transfer')}
            className="flex items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-600 py-2 text-xs font-bold text-white hover:brightness-110 transition cursor-pointer whitespace-nowrap"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            <span>Transfer</span>
          </button>
        </div>

        <div className="mt-3 divide-y divide-sky-400/10 text-xs">
          {assets.map((row) => (
            <div
              key={row.sym}
              onClick={() => onNavigate('wallet')}
              className="flex items-center justify-between py-2 cursor-pointer hover:bg-white/5 px-1 rounded transition"
            >
              <div className="flex items-center gap-2.5">
                <span
                  className="flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold text-white"
                  style={{ backgroundColor: row.color }}
                >
                  {row.icon}
                </span>
                <span className="font-semibold text-white">{row.sym}</span>
              </div>
              <span className="font-mono-num font-semibold text-slate-200">{row.price}</span>
              <span className="font-mono-num text-[11px] font-semibold text-sky-300">{row.qty}</span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
};
