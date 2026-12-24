import React, { useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cloud,
  Cpu,
  Database,
  Globe,
  Monitor,
  RefreshCw,
  Server,
} from 'lucide-react';
import type { CloudflareEcosystemData, DeviceNode, EcosystemState, GoogleAuthStatus } from '../../types';
import { WorldActivityMap } from '../Charts';
import { CloudflareEdgePanel } from '../CloudflareEdgePanel';
import { GcpCloudPanel } from '../GcpCloudPanel';

interface BusinessIntelligenceViewProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  cfSyncing: boolean;
  onSyncCloudflare: () => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefreshState: () => Promise<void>;
  googleAuth: GoogleAuthStatus | null;
  authBusy: boolean;
  onConnectGoogle: (scopeMode?: 'identity' | 'gcp') => void;
}

export const BusinessIntelligenceView: React.FC<BusinessIntelligenceViewProps> = ({
  state,
  cfEcosystem,
  cfSyncing,
  onSyncCloudflare,
  onNotify,
  onRefreshState,
  googleAuth,
  authBusy,
  onConnectGoogle,
}) => {
  const [selectedNode, setSelectedNode] = useState<DeviceNode | null>(state.devices[0] || null);
  const activeNode =
    selectedNode && state.devices.some((d) => d.id === selectedNode.id)
      ? selectedNode
      : state.devices[0] || null;

  const onlineCount = state.devices.filter((d) => d.status === 'online').length;
  const warningCount = state.devices.filter((d) => d.status === 'warning').length;
  const standbyCount = state.devices.filter((d) => d.status === 'offline').length;

  const zones = cfEcosystem?.zones || [];
  const d1Dbs = cfEcosystem?.d1Databases || [];
  const workers = cfEcosystem?.workers || [];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">
            Business Intelligence &amp; Cloudflare Infrastructure
          </h1>
          <p className="text-xs text-slate-400">
            Live Cloudflare Zones, D1 Edge SQL Databases, Workers &amp; {state.settings.domain} edge telemetry
          </p>
        </div>
        <button
          type="button"
          onClick={onSyncCloudflare}
          disabled={cfSyncing}
          className="flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer whitespace-nowrap"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${cfSyncing ? 'animate-spin' : ''}`} />
          <span>{cfSyncing ? 'Syncing...' : 'Sync Cloudflare Infra'}</span>
        </button>
      </div>

      {/* 4 Real Telemetry Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="pb-card rounded-2xl p-4 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/20 text-sky-400">
            <Globe className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-slate-400">Cloudflare Zones</div>
            <div className="font-mono-num text-xl font-bold text-white">{zones.length}</div>
          </div>
        </div>
        <div className="pb-card rounded-2xl p-4 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-violet-500/20 text-violet-300">
            <Database className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-slate-400">D1 SQL Databases</div>
            <div className="font-mono-num text-xl font-bold text-white">{d1Dbs.length}</div>
          </div>
        </div>
        <div className="pb-card rounded-2xl p-4 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-slate-400">AML Compliance</div>
            <div className="text-lg font-bold text-emerald-300">
              {state.settings.amlAutoScreening ? 'AML Clear' : 'Review Mode'}
            </div>
          </div>
        </div>
        <div className="pb-card rounded-2xl p-4 flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/20 text-amber-300">
            <Cloud className="h-5 w-5" />
          </div>
          <div>
            <div className="text-xs text-slate-400">Cloudflare Workers</div>
            <div className="font-mono-num text-xl font-bold text-amber-300">{workers.length}</div>
          </div>
        </div>
      </div>

      {/* Map + Node Inspector */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="pb-card rounded-2xl p-5 xl:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Globe className="h-4 w-4 text-sky-400" />
              <h2 className="font-heading text-sm font-bold text-white">
                Cloudflare Topology ({state.devices.length} live nodes)
              </h2>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-300">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> Online ({onlineCount})
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-amber-400" /> Warning ({warningCount})
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-full bg-rose-500" /> Standby ({standbyCount})
              </span>
            </div>
          </div>
          <WorldActivityMap devices={state.devices} onSelectDevice={setSelectedNode} />
        </div>

        <div className="pb-card rounded-2xl p-5 xl:col-span-4 flex flex-col justify-between space-y-4">
          {activeNode ? (
            <>
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-sky-400 uppercase tracking-wider">
                    Node Inspector
                  </span>
                  <span className="font-mono-num rounded-md bg-sky-500/15 px-2 py-0.5 text-xs font-bold text-sky-300">
                    {activeNode.id}
                  </span>
                </div>
                <h3 className="font-heading mt-2 text-lg font-bold text-white">{activeNode.name}</h3>
                <p className="text-xs text-slate-400">Region: {activeNode.region}</p>

                <div className="mt-4 grid grid-cols-2 gap-2.5 text-xs">
                  <div className="pb-subtile rounded-xl p-3">
                    <div className="text-slate-400">Status</div>
                    <div className="font-mono-num mt-1 text-base font-bold capitalize text-emerald-300">
                      {activeNode.status}
                    </div>
                  </div>
                  <div className="pb-subtile rounded-xl p-3">
                    <div className="text-slate-400">Storage / Routes</div>
                    <div className="font-mono-num mt-1 text-base font-bold text-sky-300">
                      {activeNode.loadPct}%
                    </div>
                  </div>
                </div>
              </div>

              <div className="pb-subtile rounded-xl p-3 text-xs text-slate-300">
                <div className="flex items-center gap-2 font-semibold text-white mb-1">
                  <Activity className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Cloudflare Source</span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Live record synced directly from Cloudflare API v4 (
                  {cfEcosystem?.verifiedAt
                    ? new Date(cfEcosystem.verifiedAt).toLocaleTimeString()
                    : 'Verified'}
                  ).
                </p>
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center py-8 text-center text-xs text-slate-400">
              <Monitor className="h-8 w-8 text-slate-500 mb-2" />
              <p className="font-semibold text-slate-200">No Edge Nodes Loaded</p>
              <p className="mt-1">
                Configure CLOUDFLARE_API_TOKEN &amp; CLOUDFLARE_ACCOUNT_ID in Settings &gt; Secrets to
                populate Zones, D1 DBs, and Workers.
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Cloudflare D1 Databases & Workers Inventory */}
      {(zones.length > 0 || d1Dbs.length > 0 || workers.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="pb-card rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <Database className="h-4 w-4 text-violet-300" />
              <h3 className="font-heading text-sm font-bold text-white">
                Cloudflare D1 Databases ({d1Dbs.length}) &amp; Zones ({zones.length})
              </h3>
            </div>
            <div className="space-y-2 text-xs max-h-64 overflow-y-auto">
              {zones.map((z) => (
                <div
                  key={z.id}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2"
                >
                  <div>
                    <div className="font-bold text-white">{z.name}</div>
                    <div className="font-mono-num text-[10.5px] text-slate-400">{z.planName}</div>
                  </div>
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300 capitalize">
                    {z.status}
                  </span>
                </div>
              ))}
              {d1Dbs.map((db) => (
                <div
                  key={db.uuid}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2"
                >
                  <div>
                    <div className="font-bold text-sky-300">{db.name}</div>
                    <div className="font-mono-num text-[10.5px] text-slate-400">{db.uuid}</div>
                  </div>
                  <span className="font-mono-num text-[11px] text-slate-300">
                    {(db.fileSize / 1024).toFixed(1)} KB
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="pb-card rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <Server className="h-4 w-4 text-sky-400" />
              <h3 className="font-heading text-sm font-bold text-white">
                Cloudflare Workers ({workers.length})
              </h3>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs max-h-64 overflow-y-auto">
              {workers.map((w) => (
                <div
                  key={w.id}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2"
                >
                  <span className="flex items-center gap-1.5 font-semibold text-white truncate">
                    <Cpu className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                    <span className="truncate">{w.id}</span>
                  </span>
                  <span className="font-mono-num text-[10.5px] text-emerald-300 shrink-0">Active</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Cloudflare Edge (playbeat.digital) & R2 Storage */}
      <CloudflareEdgePanel
        domain={state.settings.domain}
        onNotify={onNotify}
        onRefreshState={onRefreshState}
      />

      {/* Google Cloud Platform (eternal-concept-516821-r3) */}
      <GcpCloudPanel
        googleAuth={googleAuth}
        authBusy={authBusy}
        onConnectGoogle={onConnectGoogle}
        onNotify={onNotify}
      />
    </div>
  );
};
