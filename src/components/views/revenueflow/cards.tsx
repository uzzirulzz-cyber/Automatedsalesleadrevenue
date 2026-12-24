// src/components/views/revenueflow/cards.tsx — presentational cards for RevenueFlowView.
// A null ProviderMetric value renders "Not connected"/"No data returned" with the note —
// never an invented zero.

import React from 'react';
import type { CurrencyBucket, ProviderMetric } from '../../../types';
import { fmtDateTime, fmtMoney } from '../salesworker/common';

export const MetricCard: React.FC<{
  label: string;
  buckets: CurrencyBucket[];
  pick: (b: CurrencyBucket) => number;
  color: string;
}> = ({ label, buckets, pick, color }) => (
  <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
    <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
    {buckets.length === 0 ? (
      <p className="mt-1 text-sm text-slate-500">No rows in range</p>
    ) : (
      <div className="mt-1 space-y-0.5">
        {buckets.map((b) => (
          <div key={b.currency} className="flex items-baseline justify-between gap-2">
            <span className={`font-mono-num text-sm font-extrabold ${color}`}>
              {fmtMoney(pick(b), b.currency)}
            </span>
            <span className="text-[10px] text-slate-500">{b.currency}</span>
          </div>
        ))}
      </div>
    )}
  </div>
);

export const ProviderCard: React.FC<{ label: string; metric: ProviderMetric; color: string }> = ({
  label,
  metric,
  color,
}) => {
  const currencies = Object.entries(metric.byCurrency || {});
  return (
    <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      {metric.value === null ? (
        <div className="mt-1">
          <span className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-slate-500/10 px-2 py-0.5 text-[10px] font-bold text-slate-400">
            {metric.status === 'disconnected' ? 'Not connected' : 'No data returned'}
          </span>
          <p className="mt-1.5 text-[11px] text-slate-500">{metric.note}</p>
        </div>
      ) : (
        <div className="mt-1">
          <span className={`font-mono-num text-sm font-extrabold ${color}`}>
            {fmtMoney(metric.value, currencies[0]?.[0] || 'USD')}
          </span>
          {currencies.length > 1 && (
            <ul className="mt-0.5 space-y-0.5">
              {currencies.map(([cur, v]) => (
                <li key={cur} className="flex justify-between text-[10.5px] text-slate-400">
                  <span className="font-mono-num">{fmtMoney(v, cur)}</span>
                  <span>{cur}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[10px] text-slate-500">
            {metric.note}
            {metric.asOf ? ` · as of ${fmtDateTime(metric.asOf)}` : ''}
            {metric.reportDelayDays ? ` · ${metric.reportDelayDays}d reporting delay` : ''}
          </p>
        </div>
      )}
    </div>
  );
};

export const SourceTable: React.FC<{ summary: import('../../../types').FlowRevenueSummary }> = ({
  summary,
}) => (
  <section className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
    <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider mb-2">Leads by source</h3>
    {summary.leadsBySource.length === 0 ? (
      <p className="text-xs text-slate-500">No leads in this range.</p>
    ) : (
      <div className="overflow-x-auto">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="text-left border-b border-white/10 text-[10px] text-slate-500 uppercase">
              <th className="pb-2 pr-3 font-medium">Source</th>
              <th className="pb-2 pr-3 font-medium text-right">Leads</th>
              <th className="pb-2 pr-3 font-medium text-right">Deals</th>
              <th className="pb-2 pr-3 font-medium text-right">Won</th>
              <th className="pb-2 font-medium text-right">Collected</th>
            </tr>
          </thead>
          <tbody>
            {summary.leadsBySource.map((s) => (
              <tr key={s.source} className="border-b border-white/5">
                <td className="py-2 pr-3 text-slate-200">{s.source}</td>
                <td className="py-2 pr-3 text-right font-mono-num text-slate-300">{s.leads}</td>
                <td className="py-2 pr-3 text-right font-mono-num text-slate-300">{s.deals}</td>
                <td className="py-2 pr-3 text-right font-mono-num text-slate-300">{s.won}</td>
                <td className="py-2 text-right font-mono-num text-slate-300">
                  {Object.entries(s.collected)
                    .map(([cur, v]) => `${fmtMoney(v, cur)} ${cur}`)
                    .join(' · ') || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )}
  </section>
);
