import { errorMessage } from '../../lib/errorMessage';
// src/components/views/RevenueFlowView.tsx — revenue dashboard over /api/flow/revenue.
// Pipeline, closed-won, collected, refunds and net stay per-currency; AdSense earnings
// and Google Ads spend are reported as separate provider metrics. A null provider
// value is rendered as "Not connected"/"No data returned" — never as an invented zero.

import React, { useCallback, useEffect, useState } from 'react';
import { TrendingUp, RefreshCw, Megaphone, Info } from 'lucide-react';
import { api } from '../../lib/api';
import type { FlowRevenueSummary } from '../../types';
import { InlineError, btnCls, fmtDateTime, inputCls } from './salesworker/common';
import { MetricCard, ProviderCard, SourceTable } from './revenueflow/cards';

interface RevenueFlowViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

const emptyRange = (): { from: string; to: string } => ({
  from: new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10),
  to: new Date().toISOString().slice(0, 10),
});

export const RevenueFlowView: React.FC<RevenueFlowViewProps> = ({ onNotify }) => {
  const range = emptyRange();
  const [from, setFrom] = useState(range.from);
  const [to, setTo] = useState(range.to);
  const [source, setSource] = useState('');
  const [includeDemo, setIncludeDemo] = useState(false);
  const [summary, setSummary] = useState<FlowRevenueSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      setSummary(
        await api.getFlowRevenue({
          from: from || undefined,
          to: to || undefined,
          source: source.trim() || undefined,
          includeDemo,
        }),
      );
    } catch (err: unknown) {
      const message = errorMessage(err, 'Unable to load revenue summary.');
      setLoadError(message);
      setSummary(null);
      onNotify('error', message);
    } finally {
      setLoading(false);
    }
  }, [from, to, source, includeDemo, onNotify]);

  useEffect(() => {
    void load();
  }, [load]);

  const buckets = summary?.perCurrency || [];

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold text-white">
            <TrendingUp className="h-5 w-5 text-emerald-400" /> Revenue Flow
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Lead-to-cash reporting.{' '}
            {summary
              ? `As of ${fmtDateTime(summary.asOf)} · range ${summary.range.from || 'start'} → ${summary.range.to || 'now'}`
              : '—'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="text-slate-500">From</label>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={inputCls} />
          <label className="text-slate-500">To</label>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={inputCls} />
          <input
            value={source}
            onChange={(e) => setSource(e.target.value)}
            placeholder="Source filter"
            className={inputCls}
          />
          <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={includeDemo}
              onChange={(e) => setIncludeDemo(e.target.checked)}
              className="rounded border-white/20 bg-[#08132c]"
            />
            Include demo
          </label>
          <button type="button" onClick={() => void load()} disabled={loading} className={btnCls}>
            <span className="flex items-center gap-1.5">
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </span>
          </button>
        </div>
      </div>

      {loadError && <InlineError message={loadError} />}

      {summary && (
        <>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span
              className={`rounded-full border px-2.5 py-1 font-semibold ${
                summary.labels.demoIncluded
                  ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
              }`}
            >
              Demo data {summary.labels.demoIncluded ? 'included' : 'excluded'} · leads{' '}
              {summary.labels.demoCounts.leads} · deals {summary.labels.demoCounts.deals} · payments{' '}
              {summary.labels.demoCounts.payments}
            </span>
            {summary.labels.disconnected.length > 0 && (
              <span className="rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-slate-300">
                Disconnected integrations:{' '}
                {summary.labels.disconnected.map((d) => `${d.integration} (${d.reason})`).join(', ')}
              </span>
            )}
            {summary.labels.delayed.map((d) => (
              <span
                key={d.integration}
                className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-sky-200"
              >
                Reporting delay: {d.reportDelayDays} days ({d.integration})
              </span>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
            <MetricCard
              label="Pipeline value"
              buckets={buckets}
              pick={(b) => b.pipelineValue}
              color="text-sky-400"
            />
            <MetricCard
              label="Closed-won value"
              buckets={buckets}
              pick={(b) => b.closedWonValue}
              color="text-emerald-400"
            />
            <MetricCard
              label="Collected revenue"
              buckets={buckets}
              pick={(b) => b.collectedRevenue}
              color="text-emerald-300"
            />
            <MetricCard label="Refunds" buckets={buckets} pick={(b) => b.refunds} color="text-rose-400" />
            <MetricCard
              label="Net collected"
              buckets={buckets}
              pick={(b) => b.netCollected}
              color="text-white"
            />
            <MetricCard
              label="Remaining quote balance"
              buckets={buckets}
              pick={(b) => b.openQuoteValue}
              color="text-violet-300"
            />
            <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Lead → quote → won
              </p>
              <div className="mt-1 text-xs text-slate-300 space-y-0.5">
                <p>
                  Leads <span className="font-mono-num font-bold text-white">{summary.conversion.leads}</span>{' '}
                  → quoted{' '}
                  <span className="font-mono-num font-bold text-white">{summary.conversion.quoted}</span> (
                  {summary.conversion.leadToQuotePct === null
                    ? 'n/a'
                    : `${summary.conversion.leadToQuotePct}%`}
                  ) → won <span className="font-mono-num font-bold text-white">{summary.conversion.won}</span>{' '}
                  ({summary.conversion.leadToWonPct === null ? 'n/a' : `${summary.conversion.leadToWonPct}%`})
                </p>
                <p className="text-[10px] text-slate-500">Deals created: {summary.conversion.deals}</p>
              </div>
            </div>
            <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                Funnel events
              </p>
              <ul className="mt-1 space-y-0.5 text-[11px] text-slate-300">
                {summary.funnel.length === 0 && (
                  <li className="text-slate-500">No funnel events recorded.</li>
                )}
                {summary.funnel.map((f) => (
                  <li key={f.event} className="flex justify-between">
                    <span>{f.event.replace(/_/g, ' ')}</span>
                    <span className="font-mono-num">
                      {f.count}
                      {f.demoCount > 0 && <span className="text-amber-400"> ({f.demoCount} demo)</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <SourceTable summary={summary} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <ProviderCard
              label="AdSense publisher earnings"
              metric={summary.adsense}
              color="text-emerald-300"
            />
            <ProviderCard label="Google Ads spend (paid)" metric={summary.adSpend} color="text-rose-300" />
          </div>
          <p className="flex items-center gap-1.5 text-[10px] text-slate-500">
            <Megaphone className="h-3 w-3" /> Publisher earnings and paid ad spend are stored and reported
            separately — they are never merged into one "ad revenue" number.
          </p>

          <section className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-300 uppercase tracking-wider mb-2">
              <Info className="h-3.5 w-3.5 text-sky-400" /> How these numbers were derived
            </h3>
            <ul className="space-y-1 text-[11px] text-slate-400">
              {summary.notes.map((n, i) => (
                <li key={i}>· {n}</li>
              ))}
            </ul>
          </section>
        </>
      )}

      {!summary && !loading && !loadError && <p className="text-xs text-slate-500">No revenue data yet.</p>}
      {loading && !summary && (
        <p className="flex items-center gap-2 text-xs text-slate-400">
          <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Loading revenue summary…
        </p>
      )}
    </div>
  );
};
