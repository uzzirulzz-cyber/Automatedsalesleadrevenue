import React from 'react';
import { Tv } from 'lucide-react';
import type { StorefrontLiveTvChannel } from '../../types';

interface LiveTvChannelsPanelProps {
  channels: StorefrontLiveTvChannel[];
  query: string;
}

export const LiveTvChannelsPanel: React.FC<LiveTvChannelsPanelProps> = ({ channels, query }) => {
  const filteredChannels = channels.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.country.toLowerCase().includes(q)
    );
  });

  return (
    <div className="pb-card rounded-2xl p-4 space-y-4">
      <div className="flex items-center gap-2.5">
        <Tv className="h-3.5 w-3.5 text-sky-400" />
        <span className="font-bold text-white">LIVE TV Channels ({channels.length})</span>
      </div>

      {filteredChannels.length === 0 ? (
        <div className="rounded-xl border border-dashed border-sky-400/20 p-6 text-center text-xs text-slate-400">
          No confirmed LIVE TV channels match this filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {filteredChannels.map((ch) => (
            <div key={ch.id} className="pb-subtile rounded-xl p-3.5 space-y-1.5 border border-sky-400/15">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-white truncate">{ch.name}</span>
                <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300 shrink-0">
                  {ch.quality}
                </span>
              </div>
              <div className="text-[11px] text-sky-300">
                {ch.category} · {ch.country}
              </div>
              <div className="text-[11px] text-slate-400 line-clamp-1">{ch.nowPlaying}</div>
              <div className="font-mono-num text-[10px] text-slate-500 truncate">{ch.streamUrl}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
