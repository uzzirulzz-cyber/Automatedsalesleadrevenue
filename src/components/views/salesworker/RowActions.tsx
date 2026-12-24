import { errorMessage } from '../../../lib/errorMessage';
// src/components/views/salesworker/RowActions.tsx — per-row deal actions.
// Every mutation reports backend errors inline (403 approval gates included);
// nothing is optimistically marked as success.

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import { trackFunnelEvent } from '../../../lib/analytics';
import type { FlowQuote, SalesRep } from '../../../types';
import {
  InlineError,
  InlineNote,
  QuoteStatusBadge,
  btnCls,
  btnPrimaryCls,
  fmtMoney,
  inputCls,
  type QueueRow,
} from './common';

interface RowActionsProps {
  item: QueueRow;
  reps: SalesRep[];
  onDone: () => Promise<void>;
}

export const RowActions: React.FC<RowActionsProps> = ({ item, reps, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [quote, setQuote] = useState<FlowQuote | null>(null);
  const [nextText, setNextText] = useState(item.nextAction?.text || '');
  const [nextDue, setNextDue] = useState('');
  const [assignRep, setAssignRep] = useState(item.owner.repId || '');
  const [quoteLabel, setQuoteLabel] = useState(`${item.company || item.leadName} — engagement`);
  const [quoteQty, setQuoteQty] = useState('1');
  const [quotePrice, setQuotePrice] = useState(String(item.pipelineValue || item.quoteTotal || ''));
  const [approvalRef, setApprovalRef] = useState('');

  const refreshQuote = useCallback(async () => {
    try {
      const detail = await api.getFlowDeal(item.dealId);
      const latest = [...detail.quotes].sort((a, b) => b.id - a.id)[0] || null;
      setQuote(latest);
    } catch {
      setQuote(null);
    }
  }, [item.dealId]);

  useEffect(() => {
    void refreshQuote();
  }, [refreshQuote]);

  const run = async (fn: () => Promise<unknown>, successNote?: string) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      await fn();
      await refreshQuote();
      await onDone();
      setNote(successNote || 'Saved.');
    } catch (err: unknown) {
      setError(errorMessage(err, 'Request failed.'));
    } finally {
      setBusy(false);
    }
  };

  const quoteItems = () => [
    {
      label: quoteLabel.trim() || 'Engagement',
      qty: Math.max(1, Number(quoteQty) || 1),
      unitPrice: Number(quotePrice) || 0,
    },
  ];

  return (
    <div className="mt-2 space-y-2.5 rounded-lg border border-white/10 bg-[#030912]/50 p-3 text-xs">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-40 flex-1">
          <label className="mb-0.5 block text-[10px] text-slate-500">Next action</label>
          <input
            value={nextText}
            onChange={(e) => setNextText(e.target.value)}
            placeholder="e.g. call back"
            className={`w-full ${inputCls}`}
          />
        </div>
        <div>
          <label className="mb-0.5 block text-[10px] text-slate-500">Due (optional)</label>
          <input
            type="datetime-local"
            value={nextDue}
            onChange={(e) => setNextDue(e.target.value)}
            className={inputCls}
          />
        </div>
        <button
          type="button"
          disabled={busy || !nextText.trim()}
          onClick={() =>
            void run(() =>
              api.setFlowDealNextAction(item.dealId, {
                text: nextText.trim(),
                dueAt: nextDue ? new Date(nextDue).toISOString() : undefined,
              }),
            )
          }
          className={btnPrimaryCls}
        >
          Save action
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-2 border-t border-white/5 pt-2">
        <div>
          <label className="mb-0.5 block text-[10px] text-slate-500">Assign rep</label>
          <select value={assignRep} onChange={(e) => setAssignRep(e.target.value)} className={inputCls}>
            <option value="">Select rep…</option>
            {reps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.demo ? ' (demo)' : ''}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          disabled={busy || !assignRep}
          onClick={() => void run(() => api.assignFlowDeal(item.dealId, assignRep))}
          className={btnPrimaryCls}
        >
          Assign
        </button>
        <button
          type="button"
          disabled={busy}
          title="Apply the published least-loaded round-robin rule"
          onClick={() =>
            void run(
              () => api.assignFlowDeal(item.dealId, '', true),
              'Assigned by the published least-loaded rule.',
            )
          }
          className={btnCls}
        >
          Auto-assign
        </button>
      </div>

      <div className="border-t border-white/5 pt-2">
        <div className="mb-1 flex items-center gap-2">
          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Quote</span>
          {quote ? (
            <>
              <QuoteStatusBadge status={quote.status} />
              <span className="text-[10px] text-slate-400">
                {quote.reference} · {fmtMoney(quote.total, quote.currency)}
              </span>
            </>
          ) : (
            <span className="text-[10px] text-slate-500">
              No quote yet — quotes always start as pending approval.
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <input
            value={quoteLabel}
            onChange={(e) => setQuoteLabel(e.target.value)}
            placeholder="Line item"
            className={`min-w-40 flex-1 ${inputCls}`}
          />
          <input
            type="number"
            min="1"
            value={quoteQty}
            onChange={(e) => setQuoteQty(e.target.value)}
            className={`w-16 ${inputCls}`}
            title="Qty"
          />
          <input
            type="number"
            min="0"
            value={quotePrice}
            onChange={(e) => setQuotePrice(e.target.value)}
            className={`w-28 ${inputCls}`}
            title="Unit price"
          />
          {!quote || quote.status === 'expired' || quote.status === 'cancelled' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    api.createFlowQuote({
                      dealId: item.dealId,
                      items: quoteItems(),
                      currency: item.currency,
                    }),
                  'Quote created as pending_approval.',
                )
              }
              className={btnCls}
            >
              Create quote
            </button>
          ) : (
            <button
              type="button"
              disabled={busy || !quote}
              onClick={() =>
                void run(
                  () => api.reviseFlowQuote(quote!.id, { items: quoteItems() }),
                  'Revision saved — approval was reset by the server.',
                )
              }
              className={btnCls}
              title="Revising resets approval"
            >
              Revise quote
            </button>
          )}
        </div>
        {quote && (
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div>
              <label className="mb-0.5 block text-[10px] text-slate-500">Approval reference *</label>
              <input
                value={approvalRef}
                onChange={(e) => setApprovalRef(e.target.value)}
                placeholder="e.g. APPR-2026-014"
                className={inputCls}
              />
            </div>
            <button
              type="button"
              disabled={busy || !approvalRef.trim()}
              onClick={() =>
                void run(
                  () => api.approveFlowQuote(quote.id, { approvalRef: approvalRef.trim() }),
                  'Quote approved. Send is now unlocked.',
                )
              }
              className={btnCls}
              title="Requires a typed approval reference; the server answers 403 without one"
            >
              Approve quote
            </button>
            <button
              type="button"
              disabled={busy || quote.status !== 'approved'}
              onClick={() =>
                void run(async () => {
                  await api.sendFlowQuote(quote.id);
                  void trackFunnelEvent('quote_sent', {
                    source: item.source,
                    currency: quote.currency,
                    value: quote.total,
                    demo: item.demo,
                  });
                }, 'Quote marked sent.')
              }
              className={btnPrimaryCls}
              title="Locked until the quote is approved"
            >
              Send quote
            </button>
          </div>
        )}
      </div>

      {error && <InlineError message={error} />}
      {note && <InlineNote message={note} />}
    </div>
  );
};
