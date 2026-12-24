import React from 'react';
import { Pause, Play, Rocket, Workflow } from 'lucide-react';
import type { EcosystemState } from '../../types';

interface AutomationViewProps {
  state: EcosystemState;
  onToggleCampaign: (id: number) => Promise<void>;
  onToggleRule: (key: string) => Promise<void>;
  onLaunchCampaign: () => void;
}

export const AutomationView: React.FC<AutomationViewProps> = ({
  state,
  onToggleCampaign,
  onToggleRule,
  onLaunchCampaign,
}) => {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">
            Automation &amp; Campaign Orchestration
          </h1>
          <p className="text-xs text-slate-400">
            Control active omnichannel campaigns and real-time PlayBeat AI workflow triggers
          </p>
        </div>
        <button
          type="button"
          onClick={onLaunchCampaign}
          className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-green-500 px-4 py-2 text-xs font-bold text-[#031a0d] hover:brightness-110 cursor-pointer whitespace-nowrap"
        >
          <Rocket className="h-3.5 w-3.5" />
          <span>Launch New Campaign</span>
        </button>
      </div>

      {/* Campaigns Table */}
      <div className="pb-card rounded-2xl p-4">
        <h2 className="font-heading text-sm font-bold text-white mb-3">Active &amp; Scheduled Campaigns</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-sky-400/15 text-slate-400">
                <th className="py-2">Campaign Name</th>
                <th className="py-2">Sector / Region</th>
                <th className="py-2">Channel</th>
                <th className="py-2 text-right">Leads</th>
                <th className="py-2 text-right">Reply Rate</th>
                <th className="py-2 text-right">ROI</th>
                <th className="py-2">Status</th>
                <th className="py-2 text-right">Control</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sky-400/10">
              {state.campaigns.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-400">
                    No active campaigns scheduled yet. Click Launch New Campaign above to create one.
                  </td>
                </tr>
              ) : (
                state.campaigns.map((c) => {
                  const running = c.status === 'Running';
                  return (
                    <tr key={c.id} className="hover:bg-white/5">
                      <td className="py-3 font-semibold text-white">{c.name}</td>
                      <td className="py-3 text-slate-300">
                        {c.industry} · {c.region}
                      </td>
                      <td className="py-3 text-sky-300">{c.channel}</td>
                      <td className="font-mono-num py-3 text-right text-slate-200">
                        {c.leads.toLocaleString()}
                      </td>
                      <td className="font-mono-num py-3 text-right text-emerald-400">{c.replyRate}%</td>
                      <td className="font-mono-num py-3 text-right font-bold text-emerald-300">
                        {c.roiPct}%
                      </td>
                      <td className="py-3">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                            running ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'
                          }`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="py-3 text-right">
                        <button
                          type="button"
                          onClick={() => onToggleCampaign(c.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-sky-400/25 bg-[#08132c] px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-sky-500/20 cursor-pointer"
                        >
                          {running ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                          <span>{running ? 'Pause' : 'Resume'}</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Automation Rules */}
      <div className="pb-card rounded-2xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <Workflow className="h-4 w-4 text-sky-400" />
          <h2 className="font-heading text-sm font-bold text-white">Event-Driven AI Workflow Rules</h2>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {state.automationRules.map((rule) => (
            <div key={rule.key} className="pb-subtile rounded-xl p-4 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-white">{rule.name}</span>
                  <span className="font-mono-num rounded bg-sky-500/15 px-2 py-0.5 text-[10px] text-sky-300">
                    {rule.runsToday} runs today
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-300">{rule.description}</p>
                <div className="mt-2 font-mono-num text-[11px] text-slate-400">Trigger: {rule.trigger}</div>
              </div>

              <button
                type="button"
                onClick={() => onToggleRule(rule.key)}
                className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition cursor-pointer ${
                  rule.enabled
                    ? 'bg-emerald-500 text-[#031a0d] shadow-[0_0_12px_rgba(16,185,129,0.35)]'
                    : 'border border-slate-600 bg-slate-800 text-slate-300'
                }`}
              >
                {rule.enabled ? 'ON' : 'OFF'}
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
