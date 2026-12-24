import React, { useState } from 'react';
import { ArrowRight, Loader2, Sparkles } from 'lucide-react';
import type { AiInsightReport, EcosystemState, NavPage } from '../../types';
import { RevenueComparisonChart } from '../Charts';

interface AnalyticsReportsViewProps {
  state: EcosystemState;
  aiReport: AiInsightReport | null;
  aiLoading: boolean;
  onRunAiBrief: () => Promise<void>;
  onNavigate: (page: NavPage) => void;
}

export const AnalyticsReportsView: React.FC<AnalyticsReportsViewProps> = ({
  state,
  aiReport,
  aiLoading,
  onRunAiBrief,
  onNavigate,
}) => {
  const [timeframe, setTimeframe] = useState<'daily' | 'weekly' | 'monthly'>('monthly');
  const points = state.revenueSeries[timeframe];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">Analytics &amp; AI Executive Reports</h1>
          <p className="text-xs text-slate-400">
            Financial performance, lead velocity, and live Gemini executive intelligence
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-xl border border-sky-400/20 bg-[#08132c] p-1 text-xs">
            {(['daily', 'weekly', 'monthly'] as const).map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`rounded-lg px-3 py-1.5 font-semibold capitalize cursor-pointer ${
                  timeframe === tf ? 'bg-sky-500 text-white' : 'text-slate-300 hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onRunAiBrief}
            disabled={aiLoading}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-violet-600 to-indigo-500 px-4 py-2 text-xs font-bold text-white hover:brightness-110 cursor-pointer disabled:opacity-60 whitespace-nowrap"
          >
            {aiLoading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>{aiLoading ? 'Analyzing...' : 'Generate Live AI Report'}</span>
          </button>
        </div>
      </div>

      {/* Live AI Executive Intelligence Panel */}
      <div className="pb-card-violet rounded-2xl p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-sky-300" />
            <h2 className="font-heading text-base font-bold text-white">
              PlayBeat AI Executive Intelligence
            </h2>
          </div>
          {aiReport && (
            <span className="font-mono-num text-[11px] text-sky-300">
              Synthesized {new Date(aiReport.generatedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        {aiReport ? (
          <div className="space-y-4">
            <p className="text-sm leading-relaxed text-slate-100">{aiReport.summary}</p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="pb-subtile rounded-xl p-3">
                <div className="text-xs text-slate-400">AI Lead Quality Index</div>
                <div className="font-mono-num mt-1 text-xl font-bold text-emerald-400">
                  {Math.round(aiReport.leadQualityPct)}%
                </div>
              </div>
              <div className="pb-subtile rounded-xl p-3">
                <div className="text-xs text-slate-400">Blended Campaign ROI</div>
                <div className="font-mono-num mt-1 text-xl font-bold text-sky-300">
                  {Math.round(aiReport.campaignRoiPct)}%
                </div>
              </div>
              <div className="pb-subtile rounded-xl p-3">
                <div className="text-xs text-slate-400">Projected Quarterly Growth</div>
                <div className="font-mono-num mt-1 text-xl font-bold text-violet-300">
                  +{Math.round(aiReport.projectedGrowthPct)}%
                </div>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
              {aiReport.recommendations.map((rec, idx) => (
                <div key={idx} className="pb-subtile rounded-xl p-3.5 flex flex-col justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white">{rec.title}</div>
                    <p className="mt-1 text-[11px] text-slate-300">{rec.impact}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const m = rec.module.toLowerCase();
                      if (m.includes('whatsapp')) onNavigate('whatsapp');
                      else if (m.includes('wallet')) onNavigate('wallet');
                      else if (m.includes('trade')) onNavigate('trade');
                      else if (m.includes('crm')) onNavigate('crm');
                      else if (m.includes('auto')) onNavigate('automation');
                      else onNavigate('leadpulse');
                    }}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
                  >
                    <span>Open {rec.module}</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-xl border border-sky-400/20 bg-[#08132d]/70 p-4">
            <div className="text-xs text-slate-300">
              Click <strong className="text-white">Generate Live AI Report</strong> to evaluate current
              treasury balances, campaign reply rates, CRM deal velocity, and infrastructure SLA.
            </div>
            <button
              type="button"
              onClick={onRunAiBrief}
              disabled={aiLoading}
              className="shrink-0 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-bold text-[#041024] hover:brightness-110 cursor-pointer"
            >
              Run Analysis Now
            </button>
          </div>
        )}
      </div>

      {/* Revenue vs Ops Chart */}
      <div className="pb-card rounded-2xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h2 className="font-heading text-sm font-bold text-white capitalize">
            {timeframe} Revenue vs Operating Spend
          </h2>
          <div className="flex items-center gap-4 text-xs text-slate-300">
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" /> Revenue
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-sm bg-violet-400" /> Operations Cost
            </span>
          </div>
        </div>
        <RevenueComparisonChart points={points} />
      </div>
    </div>
  );
};
