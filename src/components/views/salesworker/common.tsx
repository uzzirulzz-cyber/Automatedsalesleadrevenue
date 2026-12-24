// src/components/views/salesworker/common.tsx — shared primitives for the
// SalesWorkerView modules. Presentational only; no API calls here.

import React from 'react';
import type { DealStage, RepQueueItem, ScoreSignal } from '../../../types';

/** A queue row: base RepQueueItem plus the quote/payment extras from RepQueue lists. */
export type QueueRow = RepQueueItem & {
  quoteId?: number;
  reference?: string;
  amountDue?: number;
  quoteTotal?: number;
  dueAt?: string;
};

export const inputCls = 'rounded-lg border border-sky-400/20 bg-[#08132c] px-2.5 py-1.5 text-xs text-white';
export const btnCls =
  'rounded-lg bg-[#1a3552] px-2.5 py-1.5 text-[11px] font-semibold text-sky-200 ring-1 ring-sky-300/20 hover:bg-[#234668] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';
export const btnPrimaryCls =
  'rounded-lg bg-sky-500 px-2.5 py-1.5 text-[11px] font-bold text-[#041024] hover:bg-sky-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';

export const DemoBadge: React.FC = () => (
  <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-300 border border-amber-500/30">
    Demo
  </span>
);

export const TierBadge: React.FC<{ tier?: string }> = ({ tier }) => {
  if (!tier) return <span className="text-slate-500">—</span>;
  const cls =
    tier === 'hot'
      ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
      : tier === 'warm'
        ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
        : 'bg-sky-500/15 text-sky-300 border-sky-500/30';
  return <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${cls}`}>{tier}</span>;
};

const STAGE_CLS: Record<DealStage, string> = {
  prospecting: 'bg-slate-500/15 text-slate-300 border-white/10',
  qualified: 'bg-sky-500/15 text-sky-300 border-sky-500/30',
  quoted: 'bg-violet-500/15 text-violet-300 border-violet-500/30',
  awaiting_payment: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  closed_won: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  closed_lost: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
};

export const StageBadge: React.FC<{ stage: DealStage }> = ({ stage }) => (
  <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${STAGE_CLS[stage] || ''}`}>
    {stage.replace(/_/g, ' ')}
  </span>
);

export const QuoteStatusBadge: React.FC<{ status: string }> = ({ status }) => {
  const cls =
    status === 'approved'
      ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
      : status === 'sent'
        ? 'bg-sky-500/15 text-sky-300 border-sky-500/30'
        : status === 'pending_approval' || status === 'draft'
          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
          : 'bg-slate-500/15 text-slate-400 border-white/10';
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[9px] font-bold uppercase ${cls}`}>
      {status.replace(/_/g, ' ')}
    </span>
  );
};

/** Backend rejections (403 approval/consent gates, 400s) render here — never a fake success. */
export const InlineError: React.FC<{ message: string }> = ({ message }) => (
  <p className="mt-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-200">
    {message}
  </p>
);

export const InlineNote: React.FC<{ message: string }> = ({ message }) => (
  <p className="mt-1.5 rounded-lg border border-sky-500/25 bg-sky-500/10 px-2.5 py-1.5 text-[11px] text-sky-200">
    {message}
  </p>
);

export const SignalList: React.FC<{ signals: ScoreSignal[] }> = ({ signals }) => (
  <ul className="mt-1.5 space-y-1">
    {signals.map((s) => (
      <li key={s.code} className="flex items-start gap-2 text-[11px]">
        <span className="font-mono-num shrink-0 rounded bg-white/5 px-1.5 py-0.5 font-bold text-sky-300">
          {s.points}/{s.max}
        </span>
        <span className="min-w-0">
          <span className="font-semibold text-slate-200">{s.label}</span>
          <span className="text-slate-500"> ({s.code})</span>
          <span className="block text-slate-400">{s.reason}</span>
        </span>
      </li>
    ))}
  </ul>
);

export const fmtDateTime = (iso?: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

export const fmtMoney = (value: number, currency: string): string =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}`;
