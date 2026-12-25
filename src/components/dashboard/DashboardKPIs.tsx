import React from 'react';
import { TrendingUp, Users, Star, Crown, Rocket, Target } from 'lucide-react';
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
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
      {/* Total Treasury */}
      <button
        type="button"
        onClick={() => onNavigate('wallet')}
        className="pb-card pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400 ring-1 ring-sky-400/30">
            <TrendingUp className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-slate-300">Total Treasury</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-num text-[22px] font-bold tracking-tight text-white">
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-400 ring-1 ring-cyan-400/30">
            <Users className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-slate-300">Total Leads</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-num text-[22px] font-bold tracking-tight text-white">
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/40 shadow-[0_0_16px_rgba(251,191,36,0.25)]">
            <Star className="h-5 w-5 fill-amber-400 text-amber-300" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-amber-100/90">Points Balance</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="font-mono-num text-[22px] font-bold tracking-tight text-white">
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
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-500/20 text-indigo-300 ring-1 ring-indigo-400/30">
            <Rocket className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-slate-300">Campaigns & Outreach</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-num text-[22px] font-bold tracking-tight text-white">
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
        onClick={() => onNavigate('analytics')}
        className="pb-card-violet pb-card-hover card kpi w-full cursor-pointer rounded-2xl p-4 text-left sm:col-span-2 lg:col-span-1"
      >
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-500/20 text-blue-300 ring-1 ring-blue-400/30">
            <Target className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-xs font-medium text-slate-300">
              {cfConnected ? 'Settled sales (recorded)' : 'Revenue (30d)'}
            </div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="font-mono-num text-[22px] font-bold tracking-tight text-white">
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
