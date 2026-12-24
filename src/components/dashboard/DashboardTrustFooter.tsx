import React from 'react';
import { ShieldCheck, Globe, Cpu, Handshake, Rocket, ArrowRight } from 'lucide-react';
import type { EcosystemState } from '../../types';

interface DashboardTrustFooterProps {
  state: EcosystemState;
  onOpenEcosystemModal: () => void;
}

export const DashboardTrustFooter: React.FC<DashboardTrustFooterProps> = ({
  state,
  onOpenEcosystemModal,
}) => {
  return (
    <footer className="pb-card rounded-2xl px-4 py-3.5">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-1 lg:items-center lg:justify-between lg:gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-400 ring-1 ring-sky-400/25">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-white">Enterprise Security</div>
              <div className="text-[11px] text-slate-400">OAuth 2.0 & Audit Logging</div>
            </div>
          </div>

          <div className="hidden lg:block h-8 w-px bg-sky-400/15" />

          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-cyan-500/15 text-cyan-400 ring-1 ring-cyan-400/25">
              <Globe className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-white">Cloudflare Edge</div>
              <div className="text-[11px] text-slate-400">{state.settings.domain} · D1 & KV</div>
            </div>
          </div>

          <div className="hidden lg:block h-8 w-px bg-sky-400/15" />

          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-300 ring-1 ring-indigo-400/25">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-white">AI-Powered Intelligence</div>
              <div className="text-[11px] text-slate-400">Gemini Executive Scoring</div>
            </div>
          </div>

          <div className="hidden lg:block h-8 w-px bg-sky-400/15" />

          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300 ring-1 ring-sky-400/25">
              <Handshake className="h-5 w-5" />
            </div>
            <div>
              <div className="text-xs font-bold text-white">Verified Billing</div>
              <div className="text-[11px] text-slate-400">Polar.sh & TRON TRC-20</div>
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenEcosystemModal}
          className="flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 via-sky-400 to-blue-500 px-4 py-2.5 text-xs font-extrabold text-[#041024] shadow-[0_0_24px_rgba(56,189,248,0.4)] hover:brightness-110 transition whitespace-nowrap cursor-pointer shrink-0"
        >
          <Rocket className="h-4 w-4" />
          <span>Explore the Full Ecosystem</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </footer>
  );
};
