import { errorMessage } from '../../../lib/errorMessage';
// src/components/views/salesworker/AiAssist.tsx — AI enrichment + explainable scoring.
// Wraps the existing /api/leads/enrich-all and /api/ai/score-lead/:id rails plus the
// new rule-based /api/flow/leads/:id/score so reps can see which signals drove a score.

import React, { useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '../../../lib/api';
import type { LeadScoreResult } from '../../../types';
import { InlineError, SignalList, TierBadge, btnCls, btnPrimaryCls, inputCls, type QueueRow } from './common';

interface AiAssistProps {
  items: QueueRow[];
  onDone: () => Promise<void>;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

interface AiScoreOutcome {
  score: number;
  rationale: string;
  nextAction: string;
}

export const AiAssist: React.FC<AiAssistProps> = ({ items, onDone, onNotify }) => {
  const unique = new Map(items.map((i) => [i.leadId, i]));
  const leads = [...unique.values()];
  const [leadId, setLeadId] = useState<string>(leads[0] ? String(leads[0].leadId) : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ruleResult, setRuleResult] = useState<LeadScoreResult | null>(null);
  const [aiResult, setAiResult] = useState<AiScoreOutcome | null>(null);

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (err: unknown) {
      setError(errorMessage(err, 'AI assist request failed.'));
    } finally {
      setBusy(false);
    }
  };

  const id = Number(leadId);

  return (
    <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
      <div className="flex items-center gap-2 mb-3">
        <Sparkles className="h-4 w-4 text-violet-400" />
        <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">AI assist</h3>
        <span className="text-[10px] text-slate-500">— enrichment, AI score and explainable rule score</span>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label className="text-slate-500">Lead</label>
        <select value={leadId} onChange={(e) => setLeadId(e.target.value)} className={inputCls}>
          {leads.length === 0 && <option value="">No leads in queue</option>}
          {leads.map((l) => (
            <option key={l.leadId} value={l.leadId}>
              #{l.leadId} {l.leadName} ({l.company})
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || !id}
          onClick={() =>
            void guard(async () => {
              const res = await api.scoreFlowLead(id, true);
              setRuleResult(res);
              setAiResult(null);
              await onDone();
            })
          }
          className={btnPrimaryCls}
          title="Rule-based scoring with per-signal explanations (flow-rules-v1)"
        >
          Rule score + explain
        </button>
        <button
          type="button"
          disabled={busy || !id}
          onClick={() =>
            void guard(async () => {
              const res = await api.scoreLeadWithAi(id);
              setAiResult({ score: res.score, rationale: res.rationale, nextAction: res.nextAction });
              setRuleResult(null);
              await onDone();
            })
          }
          className={btnCls}
        >
          AI score
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void guard(async () => {
              const res = await api.enrichAllLeads();
              onNotify('success', `Waterfall enriched ${res.updatedCount} lead records.`);
              await onDone();
            })
          }
          className={btnCls}
        >
          Enrich all leads
        </button>
      </div>

      {error && <InlineError message={error} />}

      {ruleResult && (
        <div className="mt-3 rounded-lg border border-violet-500/20 bg-violet-500/5 p-3">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-bold text-white">Rule score {ruleResult.total}/100</span>
            <TierBadge tier={ruleResult.tier} />
            <span className="text-[10px] text-slate-500">{ruleResult.method}</span>
          </div>
          <SignalList signals={ruleResult.signals} />
        </div>
      )}

      {aiResult && (
        <div className="mt-3 rounded-lg border border-sky-500/20 bg-sky-500/5 p-3 text-xs">
          <span className="font-bold text-white">AI score {aiResult.score}/100</span>
          <p className="mt-1 text-slate-300">{aiResult.rationale}</p>
          <p className="mt-1 text-slate-400">Suggested next action: {aiResult.nextAction}</p>
        </div>
      )}
    </div>
  );
};
