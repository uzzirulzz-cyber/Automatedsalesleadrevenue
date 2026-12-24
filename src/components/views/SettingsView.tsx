import React, { useState } from 'react';
import { CheckCircle2, RotateCcw, Settings as SettingsIcon } from 'lucide-react';
import type { EcosystemState, WorkspaceSettings } from '../../types';

interface SettingsViewProps {
  state: EcosystemState;
  onSaveSettings: (patch: Partial<WorkspaceSettings>) => Promise<void>;
  onRequestReset: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({ state, onSaveSettings, onRequestReset }) => {
  const [organization, setOrganization] = useState(state.settings.organization);
  const [domain, setDomain] = useState(state.settings.domain);
  const [baseCurrency, setBaseCurrency] = useState(state.settings.baseCurrency);
  const [twoFactorRequired, setTwoFactorRequired] = useState(state.settings.twoFactorRequired);
  const [amlAutoScreening, setAmlAutoScreening] = useState(state.settings.amlAutoScreening);
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSaveSettings({
        organization,
        domain,
        baseCurrency,
        twoFactorRequired,
        amlAutoScreening,
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 max-w-4xl">
      <div>
        <h1 className="font-heading text-xl font-bold text-white">Workspace &amp; Platform Settings</h1>
        <p className="text-xs text-slate-400">
          Organization identity, currency configuration, and compliance guardrails
        </p>
      </div>

      <form onSubmit={handleSave} className="pb-card rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2 border-b border-sky-400/15 pb-3">
          <SettingsIcon className="h-4 w-4 text-sky-400" />
          <h2 className="font-heading text-sm font-bold text-white">Organization Profile</h2>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 text-xs">
          <div>
            <label className="block text-slate-400 mb-1">Legal Entity Name</label>
            <input
              type="text"
              value={organization}
              onChange={(e) => setOrganization(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 text-white focus:border-sky-400 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Primary Workspace Domain</label>
            <input
              type="text"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 text-white focus:border-sky-400 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Reporting Base Currency</label>
            <select
              value={baseCurrency}
              onChange={(e) => setBaseCurrency(e.target.value as WorkspaceSettings['baseCurrency'])}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3.5 py-2.5 text-white focus:border-sky-400 focus:outline-none"
            >
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
              <option value="PKR">PKR (₨)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-2">
          <label className="pb-subtile flex items-center justify-between rounded-xl p-3.5 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-white">Hardware 2FA Enforcement</div>
              <div className="text-[11px] text-slate-400">Require MFA for all Treasury withdrawals</div>
            </div>
            <input
              type="checkbox"
              checked={twoFactorRequired}
              onChange={(e) => setTwoFactorRequired(e.target.checked)}
              className="h-4 w-4 accent-sky-400"
            />
          </label>
          <label className="pb-subtile flex items-center justify-between rounded-xl p-3.5 cursor-pointer">
            <div>
              <div className="text-xs font-bold text-white">Automated AML Screening</div>
              <div className="text-[11px] text-slate-400">Continuous counterparty sanctions check</div>
            </div>
            <input
              type="checkbox"
              checked={amlAutoScreening}
              onChange={(e) => setAmlAutoScreening(e.target.checked)}
              className="h-4 w-4 accent-emerald-400"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-sky-400/15">
          <button
            type="button"
            onClick={onRequestReset}
            className="flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Local Cache &amp; Re-Sync Cloudflare</span>
          </button>
          <button
            type="submit"
            disabled={saving}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-5 py-2 text-xs font-extrabold text-[#041024] hover:brightness-110 cursor-pointer"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving...' : 'Save Configuration'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
