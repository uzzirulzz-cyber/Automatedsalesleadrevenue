import React from 'react';
import { Cloud, GitBranch, ShieldCheck } from 'lucide-react';
import type { PolarOverview, StorefrontOverview } from '../../types';

interface SourceStatusStripProps {
  overview: StorefrontOverview | null;
  polar: PolarOverview | null;
}

export const SourceStatusStrip: React.FC<SourceStatusStripProps> = ({ overview, polar }) => {
  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
      <div className="pb-card rounded-2xl p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-bold text-white">
            <Cloud className="h-4 w-4 text-sky-400" />
            Cloudflare KV Storefront
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              overview?.cloudflareKv.verified
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {overview?.cloudflareKv.verified ? 'Verified KV Live' : 'Pending CF Secret'}
          </span>
        </div>
        <div className="font-mono-num text-[11px] text-slate-300">
          Namespace: {overview?.cloudflareKv.namespaceId || 'bcc870e4a4b24a08b7b110a1c86a7b3e'}
        </div>
        <div className="text-[11px] text-slate-400">
          {overview
            ? `${overview.counts.digitalProducts.toLocaleString()} SKUs · ${overview.counts.businessServices} Services · ${overview.counts.liveTvChannels} TV Channels`
            : 'Loading catalog counts...'}
        </div>
      </div>

      <div className="pb-card rounded-2xl p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-bold text-white">
            <GitBranch className="h-4 w-4 text-violet-400" />
            GitHub Source Repo
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              overview?.github.verified
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-slate-700/70 text-slate-300'
            }`}
          >
            {overview?.github.verified
              ? `SHA ${overview.github.latestCommitSha || 'Verified'}`
              : 'GITHUB_TOKEN Needed'}
          </span>
        </div>
        <div className="font-mono-num text-[11px] text-sky-300 truncate">
          {overview?.github.repo || 'uzzirulzz-cyber/storefulhistorylnew'}
        </div>
        <div className="text-[11px] text-slate-400 truncate">
          {overview?.github.verified
            ? `${overview.github.branch} · ${overview.github.latestCommitMessage || 'Synced'}`
            : 'Add GITHUB_TOKEN in Settings > Secrets for live repo commit verification'}
        </div>
      </div>

      <div className="pb-card rounded-2xl p-4 space-y-1.5">
        <div className="flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-bold text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            Polar Merchant Org
          </span>
          <span
            className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
              polar?.configured && !polar.error
                ? 'bg-emerald-500/15 text-emerald-300'
                : 'bg-amber-500/15 text-amber-300'
            }`}
          >
            {polar?.configured && !polar.error ? 'Confirmed' : 'Secret Needed'}
          </span>
        </div>
        <div className="text-xs font-bold text-white truncate">
          {polar?.organizations[0]?.name || 'PLAYBEAT DIGITAL PRIVATE LIMITED'}
        </div>
        <div className="font-mono-num text-[11px] text-slate-400 truncate">
          {polar?.organizations[0]
            ? `${polar.organizations[0].slug} · ${polar.products.length} published products`
            : 'Configure POLAR_ACCESS_TOKEN in Settings > Secrets'}
        </div>
      </div>
    </div>
  );
};
