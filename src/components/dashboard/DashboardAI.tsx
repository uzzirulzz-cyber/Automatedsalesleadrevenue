import React from 'react';
import { Bot, Loader2, Sparkles } from 'lucide-react';
import type { EcosystemState, CloudflareEcosystemData, AiInsightReport, NavPage } from '../../types';

interface DashboardAIProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  aiReport: AiInsightReport | null;
  aiLoading: boolean;
  onNavigate: (page: NavPage) => void;
  onRunAiBrief: () => void;
}

export const DashboardAI: React.FC<DashboardAIProps> = ({
  state,
  aiReport,
  aiLoading,
  onNavigate,
  onRunAiBrief,
}) => {
  const totalLeads = state.leads.length;
  const pipelineUsd = state.leads.reduce((s, l) => s + l.dealValue, 0);
  const avgLeadScore =
    totalLeads > 0 ? Math.round(state.leads.reduce((s, l) => s + l.score, 0) / totalLeads) : 0;
  const leadQualityPct = aiReport ? Math.round(aiReport.leadQualityPct) : avgLeadScore;
  const campaignRoiPct = aiReport
    ? Math.round(aiReport.campaignRoiPct)
    : state.campaigns.length > 0
      ? Math.round(state.campaigns.reduce((s, c) => s + c.roiPct, 0) / state.campaigns.length)
      : 0;
  const growthTrendPct = aiReport ? Math.round(aiReport.projectedGrowthPct) : 0;

  return (
    <section className="pb-card card rounded-2xl p-4 xl:col-span-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-violet-500/20 text-violet-300">
              <Bot className="h-4 w-4" />
            </div>
            <h2 className="font-heading text-[15px] font-bold text-white truncate">
              AI Analytics & Insights
            </h2>
            <span className="rounded-md bg-sky-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-sky-300 ring-1 ring-sky-400/30">
              Gemini
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('analytics')}
            className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition whitespace-nowrap cursor-pointer"
          >
            View Report →
          </button>
        </div>

        <div className="mt-3 grid grid-cols-12 gap-3 items-center">
          <div className="col-span-5 flex items-center justify-center">
            <button
              type="button"
              onClick={onRunAiBrief}
              disabled={aiLoading}
              title="Click to generate live AI intelligence brief"
              className="group relative flex h-28 w-28 items-center justify-center rounded-2xl border border-sky-400/35 bg-[#071433] shadow-[0_0_32px_rgba(56,189,248,0.28)] hover:border-sky-300/60 transition cursor-pointer"
            >
              <div className="ai-orbit-ring absolute inset-2 rounded-xl border border-dashed border-sky-400/40" />
              <div className="flex h-14 w-14 flex-col items-center justify-center rounded-xl bg-gradient-to-br from-sky-400 to-indigo-600 text-white shadow-[0_0_24px_rgba(56,189,248,0.65)]">
                {aiLoading ? (
                  <Loader2 className="h-6 w-6 animate-spin" />
                ) : (
                  <span className="font-heading text-lg font-black tracking-wide">AI</span>
                )}
              </div>
            </button>
          </div>

          <div className="col-span-7 space-y-2.5">
            <div className="flex items-center gap-2 text-xs">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="text-slate-300">Avg Lead Score:</span>
              <span className="font-mono-num font-bold text-emerald-400">
                {leadQualityPct > 0 ? `${leadQualityPct}%` : '—'}
              </span>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="text-slate-300">Pipeline Value:</span>
              <span className="font-mono-num font-bold text-sky-300">${pipelineUsd.toLocaleString()}</span>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
              <span className="text-slate-300">{aiReport ? 'Growth Proj:' : 'Campaign ROI:'}</span>
              <span className="font-mono-num font-bold text-emerald-400">
                {aiReport ? `+${growthTrendPct}%` : campaignRoiPct > 0 ? `${campaignRoiPct}%` : 'Run AI'}
              </span>
            </div>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onRunAiBrief}
        disabled={aiLoading}
        className="mt-3 flex w-full items-center gap-3 rounded-xl border border-indigo-400/30 bg-gradient-to-r from-[#161e4e]/90 to-[#11264f]/90 px-3.5 py-2.5 text-left hover:border-sky-400/50 transition cursor-pointer"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-500/30 text-sky-300">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-white truncate">
            {aiReport ? aiReport.summary : 'Run Gemini analysis across live Cloudflare CRM & Wallet data'}
          </div>
          <div className="text-[10.5px] text-sky-300">
            {aiLoading ? 'Synthesizing live telemetry...' : 'Click to run live AI executive analysis →'}
          </div>
        </div>
      </button>
    </section>
  );
};

function CheckCircle2({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}
