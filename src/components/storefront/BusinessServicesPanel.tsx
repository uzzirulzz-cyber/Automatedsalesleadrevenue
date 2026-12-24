import React from 'react';
import { Briefcase, Loader2, Send } from 'lucide-react';
import type { StorefrontBusinessService } from '../../types';

interface BusinessServicesPanelProps {
  services: StorefrontBusinessService[];
  query: string;
  onPublishItem: (sku: string, name: string, description: string, usdAmount: number) => void;
  publishingSku: string | null;
}

export const BusinessServicesPanel: React.FC<BusinessServicesPanelProps> = ({
  services,
  query,
  onPublishItem,
  publishingSku,
}) => {
  const filteredServices = services.filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.sku.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.shortDescription.toLowerCase().includes(q)
    );
  });

  return (
    <div className="pb-card rounded-2xl p-4 space-y-4">
      <div className="flex items-center gap-2.5">
        <Briefcase className="h-3.5 w-3.5 text-violet-400" />
        <span className="font-bold text-white">Business Services ({services.length})</span>
      </div>

      {filteredServices.length === 0 ? (
        <div className="rounded-xl border border-dashed border-sky-400/20 p-6 text-center text-xs text-slate-400">
          No confirmed business services match this filter.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {filteredServices.map((svc) => (
            <div
              key={svc.sku}
              className="pb-subtile rounded-xl p-3.5 flex flex-col justify-between gap-2.5 border border-sky-400/20"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num text-[10px] font-bold text-violet-300">
                    {svc.sku} · {svc.category}
                  </span>
                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300">
                    {svc.packageLevel}
                  </span>
                </div>
                <div className="text-xs font-bold text-white">{svc.name}</div>
                <p className="text-[11px] text-slate-400 line-clamp-2">{svc.shortDescription}</p>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-sky-400/10">
                <div>
                  <span className="font-mono-num text-sm font-extrabold text-emerald-400">
                    ${svc.optionalUsd.toLocaleString()} USD
                  </span>
                  <span className="font-mono-num ml-1.5 text-[10.5px] text-slate-400">
                    {svc.deliveryTime}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={publishingSku !== null || svc.optionalUsd < 1}
                  onClick={() => void onPublishItem(svc.sku, svc.name, svc.shortDescription, svc.optionalUsd)}
                  className="flex items-center gap-1 rounded-lg bg-gradient-to-r from-sky-500 to-cyan-400 px-2.5 py-1 text-[10.5px] font-bold text-[#041024] hover:brightness-110 disabled:opacity-45 cursor-pointer"
                >
                  {publishingSku === svc.sku ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Send className="h-3 w-3" />
                  )}
                  <span>Publish Polar</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
