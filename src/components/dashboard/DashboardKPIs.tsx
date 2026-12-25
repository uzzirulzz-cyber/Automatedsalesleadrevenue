import React from 'react';
import { Crown } from 'lucide-react';
import type { EcosystemState, CloudflareEcosystemData, TradeAssetSymbol, NavPage } from '../../types';
import type { MarketAsset } from '../../types';
import { formatMoney } from '../../data/markets';
import { resolveActiveTier } from '../../data/markets';

interface DashboardKPIsProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  markets: Record<TradeAssetSymbol, MarketAsset>;
  onNavigate: (page: NavPage) => void;
  onOpenCampaignModal: () => void;
}

export const DashboardKPIs: React.FC<DashboardKPIsProps> = ({
  state,
  cfEcosystem,
  onNavigate,
  onOpenCampaignModal,
}) => {
  const totalBalance = state.wallet.usd;
  const cfConnected = Boolean(cfEcosystem?.configured);

  const totalLeads = state.leads.length;
  const verifiedLeads = state.leads.filter((l) => l.enriched || l.whatsappVerified).length;

  const runningCampaignsCount = state.campaigns.filter((c) => c.status === 'Running').length;
  const activeCampaignsTotal = state.campaigns.length;
  const cfOutreachCount = cfEcosystem?.crm.outreach.length || 0;
  const cfQuotesCount = cfEcosystem?.crm.quotes.length || 0;

  const activeTier = resolveActiveTier(state.points.balance);

  return (
    <div className="premium-kpi-grid grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {/* Total Treasury */}
      <button
        type="button"
        onClick={() => onNavigate('wallet')}
        className="pb-card pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="premium-kpi-label text-xs font-medium text-slate-300">Treasury (USD)</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="premium-kpi-value font-mono-num text-[22px] font-bold tracking-tight text-white">
                ${formatMoney(totalBalance)}
              </span>
            </div>
            <div className="font-mono-num mt-1.5 truncate text-[11px] text-slate-400">
              USD ${formatMoney(state.wallet.usd)} · {(state.wallet.assets.USDT || 0).toFixed(2)} USDT
            </div>
          </div>
        </div>
      </button>

      {/* Total Leads */}
      <button
        type="button"
        onClick={() => onNavigate('leadpulse')}
        className="pb-card pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="premium-kpi-label text-xs font-medium text-slate-300">CRM Leads</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="premium-kpi-value font-mono-num text-[22px] font-bold tracking-tight text-white">
                {totalLeads.toLocaleString()}
              </span>
              <span className="text-[10.5px] font-semibold text-sky-300">
                {cfConnected ? 'Cloudflare D1' : 'Local'}
              </span>
            </div>
            <div className="font-mono-num mt-1.5 text-[11px] text-slate-300">
              Enriched: <span className="text-white font-semibold">{verifiedLeads.toLocaleString()}</span>
            </div>
          </div>
        </div>
      </button>

      {/* Points Balance (Gold Card) */}
      <div className="pb-card-gold pb-card-hover card kpi gold rounded-2xl p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="premium-kpi-label text-xs font-medium text-amber-100/90">Points Balance</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="premium-kpi-value font-mono-num text-[22px] font-bold tracking-tight text-white">
                {state.points.balance.toLocaleString()}
              </span>
              <span className="text-xs font-semibold text-amber-200">pts</span>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1 text-[11px] font-medium text-amber-300 whitespace-nowrap truncate">
                <Crown className="h-3 w-3 shrink-0" />
                {activeTier.name}
              </span>
              <button
                type="button"
                onClick={() => onNavigate('points')}
                className="rounded-lg bg-gradient-to-r from-amber-400 to-yellow-300 px-2 py-0.5 text-[10.5px] font-bold text-[#1c1303] hover:brightness-110 transition whitespace-nowrap cursor-pointer"
              >
                Billing & Perks →
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Campaigns & Outreach */}
      <button
        type="button"
        onClick={onOpenCampaignModal}
        className="pb-card pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="premium-kpi-label text-xs font-medium text-slate-300">Campaigns & Outreach</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="premium-kpi-value font-mono-num text-[22px] font-bold tracking-tight text-white">
                {activeCampaignsTotal}
              </span>
              <span className="font-mono-num text-[11px] font-semibold text-sky-300">
                {cfOutreachCount} CF outreach
              </span>
            </div>
            <div className="font-mono-num mt-1.5 text-[11px] text-slate-300">
              Running: <span className="text-white font-semibold">{runningCampaignsCount}</span> · Quotes:{' '}
              <span className="text-white font-semibold">{cfQuotesCount}</span>
            </div>
          </div>
        </div>
      </button>

      {/* Revenue (30d) */}
      <button
        type="button"
        onClick={() => onNavigate('revenueflow')}
        className="pb-card-violet pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left sm:col-span-2 lg:col-span-1"
      >
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="premium-kpi-label text-xs font-medium text-slate-300">
              {cfConnected ? 'Verified Settlements' : 'Local revenue (30d)'}
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="premium-kpi-value font-mono-num text-[22px] font-bold tracking-tight text-white">
                $
                {formatMoney(
                  cfConnected ? cfEcosystem?.wallets.settledUsdOrders || 0 : state.settings.baseRevenue30d,
                )}
              </span>
            </div>
            {cfConnected && (
              <div className="font-mono-num text-[11px] text-slate-300">
                Verified invoice transfers: {(cfEcosystem?.wallets.verifiedUsdtBalance || 0).toFixed(2)} USDT
              </div>
            )}
          </div>
        </div>
      </button>
    </div>
  );
};
