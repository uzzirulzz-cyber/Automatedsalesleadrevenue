import { errorMessage } from '../../lib/errorMessage';
// src/components/views/SalesWorkerView.tsx — rep dashboard over /api/flow/queue.
// Four queues (assigned leads, overdue follow-ups, quotes due, deals awaiting
// payment) plus drafts awaiting approval and the AI assist rail.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardList, RefreshCw, ChevronDown, ChevronRight, Layers } from 'lucide-react';
import { api } from '../../lib/api';
import type { LegacyRecoverySummary, RepQueue, SalesRep } from '../../types';
import { OpportunityQualification } from './salesworker/OpportunityQualification';
import { AiAssist } from './salesworker/AiAssist';
import { RowActions } from './salesworker/RowActions';
import { OutreachPanel } from './salesworker/OutreachPanel';
import {
  DemoBadge,
  InlineError,
  StageBadge,
  TierBadge,
  btnCls,
  fmtDateTime,
  fmtMoney,
  inputCls,
  type QueueRow,
} from './salesworker/common';

interface SalesWorkerViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

const QUEUES: Array<{ key: keyof RepQueue; title: string; hint: string }> = [
  { key: 'assignedLeads', title: 'Assigned leads', hint: 'Open deals owned by this rep' },
  { key: 'overdueFollowUps', title: 'Overdue follow-ups', hint: 'Next-action due date has passed' },
  { key: 'quotesDue', title: 'Quotes due', hint: 'Quotes expiring inside the horizon window' },
  {
    key: 'awaitingPayment',
    title: 'Deals awaiting payment',
    hint: 'Remaining balances; check milestone due dates',
  },
];

