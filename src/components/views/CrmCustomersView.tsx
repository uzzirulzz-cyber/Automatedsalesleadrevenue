import React, { useEffect, useState } from 'react';
import { Edit3, Plus } from 'lucide-react';
import type { CrmPipelineCard, DealStage, EcosystemState, Lead, LeadStage } from '../../types';
import { groupCrmSourceRows, summarizeCrmPipeline, sumPipelineByCurrency } from '../../lib/crmPipeline';

import { flowApi } from '../../lib/flowApi';
import { errorMessage } from '../../lib/errorMessage';

interface CrmCustomersViewProps {
  state: EcosystemState;
  onAddLead: () => void;
  onEditLead: (lead: Lead) => void;
  onStageChange: (id: number, stage: LeadStage) => Promise<void>;
  onOpenSalesWorker: () => void;
}

const STAGES: Array<{ stage: DealStage; label: string }> = [
  { stage: 'prospecting', label: 'Prospecting' },
  { stage: 'qualified', label: 'Qualified' },
  { stage: 'quoted', label: 'Quoted' },
  { stage: 'awaiting_payment', label: 'Awaiting payment' },
  { stage: 'closed_won', label: 'Closed won' },
  { stage: 'closed_lost', label: 'Closed lost' },
];

const SOURCE_STAGES: LeadStage[] = ['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'];

