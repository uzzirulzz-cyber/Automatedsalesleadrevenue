import { errorMessage } from '../../../lib/errorMessage';
// src/components/views/salesworker/OutreachPanel.tsx — outreach drafts per lead.
// Drafts are recorded only: sending lives behind the approved /api/sales rails, and
// mark-sent stays server-gated on approval + consent (errors render inline).

import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../../lib/api';
import type { OutreachDraft, OutreachKind } from '../../../types';
import {
  InlineError,
  InlineNote,
  QuoteStatusBadge,
  btnCls,
  btnPrimaryCls,
  fmtDateTime,
  inputCls,
  type QueueRow,
} from './common';

const KINDS: OutreachKind[] = ['first', 'fu1', 'fu2', 'manual'];

export const OutreachPanel: React.FC<{ item: QueueRow; onDone: () => Promise<void> }> = ({
  item,
  onDone,
}) => {
  const [drafts, setDrafts] = useState<OutreachDraft[]>([]);
  const [kind, setKind] = useState<OutreachKind>('first');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [approvalRef, setApprovalRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.getFlowDrafts();
      setDrafts(res.drafts.filter((d) => d.leadId === item.leadId).sort((a, b) => b.id - a.id));
    } catch (err: unknown) {
      setError(errorMessage(err, 'Unable to load drafts.'));
    }
  }, [item.leadId]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, successNote?: string) => {
    setBusy(true);
    setError('');
    setNote('');
    try {
      const res = (await fn()) as { warning?: string; note?: string } | undefined;
      await load();
      await onDone();
      setNote(res?.warning || res?.note || successNote || 'Saved.');
    } catch (err: unknown) {
      setError(errorMessage(err, 'Request failed.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2 space-y-2.5 rounded-lg border border-white/10 bg-[#030912]/50 p-3 text-xs">
      <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Outreach drafts</span>
      <div className="space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <select value={kind} onChange={(e) => setKind(e.target.value as OutreachKind)} className={inputCls}>
            {KINDS.map((k) => (
              <option key={k} value={k}>
                {k === 'fu1'
                  ? 'follow-up 1'
                  : k === 'fu2'
                    ? 'follow-up 2'
                    : k === 'first'
                      ? 'first touch'
                      : 'manual'}
              </option>
            ))}
          </select>
          <input
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject (optional)"
            className={`min-w-36 flex-1 ${inputCls}`}
          />
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void run(
                () =>
                  api.createFlowDraft({
                    leadId: item.leadId,
                    kind,
                    subject: subject.trim() || undefined,
                    body: body.trim() || undefined,
                  }),
                'Draft created.',
              )
            }
            className={btnPrimaryCls}
          >
            Create draft
          </button>
        </div>
        <textarea
          rows={2}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Draft body (optional) — nothing is transmitted from here"
          className={`w-full ${inputCls}`}
        />
      </div>

      {drafts.length === 0 ? (
        <p className="text-[10px] text-slate-500">No drafts for this lead yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {drafts.map((d) => (
            <li key={d.id} className="rounded-lg border border-white/5 bg-white/[0.03] px-2.5 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[10px] font-semibold text-slate-300">
                  #{d.id} · {d.kind} · {d.channel}
                </span>
                <QuoteStatusBadge status={d.status} />
                {d.aiGenerated && <span className="text-[9px] text-violet-300">AI-generated</span>}
                <span className="text-[9px] text-slate-500">{fmtDateTime(d.createdAt)}</span>
              </div>
              {d.subject && <p className="mt-0.5 text-[11px] text-slate-200">{d.subject}</p>}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                <input
                  value={approvalRef}
                  onChange={(e) => setApprovalRef(e.target.value)}
                  placeholder="Approval reference *"
                  className={`w-40 ${inputCls}`}
                />
                <button
                  type="button"
                  disabled={busy || d.status !== 'draft' || !approvalRef.trim()}
                  onClick={() =>
                    void run(() => api.approveFlowDraft(d.id, approvalRef.trim()), 'Draft approved.')
                  }
                  className={btnCls}
                >
                  Approve
                </button>
                <button
                  type="button"
                  disabled={busy || d.status !== 'draft'}
                  onClick={() => void run(() => api.rejectFlowDraft(d.id), 'Draft rejected.')}
                  className={btnCls}
                >
                  Reject
                </button>
                <button
                  type="button"
                  disabled={busy || d.status !== 'approved'}
                  onClick={() => void run(() => api.markFlowDraftSent(d.id), 'Draft recorded as sent.')}
                  className={btnCls}
                  title="Server also requires granted consent; nothing is actually transmitted"
                >
                  Mark sent
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {error && <InlineError message={error} />}
      {note && <InlineNote message={note} />}
    </div>
  );
};