export const SalesWorkerView: React.FC<SalesWorkerViewProps> = ({ onNotify }) => {
  const [queue, setQueue] = useState<RepQueue | null>(null);
  const [reps, setReps] = useState<SalesRep[]>([]);
  const [legacyRecovery, setLegacyRecovery] = useState<LegacyRecoverySummary | null>(null);
  const [reconciling, setReconciling] = useState(false);
  const [repId, setRepId] = useState('');
  const [horizon, setHorizon] = useState('14');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await api.getFlowQueue({
        repId: repId || undefined,
        horizonDays: Number(horizon) || undefined,
      });
      setQueue(res.queue);
      setReps(res.reps);
      setLegacyRecovery(res.legacyRecovery || null);
    } catch (err: unknown) {
      setLoadError(errorMessage(err, 'Unable to load the rep queue.'));
    } finally {
      setLoading(false);
    }
  }, [repId, horizon]);

  useEffect(() => {
    void load();
  }, [load]);

  const onDone = useCallback(async () => {
    await load();
  }, [load]);

  const rows = useMemo(() => {
    if (!queue) return {} as Record<string, QueueRow[]>;
    return {
      assignedLeads: queue.assignedLeads,
      overdueFollowUps: queue.overdueFollowUps,
      quotesDue: queue.quotesDue,
      awaitingPayment: queue.awaitingPayment,
    } as Record<string, QueueRow[]>;
  }, [queue]);

  const allRows = useMemo(() => Object.values(rows).flat(), [rows]);

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <ClipboardList className="h-5 w-5 text-sky-400" /> Sales Worker — rep queues
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Lead-to-revenue workflow: queues, quotes and outreach stay behind approval and consent gates.
            Generated {queue ? fmtDateTime(queue.generatedAt) : '—'}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select value={repId} onChange={(e) => setRepId(e.target.value)} className={inputCls}>
            <option value="">All reps</option>
            {reps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.demo ? ' (demo)' : ''}
                {r.active ? '' : ' · inactive'}
              </option>
            ))}
          </select>
          <label className="text-slate-500">Horizon</label>
          <select value={horizon} onChange={(e) => setHorizon(e.target.value)} className={inputCls}>
            {['7', '14', '30'].map((h) => (
              <option key={h} value={h}>
                {h} days
              </option>
            ))}
          </select>
          <button type="button" onClick={() => void load()} disabled={loading} className={btnCls}>
            <span className="flex items-center gap-1.5">
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() =>
              void api
                .seedFlowDemo({ reps: 2, leadsPerRep: 3 })
                .then(async () => {
                  await load();
                  onNotify('success', 'Seeded synthetic demo pipeline (labelled demo).');
                })
                .catch((err: unknown) => onNotify('error', errorMessage(err, 'Demo seed failed.')))
            }
            className={btnCls}
            title="Creates synthetic demo reps/leads/quotes — never mixed with real totals silently"
          >
            Seed demo data
          </button>
        </div>
      </div>

      <OpportunityQualification />
      {loadError && <InlineError message={loadError} />}

      {queue && (
        <div className="flex flex-wrap gap-2 text-xs">
          {QUEUES.map((q) => (
            <span
              key={q.key}
              className="rounded-lg border border-white/10 bg-[#0b1322]/60 px-3 py-1.5 text-slate-300"
            >
              {q.title}:{' '}
              <span className="font-mono-num font-bold text-white">
                {queue.counts[q.key as keyof RepQueue['counts']]}
              </span>
            </span>
          ))}
          <span className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-amber-200">
            Drafts awaiting approval: <span className="font-bold">{queue.counts.draftsAwaitingApproval}</span>
          </span>
        </div>
      )}

      {legacyRecovery && (
        <LegacyRecoveryPanel
          recovery={legacyRecovery}
          reconciling={reconciling}
          onReconcile={async () => {
            setReconciling(true);
            try {
              const result = await api.reconcileLegacySalesLeads();
              onNotify(
                'success',
                `Reconciled: ${result.imported} historical leads added, ${result.updated} updated, ${result.alreadyPresent} already present, ${result.duplicateCandidates} possible duplicates skipped.`,
              );
              await load();
            } catch (err: unknown) {
              onNotify('error', errorMessage(err, 'Legacy reconciliation failed.'));
            } finally {
              setReconciling(false);
            }
          }}
        />
      )}

      <AiAssist items={allRows} onDone={onDone} onNotify={onNotify} />

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {QUEUES.map((q) => (
          <section key={q.key} className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
            <div className="mb-3">
              <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">{q.title}</h3>
              <p className="text-[10px] text-slate-500">{q.hint}</p>
            </div>
            {(rows[q.key] || []).length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500">
                <Layers className="inline h-3.5 w-3.5 mr-1" /> Nothing in this queue.
              </p>
            ) : (
              <ul className="space-y-2">
                {(rows[q.key] || []).map((item) => (
                  <QueueRowCard
                    key={`${q.key}-${item.dealId}-${item.quoteId ?? 0}`}
                    item={item}
                    reps={reps}
                    expanded={expanded === `${q.key}-${item.dealId}-${item.quoteId ?? 0}`}
                    onToggle={() =>
                      setExpanded(
                        expanded === `${q.key}-${item.dealId}-${item.quoteId ?? 0}`
                          ? null
                          : `${q.key}-${item.dealId}-${item.quoteId ?? 0}`,
                      )
                    }
                    onDone={onDone}
                  />
                ))}
              </ul>
            )}
          </section>
        ))}
      </div>

      {queue && queue.draftsAwaitingApproval.length > 0 && (
        <section className="bg-[#0b1322]/60 border border-amber-500/20 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-amber-300 uppercase tracking-wider mb-2">
            Drafts awaiting approval ({queue.draftsAwaitingApproval.length})
          </h3>
          <p className="text-[11px] text-slate-400">
            Expand any lead row above to approve or reject its drafts. Approvals require a typed reference;
            marking a draft sent also requires recorded consent.
          </p>
        </section>
      )}
    </div>
  );
};