const fmtMoney = (amount: number, currency: string) =>
  `${currency} ${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const fmtAmounts = (rows: Array<{ currency: string; amount: number }>) =>
  rows.map(({ currency, amount }) => fmtMoney(amount, currency)).join(' · ') || 'No value';

export const CrmCustomersView: React.FC<CrmCustomersViewProps> = (props) => {
  const [refreshKey, setRefreshKey] = useState(0);
  const [result, setResult] = useState<{
    stateRef: EcosystemState;
    refreshKey: number;
    cards: CrmPipelineCard[] | null;
    error?: string;
  } | null>(null);
  const { state } = props;
  useEffect(() => {
    let active = true;
    void flowApi.getCrmPipeline().then(
      ({ cards }) => {
        if (active) setResult({ stateRef: state, refreshKey, cards });
      },
      (error: unknown) => {
        if (active)
          setResult({
            stateRef: state,
            refreshKey,
            cards: null,
            error: errorMessage(error, 'Unable to load canonical pipeline.'),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [state, refreshKey]);
  const current = result?.stateRef === state && result.refreshKey === refreshKey ? result : null;
  return (
    <CrmCustomersBoard
      {...props}
      cards={current?.cards ?? null}
      loadError={current?.error}
      onRefresh={() => setRefreshKey((key) => key + 1)}
    />
  );
};

interface CrmCustomersBoardProps extends CrmCustomersViewProps {
  cards: CrmPipelineCard[] | null;
  loadError?: string;
  onRefresh: () => void;
}

export const CrmCustomersBoard: React.FC<CrmCustomersBoardProps> = ({
  state,
  cards,
  loadError,
  onRefresh,
  onAddLead,
  onEditLead,
  onStageChange,
  onOpenSalesWorker,
}) => {
  const summary = cards ? summarizeCrmPipeline(cards) : null;
  const sourceGroups = groupCrmSourceRows(state.leads);
  const duplicateCount = state.leads.length - sourceGroups.length;

  const renderSourceRow = (lead: Lead) => (
    <div key={lead.id} className="pb-subtile rounded-xl p-3 space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="break-words text-xs font-bold text-white">{lead.name}</div>
          <div className="break-words text-[11px] text-slate-400">{lead.company}</div>
          <div className="text-[10px] text-slate-500">
            {lead.externalId || lead.source || 'Manual contact'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => onEditLead(lead)}
          className="rounded p-1 text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          aria-label="Edit source lead"
        >
          <Edit3 className="h-3 w-3" />
        </button>
      </div>
      <label className="block text-[10px] text-slate-400">
        Source record stage (not deal stage)
        <select
          value={lead.stage}
          onChange={(e) => onStageChange(lead.id, e.target.value as LeadStage)}
          className="w-full rounded-lg border border-sky-400/20 bg-[#071127] px-2 py-1 text-[10.5px] text-slate-200"
        >
          {SOURCE_STAGES.map((stage) => (
            <option key={stage} value={stage}>
              {stage}
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">CRM &amp; Customer Pipeline</h1>
          <p className="text-xs text-slate-400">
            Reconciled workflow deals only. Values are estimates or agreed deal terms, not cash received.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-xl border border-sky-400/20 px-3 py-2 text-xs text-slate-300"
          >
            Refresh pipeline
          </button>
          <button
            type="button"
            onClick={onAddLead}
            className="flex items-center gap-1.5 rounded-xl bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25"
          >
            <Plus className="h-3.5 w-3.5" />
            Capture lead
          </button>
          <button
            type="button"
            onClick={onOpenSalesWorker}
            className="rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-3.5 py-2 text-xs font-bold text-[#041024] hover:brightness-110 cursor-pointer"
          >
            Manage in Sales Worker
          </button>
        </div>
      </div>

      {summary && cards ? (
        <>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <div className="pb-subtile rounded-xl px-3 py-2 text-xs font-mono-num">
              <div className="text-slate-400">Tracked workflow deals</div>
              <div className="font-bold text-white">{summary.count}</div>
            </div>
            <div className="pb-subtile rounded-xl px-3 py-2 text-xs font-mono-num">
              <div className="text-slate-400">Open pipeline estimate · {summary.openCount} deals</div>
              <div className="font-bold text-sky-300">{fmtAmounts(summary.open)}</div>
            </div>
            <div className="pb-subtile rounded-xl px-3 py-2 text-xs font-mono-num">
              <div className="text-slate-400">Closed won value (not collections)</div>
              <div className="font-bold text-emerald-400">{fmtAmounts(summary.won)}</div>
            </div>
          </div>

          <p className="text-xs text-amber-200">
            Historical prospects require buyer-intent and consent verification. Actual receipts are reported
            separately in Revenue Flow. Demo deals are excluded.
          </p>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {STAGES.map(({ stage, label }) => {
              const stageCards = cards.filter((card) => card.stage === stage);
              return (
                <div key={stage} className="pb-card rounded-2xl p-3 flex flex-col gap-2.5 min-h-[250px]">
                  <div className="flex items-start justify-between gap-1 border-b border-sky-400/15 pb-2">
                    <div>
                      <div className="font-heading text-xs font-bold text-white">{label}</div>
                      <div className="font-mono-num text-[10.5px] text-sky-300">
                        {fmtAmounts(sumPipelineByCurrency(stageCards))}
                      </div>
                    </div>
                    <span className="font-mono-num rounded-md bg-sky-500/15 px-2 py-0.5 text-[11px] font-bold text-sky-200">
                      {stageCards.length}
                    </span>
                  </div>
                  <div className="space-y-2 flex-1">
                    {stageCards.map((card) => (
                      <div
                        key={card.dealId}
                        className="pb-subtile rounded-xl p-3 space-y-2"
                        data-deal-id={card.dealId}
                      >
                        <div className="break-words text-xs font-bold text-white">{card.name}</div>
                        <div className="break-words text-[11px] text-slate-400">{card.company}</div>
                        <div className="font-mono-num text-[11px] font-bold text-sky-300">
                          {fmtMoney(card.pipelineValue, card.currency)}
                        </div>
                        {card.score !== undefined && (
                          <div className="text-[10px] text-slate-400">Lead score: {card.score}</div>
                        )}
                        <div className="break-words text-[10px] text-slate-400">{card.source}</div>
                        {card.leadMissing && (
                          <p className="text-[10px] text-amber-200">Lead details unavailable</p>
                        )}
                      </div>
                    ))}
                    {stageCards.length === 0 && (
                      <div className="rounded-xl border border-dashed border-sky-400/15 p-4 text-center text-[11px] text-slate-500">
                        No deals in {label}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <p className="rounded-xl border border-amber-400/25 p-4 text-sm text-amber-200">
          {loadError || 'Loading canonical workflow deals…'}
          {loadError && ' No workflow totals are shown until the tenant board is available.'}
        </p>
      )}

      <details className="pb-card rounded-2xl p-4 space-y-3">
        <summary className="cursor-pointer text-sm font-semibold text-slate-200">
          Source &amp; contact records: {state.leads.length} rows · {duplicateCount} duplicate candidates
          grouped
        </summary>
        <p className="text-xs text-slate-400">
          Source records are retained for review and editing. Neither a source stage nor a repeated company is
          an additional workflow deal. Source-record values are not included in the board above.
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {sourceGroups.map((group) => (
            <div key={group[0].id} className="space-y-2">
              {renderSourceRow(group[0])}
              {group.length > 1 && (
                <details className="rounded-xl border border-amber-500/25 p-2">
                  <summary className="cursor-pointer text-[11px] text-amber-200">
                    {group.length - 1} possible duplicate record(s)
                  </summary>
                  <div className="mt-2 space-y-2">{group.slice(1).map(renderSourceRow)}</div>
                </details>
              )}
            </div>
          ))}
        </div>
      </details>
    </div>
  );
};
