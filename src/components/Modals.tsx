import React, { useState } from 'react';
import { CheckCircle2, Globe2, Layers, Rocket, ShieldCheck } from 'lucide-react';
import type { NavPage } from '../types';

import { ModalFrame } from './ModalFrame';
export { LeadFormModal } from './LeadFormModal';
export { TradeModal, WalletTxModal, ConvertPointsModal } from './TransactionModals';
export const CampaignModal: React.FC<{
  onClose: () => void;
  onLaunch: (payload: {
    name: string;
    industry: string;
    region: string;
    channel: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
  }) => Promise<void>;
}> = ({ onClose, onLaunch }) => {
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('Real Estate');
  const [region, setRegion] = useState('MENA');
  const [channel, setChannel] = useState<'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp'>('WhatsApp');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      await onLaunch({ name: name.trim(), industry, region, channel });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalFrame
      title="Launch LeadPulse21 Campaign"
      subtitle="Waterfall-verified audience dispatch"
      onClose={onClose}
    >
      <form onSubmit={submit} className="space-y-3 text-xs">
        <div>
          <label className="block text-slate-400 mb-1">Campaign Title</label>
          <input
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-2 text-white"
          />
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-slate-400 mb-1">Industry</label>
            <select
              value={industry}
              onChange={(e) => setIndustry(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-2.5 py-2 text-white"
            >
              <option>Fintech</option>
              <option>SaaS</option>
              <option>E-commerce</option>
              <option>Real Estate</option>
              <option>Logistics</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Region</label>
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-2.5 py-2 text-white"
            >
              <option>APAC</option>
              <option>EMEA</option>
              <option>MENA</option>
              <option>Americas</option>
              <option>Global</option>
            </select>
          </div>
          <div>
            <label className="block text-slate-400 mb-1">Channel</label>
            <select
              value={channel}
              onChange={(e) =>
                setChannel(e.target.value as 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp')
              }
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] px-2.5 py-2 text-white"
            >
              <option value="WhatsApp">WhatsApp</option>
              <option value="Email + WhatsApp">Email + WhatsApp</option>
              <option value="Multi-Channel">Multi-Channel</option>
            </select>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={busy}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-green-500 px-5 py-2 font-extrabold text-[#031a0d] cursor-pointer"
          >
            <Rocket className="h-3.5 w-3.5" />
            <span>{busy ? 'Launching...' : 'Launch Now'}</span>
          </button>
        </div>
      </form>
    </ModalFrame>
  );
};

export const EcosystemModal: React.FC<{
  onClose: () => void;
  onNavigate: (page: NavPage) => void;
}> = ({ onClose, onNavigate }) => {
  const modules: Array<{ id: NavPage; name: string; desc: string }> = [
    {
      id: 'trade',
      name: 'Digital Asset Exchange',
      desc: 'Live Coinbase spot quotes for BTC, ETH, SOL, XRP, BNB',
    },
    { id: 'bi', name: 'Cloudflare Edge & BI', desc: 'Live Cloudflare Zones, D1 Databases, Workers & DNS' },
    { id: 'leadpulse', name: 'LeadPulse21 AI', desc: 'Verified Cloudflare D1 B2B leads, quotes & outreach' },
    { id: 'whatsapp', name: 'WhatsApp Business Hub', desc: 'Cloudflare D1 inbox & KV Meta Business status' },
    { id: 'wallet', name: 'Treasury & Payments', desc: 'TRON TRC-20 wallet, Polar.sh & settlement rails' },
    { id: 'analytics', name: 'PlayBeat AI Reports', desc: 'Live Gemini executive insights & telemetry' },
  ];
  return (
    <ModalFrame
      title="PLAYBEAT GLOBAL ECOSYSTEM"
      subtitle="EVERYTHING DIGITAL. ONE PLATFORM."
      onClose={onClose}
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
        {modules.map((m) => (
          <button
            key={m.id}
            type="button"
            onClick={() => {
              onNavigate(m.id);
              onClose();
            }}
            className="pb-subtile rounded-xl p-3 text-left hover:border-sky-400/50 transition cursor-pointer"
          >
            <div className="flex items-center gap-1.5 font-bold text-white">
              <Layers className="h-3.5 w-3.5 text-sky-400" />
              <span>{m.name}</span>
            </div>
            <p className="mt-1 text-[11px] text-slate-400">{m.desc}</p>
          </button>
        ))}
      </div>
      <div className="mt-4 flex items-center justify-between rounded-xl border border-emerald-400/20 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200">
        <span className="flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          Bank-grade protection · AWS &amp; Google Cloud
        </span>
        <Globe2 className="h-4 w-4 text-sky-300" />
      </div>
    </ModalFrame>
  );
};

export const ConfirmModal: React.FC<{
  title: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}> = ({ title, message, confirmLabel = 'Confirm', danger = true, onClose, onConfirm }) => {
  const [busy, setBusy] = useState(false);
  return (
    <ModalFrame title={title} onClose={onClose}>
      <p className="text-xs leading-relaxed text-slate-300">{message}</p>
      <div className="mt-5 flex justify-end gap-2 text-xs">
        <button
          type="button"
          onClick={onClose}
          className="rounded-xl border border-sky-400/20 px-4 py-2 font-semibold text-slate-300 cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await onConfirm();
              onClose();
            } finally {
              setBusy(false);
            }
          }}
          className={`flex items-center gap-1.5 rounded-xl px-4 py-2 font-bold cursor-pointer ${
            danger
              ? 'bg-rose-500 text-white hover:bg-rose-600'
              : 'bg-sky-500 text-[#041024] hover:brightness-110'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>{busy ? 'Working...' : confirmLabel}</span>
        </button>
      </div>
    </ModalFrame>
  );
};
