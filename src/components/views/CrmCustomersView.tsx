import React from 'react';
import { Edit3, Plus } from 'lucide-react';
import type { EcosystemState, Lead, LeadStage } from '../../types';

interface CrmCustomersViewProps {
  state: EcosystemState;
  onAddLead: () => void;
  onEditLead: (lead: Lead) => void;
  onStageChange: (id: number, stage: LeadStage) => Promise<void>;
}

const PIPELINE_STAGES: LeadStage[] = ['New', 'Contacted', 'Qualified', 'Proposal', 'Won'];

export const CrmCustomersView: React.FC<CrmCustomersViewProps> = ({
  state,
  onAddLead,
  onEditLead,
  onStageChange,
}) => {
  const openPipelineValue = state.leads
    .filter((l) => l.stage !== 'Lost' && l.stage !== 'Won')
    .reduce((acc, l) => acc + l.dealValue, 0);
  const wonValue = state.leads.filter((l) => l.stage === 'Won').reduce((acc, l) => acc + l.dealValue, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">CRM &amp; Customer Pipeline</h1>
          <p className="text-xs text-slate-400">
            Interactive Cloudflare D1 revenue pipeline, deal tracking, and stage transitions
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="pb-subtile rounded-xl px-3 py-2 text-xs font-mono-num">
            Open Pipeline:{' '}
            <span className="font-bold text-sky-300">${openPipelineValue.toLocaleString()}</span>
          </div>
          <div className="pb-subtile rounded-xl px-3 py-2 text-xs font-mono-num">
            Closed Won: <span className="font-bold text-emerald-400">${wonValue.toLocaleString()}</span>
          </div>
          <button
            type="button"
            onClick={onAddLead}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-3.5 py-2 text-xs font-bold text-[#041024] hover:brightness-110 cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New Deal</span>
          </button>
        </div>
      </div>

      {/* Kanban Pipeline Columns */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-5">
        {PIPELINE_STAGES.map((stage) => {
          const cards = state.leads.filter((l) => l.stage === stage);
          const colTotal = cards.reduce((s, c) => s + c.dealValue, 0);
          return (
            <div key={stage} className="pb-card rounded-2xl p-3 flex flex-col gap-2.5 min-h-[380px]">
              <div className="flex items-center justify-between border-b border-sky-400/15 pb-2">
                <div>
                  <div className="font-heading text-xs font-bold text-white">{stage}</div>
                  <div className="font-mono-num text-[10.5px] text-sky-300">${colTotal.toLocaleString()}</div>
                </div>
                <span className="font-mono-num rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                  {cards.length}
                </span>
              </div>

              <div className="space-y-2 flex-1">
                {cards.map((lead) => (
                  <div
                    key={lead.id}
                    className="pb-subtile rounded-xl p-3 space-y-2 hover:border-sky-400/40 transition"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold text-white">{lead.name}</div>
                        <div className="truncate text-[11px] text-slate-400">{lead.company}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onEditLead(lead)}
                        className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
                        aria-label="Edit deal"
                      >
                        <Edit3 className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-mono-num font-bold text-emerald-400">
                        ${lead.dealValue.toLocaleString()}
                      </span>
                      <span className="font-mono-num text-sky-300">Score {lead.score}</span>
                    </div>
                    <select
                      value={lead.stage}
                      onChange={(e) => onStageChange(lead.id, e.target.value as LeadStage)}
                      className="w-full rounded-lg border border-sky-400/20 bg-[#071127] px-2 py-1 text-[10.5px] text-slate-200 focus:outline-none"
                    >
                      {(['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'] as LeadStage[]).map(
                        (s) => (
                          <option key={s} value={s}>
                            Move to: {s}
                          </option>
                        ),
                      )}
                    </select>
                  </div>
                ))}
                {cards.length === 0 && (
                  <div className="rounded-xl border border-dashed border-sky-400/15 p-4 text-center text-[11px] text-slate-500">
                    No deals in {stage}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
