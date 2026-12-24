import React, { useState } from 'react';
import { Award, CheckCircle2, Coins, Crown, Sparkles, Star } from 'lucide-react';
import { MEMBERSHIP_TIERS, resolveActiveTier } from '../../data/markets';
import { PolarGatewayPanel } from '../PolarGatewayPanel';
import type { EcosystemState } from '../../types';

interface PointsRewardsViewProps {
  state: EcosystemState;
  onEarnPoints: (pts: number, reason: string) => Promise<void>;
  onOpenConvertPoints: () => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefreshState: () => Promise<void>;
}

export const PointsRewardsView: React.FC<PointsRewardsViewProps> = ({
  state,
  onEarnPoints,
  onOpenConvertPoints,
  onNotify,
  onRefreshState,
}) => {
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const progressPct = Math.min(100, Math.round((state.points.balance / 25000) * 100));
  const activeTier = resolveActiveTier(state.points.balance);

  const runEarn = async (key: string, pts: number, reason: string) => {
    setBusyKey(key);
    try {
      await onEarnPoints(pts, reason);
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">Points &amp; Loyalty Rewards</h1>
          <p className="text-xs text-slate-400">
            Membership rewards ledger &amp; verified Polar.sh billing integration
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenConvertPoints}
          className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-amber-400 to-yellow-300 px-4 py-2 text-xs font-extrabold text-[#1c1303] hover:brightness-110 cursor-pointer whitespace-nowrap"
        >
          <Coins className="h-4 w-4" />
          <span>Convert Points to USD</span>
        </button>
      </div>

      {/* Tier Banner + Tiers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="pb-card-gold rounded-2xl p-5 lg:col-span-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-xs font-bold text-amber-300 uppercase tracking-wider">
                <Crown className="h-4 w-4" />
                Active Tier: {activeTier.name}
              </span>
              <span className="font-mono-num rounded-md bg-amber-400/20 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                {activeTier.multiplier.toFixed(1)}x
              </span>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-mono-num text-3xl font-extrabold text-white">
                {state.points.balance.toLocaleString()}
              </span>
              <span className="text-sm font-semibold text-amber-200">pts available</span>
            </div>
            <div className="font-mono-num mt-1 text-xs text-amber-100/80">
              Pending: {state.points.pending.toLocaleString()} pts · Redeemed:{' '}
              {state.points.redeemed.toLocaleString()} pts
            </div>
          </div>

          <div className="mt-5">
            <div className="flex justify-between text-[11px] text-amber-100/90 mb-1.5">
              <span>Progress to Platinum Executive (25,000 pts)</span>
              <span className="font-mono-num font-bold">{progressPct}%</span>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-black/40">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-yellow-200"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="pb-card rounded-2xl p-4 lg:col-span-7">
          <h2 className="font-heading text-sm font-bold text-white mb-3">Membership Tiers &amp; Actions</h2>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 mb-3">
            {MEMBERSHIP_TIERS.map((tier) => {
              const isCurrent = tier.name === activeTier.name;
              return (
                <div
                  key={tier.name}
                  className={`rounded-xl p-3 text-xs border ${
                    isCurrent ? 'border-amber-400/50 bg-amber-500/10' : 'border-sky-400/15 bg-[#08132c]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white">{tier.name}</span>
                    <span className="font-mono-num text-[11px] text-amber-300">
                      {tier.minPts.toLocaleString()}+ pts
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-300">{tier.perk}</p>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-sky-400/10">
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => runEarn('e1', 150, 'Completed Enterprise NPS Survey')}
              className="flex items-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 cursor-pointer"
            >
              <Star className="h-3.5 w-3.5 text-amber-300" />
              <span>+150 pts Survey</span>
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => runEarn('e2', 500, 'Partner Referral Verified')}
              className="flex items-center gap-1.5 rounded-xl border border-emerald-400/25 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
              <span>+500 pts Partner Referral</span>
            </button>
            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => runEarn('e3', 25, 'Daily Executive Check-In')}
              className="flex items-center gap-1.5 rounded-xl border border-violet-400/25 bg-violet-500/15 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-500/25 cursor-pointer"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-violet-300" />
              <span>+25 pts Daily Streak</span>
            </button>
          </div>
        </div>
      </div>

      {/* Verified Polar Catalog + Points Ledger */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="xl:col-span-7">
          <PolarGatewayPanel onNotify={onNotify} onRefreshState={onRefreshState} />
        </div>

        <div className="pb-card rounded-2xl p-4 xl:col-span-5">
          <div className="flex items-center gap-2 mb-3">
            <Award className="h-4 w-4 text-sky-400" />
            <h2 className="font-heading text-sm font-bold text-white">Points Activity Ledger</h2>
          </div>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {state.points.ledger.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sky-400/15 p-6 text-center text-xs text-slate-400">
                No points ledger transactions recorded yet.
              </div>
            ) : (
              state.points.ledger.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2.5 text-xs"
                >
                  <div className="min-w-0 pr-2">
                    <div className="truncate font-semibold text-white">{item.reason}</div>
                    <div className="font-mono-num text-[10.5px] text-slate-400">
                      {item.id} · {item.time}
                    </div>
                  </div>
                  <span
                    className={`font-mono-num shrink-0 font-bold ${
                      item.type === 'credit' ? 'text-emerald-400' : 'text-amber-300'
                    }`}
                  >
                    {item.type === 'credit' ? `+${item.pts}` : item.pts} pts
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
