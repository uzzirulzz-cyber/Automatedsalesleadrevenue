import { errorMessage } from '../lib/errorMessage';
import { buildLeadEditPatch, parseLeadDealValue } from '../lib/leadEdit';
import React, { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { api, type FlowLeadCaptureResult } from '../lib/api';
import { readUtmFromLocation, trackFunnelEvent } from '../lib/analytics';
import type { ConsentStatus, Lead, LeadStage, UtmParams } from '../types';

import { ModalFrame } from './ModalFrame';
export const LeadFormModal: React.FC<{
  editing: Lead | null;
  onClose: () => void;
  onSave: (payload: Partial<Lead>, existingId?: number) => Promise<void>;
  /** Called after a successful /api/flow/leads/capture so the shell can re-sync state. */
  onCaptured?: () => void | Promise<void>;
}> = ({ editing, onClose, onSave, onCaptured }) => {
  const [name, setName] = useState(editing?.name || '');
  const [company, setCompany] = useState(editing?.company || '');
  const [email, setEmail] = useState(editing?.email || '');
  const [phone, setPhone] = useState(editing?.phone || '');
  const [country, setCountry] = useState(editing?.country || '');
  const [industry, setIndustry] = useState(editing?.industry || '');
  const [stage, setStage] = useState<LeadStage>(editing?.stage || 'New');
  const [dealValue, setDealValue] = useState(editing?.dealValue ? String(editing.dealValue) : '0');
  const [notes, setNotes] = useState(editing?.notes || '');
  const [busy, setBusy] = useState(false);
  // Lead-to-revenue intake extras (create path only).
  const [source, setSource] = useState(editing?.source || '');
  const [utm, setUtm] = useState<UtmParams>(() => (editing ? editing.utm || {} : readUtmFromLocation()));
  const [consent, setConsent] = useState<ConsentStatus>(editing?.consent?.status || 'unknown');
  const [consentEvidence, setConsentEvidence] = useState(editing?.consent?.evidence || '');
  const [isDemo, setIsDemo] = useState(Boolean(editing?.demo));
  const [captureResult, setCaptureResult] = useState<FlowLeadCaptureResult | null>(null);
  const [captureError, setCaptureError] = useState('');

  const setUtmField = (key: keyof UtmParams, value: string) =>
    setUtm((prev) => ({ ...prev, [key]: value.trim() || undefined }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    setCaptureError('');
    try {
      const amount = parseLeadDealValue(dealValue);
      if (editing) {
        const patch = buildLeadEditPatch(editing, {
          name,
          company,
          email,
          phone,
          country,
          industry,
          stage,
          dealValue: amount,
          notes,
        });
        if (Object.keys(patch).length > 0) await onSave(patch, editing.id);
        onClose();
        return;
      }
      // Create path: server-side dedupe, first-touch preservation, explainable score.
      const res = await api.captureFlowLead({
        name: name.trim(),
        company: company.trim(),
        email: email.trim(),
        phone: phone.trim(),
        country: country.trim(),
        industry: industry.trim(),
        notes,
        source: source.trim() || undefined,
        utm,
        consent:
          consent === 'unknown'
            ? undefined
            : {
                status: consent,
                at: new Date().toISOString(),
                evidence: consentEvidence.trim() || undefined,
              },
        dealValue: amount,
        demo: isDemo,
      });
      setCaptureResult(res);
      void trackFunnelEvent(res.outcome === 'duplicate' ? 'lead_deduped' : 'lead_submitted', {
        source: source.trim() || utm.source,
        campaign: utm.campaign,
        demo: isDemo,
      });
      if (onCaptured) await onCaptured();
    } catch (err: unknown) {
      // Backend rejection (validation, consent) is surfaced inline — never a fake success.
      setCaptureError(errorMessage(err, 'Lead capture failed.'));
    } finally {
      setBusy(false);
    }
  };

  const utmField = (key: 'source' | 'medium' | 'campaign' | 'term' | 'content', label: string) => (
    <div>
      <label className="block text-slate-400 mb-1">{label}</label>
      <input
        value={utm[key] || ''}
        onChange={(e) => setUtmField(key, e.target.value)}
        className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
      />
    </div>
  );

  return (
    <ModalFrame
      title={editing ? `Edit Lead — ${editing.name}` : 'Add Lead to LeadPulse21 & CRM'}
      subtitle={
        editing
          ? undefined
          : 'Captured through the lead-to-revenue flow: dedupe + first-touch + explainable score'
      }
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-3 text-xs">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-slate-400 mb-1">Contact Name *</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Company</label>
            <input
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Work Email</label>
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">WhatsApp / Phone</label>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Country</label>
            <input
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Sector</label>
            <input
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Pipeline Stage</label>
            <select
              value={stage}
              onChange={(e) => setStage(e.target.value as LeadStage)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            >
              {(['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'] as LeadStage[]).map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Estimated Deal (USD)</label>
            <input
              type="number"
              min="0"
              max="1000000000000"
              step="0.01"
              value={dealValue}
              onChange={(e) => setDealValue(e.target.value)}
              className="font-mono-num w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
            />
            <p className="mt-1 text-[10px] text-slate-400">Leave at 0 until a genuine estimate is known.</p>
          </div>
          {!editing && (
            <div>
              <label className="block text-slate-400 mb-1">Lead Source</label>
              <input
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="e.g. google-ads, referral, event"
                className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
              />
            </div>
          )}
        </div>

        {!editing && (
          <div className="rounded-xl border border-sky-400/15 bg-[#071127]/60 p-3 space-y-3">
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
              Attribution &amp; consent (first touch is preserved server-side)
            </p>
            <div className="grid grid-cols-2 gap-3">
              {utmField('source', 'UTM source')}
              {utmField('medium', 'UTM medium')}
              {utmField('campaign', 'UTM campaign')}
              {utmField('term', 'UTM term')}
              {utmField('content', 'UTM content')}
              <div>
                <label className="block text-slate-400 mb-1">Contact consent</label>
                <select
                  value={consent}
                  onChange={(e) => setConsent(e.target.value as ConsentStatus)}
                  className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
                >
                  <option value="unknown">Unknown (no outreach allowed)</option>
                  <option value="granted">Granted</option>
                  <option value="denied">Denied</option>
                </select>
              </div>
            </div>
            {consent !== 'unknown' && (
              <div>
                <label className="block text-slate-400 mb-1">Consent evidence note</label>
                <input
                  value={consentEvidence}
                  onChange={(e) => setConsentEvidence(e.target.value)}
                  placeholder="e.g. opt-in ticked on landing form at 2026-12-04T10:00Z"
                  className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
                />
              </div>
            )}
            <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={isDemo}
                onChange={(e) => setIsDemo(e.target.checked)}
                className="rounded border-white/20 bg-[#08132c]"
              />
              Synthetic / demo lead (labelled and excluded from real totals when filtered out)
            </label>
          </div>
        )}

        <div>
          <label className="block text-slate-400 mb-1">Account Notes</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
          />
        </div>

        {captureError && (
          <p className="rounded-xl border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-rose-200">
            {captureError}
          </p>
        )}

        {captureResult && (
          <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/5 px-3 py-2.5 space-y-1.5">
            <div className="flex flex-wrap items-center gap-2 font-semibold text-emerald-200">
              <CheckCircle2 className="h-4 w-4" />
              <span>
                {captureResult.outcome === 'created'
                  ? `Lead #${captureResult.leadId} created`
                  : 'Duplicate matched — existing lead reused'}
              </span>
              <span className="font-mono-num text-white">
                score {captureResult.score.total}/100 · {captureResult.score.tier}
              </span>
              {captureResult.firstTouchPreserved && (
                <span className="text-[10px] text-slate-400">first-touch preserved</span>
              )}
            </div>
            <ul className="space-y-1 text-[11px]">
              {captureResult.signals.map((s) => (
                <li key={s.code} className="flex items-start gap-2">
                  <span className="font-mono-num shrink-0 text-sky-300">
                    {s.points}/{s.max}
                  </span>
                  <span className="text-slate-300">
                    {s.label} — <span className="text-slate-500">{s.reason}</span>
                  </span>
                </li>
              ))}
            </ul>
            {captureResult.warnings.map((w, i) => (
              <p key={i} className="text-[11px] text-amber-300">
                warning: {w}
              </p>
            ))}
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
          >
            {captureResult ? 'Done' : 'Cancel'}
          </button>
          {!captureResult && (
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-5 py-2 font-extrabold text-[#041024] cursor-pointer"
            >
              {busy ? 'Saving...' : editing ? 'Update Lead' : 'Capture Lead'}
            </button>
          )}
        </div>
      </form>
    </ModalFrame>
  );
};