const QueueRowCard: React.FC<{
  item: QueueRow;
  reps: SalesRep[];
  expanded: boolean;
  onToggle: () => void;
  onDone: () => Promise<void>;
}> = ({ item, reps, expanded, onToggle, onDone }) => (
  <li className="rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2.5">
    <button
      type="button"
      onClick={onToggle}
      className="flex w-full items-start gap-2 text-left cursor-pointer"
    >
      {expanded ? (
        <ChevronDown className="h-4 w-4 mt-0.5 shrink-0 text-sky-400" />
      ) : (
        <ChevronRight className="h-4 w-4 mt-0.5 shrink-0 text-slate-500" />
      )}
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold text-white">{item.leadName}</span>
          <span className="text-[11px] text-slate-400">{item.company}</span>
          <StageBadge stage={item.stage} />
          {item.demo && <DemoBadge />}
          {item.overdue && (
            <span className="rounded border border-rose-500/30 bg-rose-500/10 px-1.5 py-0.5 text-[9px] font-bold uppercase text-rose-300">
              Overdue
            </span>
          )}
        </span>
        <span className="mt-1 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-0.5 text-[10.5px] text-slate-400">
          <span>
            Owner: <span className="text-slate-200">{item.owner.name}</span>
          </span>
          <span>
            Score: <span className="font-mono-num text-slate-200">{item.score ?? '—'}</span>{' '}
            <TierBadge tier={item.scoreTier} />
          </span>
          <span>
            Value:{' '}
            <span className="font-mono-num text-slate-200">
              {fmtMoney(item.pipelineValue, item.currency)}
            </span>
            {item.amountDue !== undefined && <> · remaining {fmtMoney(item.amountDue, item.currency)}</>}
          </span>
          <span>
            Source: <span className="text-slate-200">{item.source}</span>
          </span>
          <span className="col-span-2">
            Last activity: {item.lastActivity} · {fmtDateTime(item.lastActivityAt)}
          </span>
          <span className="col-span-2">
            Next action: <span className="text-slate-200">{item.nextAction?.text || 'none set'}</span>
            {item.nextAction?.dueAt ? ` · due ${fmtDateTime(item.nextAction.dueAt)}` : ''}
          </span>
        </span>
        <span className="mt-0.5 block text-[10px] text-slate-500">Why here: {item.reason}</span>
      </span>
    </button>
    {expanded && (
      <>
        <RowActions item={item} reps={reps} onDone={onDone} />
        <OutreachPanel item={item} onDone={onDone} />
      </>
    )}
  </li>
);

function LegacyRecoveryPanel({
  recovery,
  reconciling,
  onReconcile,
}: {
  recovery: LegacyRecoverySummary;
  reconciling: boolean;
  onReconcile: () => Promise<void>;
}) {
  return (
    <section className="space-y-3 rounded-xl border border-amber-500/30 bg-[#0b1322]/60 p-4">
      <h2 className="font-semibold text-amber-200">Legacy sales-agent recovery queue</h2>
      <p className="text-xs text-slate-400">
        The legacy D1 sales-agent and tenant workflow are separate stores. Historical records below are
        read-only; they are not assigned deals, approved outreach, or collected revenue. Review and reconcile
        them before creating tenant work items.
      </p>
      {recovery.status === 'unavailable' ? (
        <p className="text-xs text-amber-200">
          Legacy snapshot unavailable. Do not interpret missing rows as zero activity.
        </p>
      ) : (
        <>
          <button type="button" className={btnCls} disabled={reconciling} onClick={() => void onReconcile()}>
            {reconciling ? 'Reconciling…' : 'Reconcile historical leads into Sales Worker'}
          </button>
          <p className="text-xs text-slate-400">
            Adds only unmatched historical leads to the Sales Desk. Never sends outreach, grants consent or
            creates payments.
          </p>
          <p className="text-xs text-slate-300">
            Snapshot {recovery.verifiedAt ? fmtDateTime(recovery.verifiedAt) : 'unknown'} · visible rows only:{' '}
            {recovery.leadCount} leads · {recovery.missingContactCount} need contact verification ·{' '}
            {recovery.duplicateCandidateCount} possible duplicates · {recovery.draftsAwaitingReview} drafts to
            review · {recovery.openQuoteCount} open quotes
          </p>
          <h3 className="text-xs font-semibold uppercase text-slate-300">Oldest quotes to reconcile</h3>
          <div className="space-y-2">
            {recovery.quotes.map((quote) => (
              <div
                key={quote.id}
                className="flex flex-wrap justify-between gap-2 rounded-lg border border-white/10 p-2 text-xs text-slate-300"
              >
                <span>
                  {quote.company} · {quote.reference} · {quote.createdAt.slice(0, 10)}
                </span>
                <span className="font-mono-num">
                  {quote.price.toFixed(2)} quoted · {quote.paymentState}
                </span>
              </div>
            ))}
            {!recovery.quotes.length && (
              <p className="text-xs text-slate-500">No open quotes visible in this snapshot.</p>
            )}
          </div>
          <h3 className="text-xs font-semibold uppercase text-slate-300">Lead review priorities</h3>
          <div className="max-h-72 space-y-2 overflow-y-auto">
            {recovery.leadsToReview.map((lead) => (
              <div
                key={lead.externalId}
                className="flex flex-wrap justify-between gap-2 rounded-lg border border-white/10 p-2 text-xs text-slate-300"
              >
                <span>
                  {lead.company} · {lead.externalId} · score {lead.score}
                </span>
                <span>{lead.nextAction}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
