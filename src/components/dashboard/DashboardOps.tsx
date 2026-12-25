import React from 'react';
import { Cloud, Database, CheckCircle2, Monitor } from 'lucide-react';
import type { EcosystemState, CloudflareEcosystemData, NavPage } from '../../types';

interface DashboardOpsProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  onNavigate: (page: NavPage) => void;
}

export const DashboardOps: React.FC<DashboardOpsProps> = ({ state, cfEcosystem, onNavigate }) => {
  const cfConnected = Boolean(cfEcosystem?.configured && cfEcosystem.verifiedAt && !cfEcosystem.error);
  const onlineDevices = state.devices.filter((d) => d.status === 'online').length;

  return (
    <section className="pb-card card rounded-2xl p-4 xl:col-span-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/20 text-sky-300">
              <Cloud className="h-4 w-4" />
            </div>
            <h2 className="font-heading text-[15px] font-bold text-white">Cloudflare & Operations</h2>
            <span
              className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-semibold ring-1 ${
                cfConnected
                  ? 'bg-emerald-500/20 text-emerald-300 ring-emerald-400/30'
                  : 'bg-amber-500/20 text-amber-200 ring-amber-400/30'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${cfConnected ? 'bg-emerald-400' : 'bg-amber-400'}`}
              />
              {cfConnected ? 'Synced' : 'Unconfigured'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('bi')}
            className="text-[11px] font-semibold text-sky-400 hover:text-sky-300 cursor-pointer whitespace-nowrap"
          >
            Inspect Edge →
          </button>
        </div>

        {/* 4 Ops Tiles */}
        <div className="mt-3 grid grid-cols-4 gap-2">
          <div
            onClick={() => onNavigate('bi')}
            className="pb-subtile cursor-pointer rounded-xl p-2.5 text-center hover:border-sky-400/40 transition"
          >
            <Globe className="mx-auto h-5 w-5 text-sky-400" />
            <div className="font-mono-num mt-1.5 text-base font-bold text-white">
              {cfConnected ? cfEcosystem?.zones.length : '—'}
            </div>
            <div className="text-[10px] text-slate-400 leading-tight">CF Zones</div>
          </div>
          <div
            onClick={() => onNavigate('bi')}
            className="pb-subtile cursor-pointer rounded-xl p-2.5 text-center hover:border-sky-400/40 transition"
          >
            <Database className="mx-auto h-5 w-5 text-violet-400" />
            <div className="font-mono-num mt-1.5 text-base font-bold text-white">
              {cfConnected ? cfEcosystem?.d1Databases.length : '—'}
            </div>
            <div className="text-[10px] text-slate-400 leading-tight">D1 DBs</div>
          </div>
          <div
            onClick={() => onNavigate('security')}
            className="pb-subtile cursor-pointer rounded-xl p-2.5 text-center hover:border-emerald-400/40 transition"
          >
            <CheckCircle2 className="mx-auto h-5 w-5 text-emerald-400" />
            <div className="mt-1.5 text-xs font-bold text-emerald-300">
              {state.settings.amlAutoScreening ? 'Auto screen' : 'Manual'}
            </div>
            <div className="text-[10px] text-slate-400 leading-tight">Compliance</div>
          </div>
          <div
            onClick={() => onNavigate('bi')}
            className="pb-subtile cursor-pointer rounded-xl p-2.5 text-center hover:border-amber-400/40 transition"
          >
            <Monitor className="mx-auto h-5 w-5 text-amber-400" />
            <div className="font-mono-num mt-1.5 text-base font-bold text-amber-300">
              {cfConnected ? cfEcosystem?.workers.length : '—'}
            </div>
            <div className="text-[10px] text-slate-400 leading-tight">Workers</div>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-200">
            Active Edge Topology ({state.devices.length} nodes)
          </span>
          <div className="flex items-center gap-3 text-[10.5px] text-slate-300">
            <span className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              Online ({onlineDevices})
            </span>
          </div>
        </div>

        <div className="mt-1">
          <WorldActivityMap />
        </div>
      </div>
    </section>
  );
};

function Globe({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function WorldActivityMap() {
  return <div className="h-32 rounded-xl border border-sky-400/10 p-2" />;
}
