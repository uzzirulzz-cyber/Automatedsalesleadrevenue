import React, { useCallback } from 'react';
import { CheckCircle2, ExternalLink, Loader2, Package, Search, Send, Store } from 'lucide-react';
import type { StorefrontDigitalProduct, StorefrontOverview } from '../../types';

interface DigitalProductsPanelProps {
  products: StorefrontDigitalProduct[];
  totalMatches: number;
  query: string;
  category: string;
  overview: StorefrontOverview | null;
  onQueryChange: (value: string) => void;
  onCategoryChange: (value: string) => void;
  onSearch: () => void;
  searching: boolean;
  onPublishItem: (sku: string, name: string, description: string, usdAmount: number) => void;
  publishingSku: string | null;
}

export const DigitalProductsPanel: React.FC<DigitalProductsPanelProps> = ({
  products,
  totalMatches,
  query,
  category,
  overview,
  onQueryChange,
  onCategoryChange,
  onSearch,
  searching,
  onPublishItem,
  publishingSku,
}) => {
  const handlePublishItemToPolar = useCallback(
    (sku: string, name: string, description: string, usdAmount: number) => {
      void onPublishItem(sku, name, description, usdAmount);
    },
    [onPublishItem],
  );

  return (
    <div className="pb-card rounded-2xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-400/15 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onCategoryChange('digital')}
            className="flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold bg-sky-500 text-[#041024] cursor-pointer"
          >
            <Package className="h-3.5 w-3.5" />
            <span>Digital Products ({overview?.counts.digitalProducts.toLocaleString() || 0})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {overview && overview.counts.categories.length > 0 && (
            <select
              value={category}
              onChange={(e) => void onCategoryChange(e.target.value)}
              className="rounded-xl border border-sky-400/20 bg-[#08132c] px-3 py-1.5 text-xs text-white focus:outline-none"
            >
              <option value="all">All Categories</option>
              {overview.counts.categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onSearch();
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={query}
                onChange={(e) => void onQueryChange(e.target.value)}
                placeholder="Search SKU, title, platform..."
                className="w-52 rounded-xl border border-sky-400/20 bg-[#08132c] py-1.5 pl-8 pr-3 text-xs text-white focus:border-sky-400 focus:outline-none"
              />
            </div>
            <button
              type="submit"
              disabled={searching}
              className="rounded-xl bg-sky-500/20 border border-sky-400/30 px-3 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/30 cursor-pointer"
            >
              {searching ? '...' : 'Filter'}
            </button>
          </form>
        </div>
      </div>

      {products.length === 0 ? (
        <div className="rounded-xl border border-dashed border-sky-400/20 p-6 text-center text-xs text-slate-400">
          <Store className="mx-auto mb-2 h-7 w-7 text-slate-500" />
          No confirmed digital SKUs returned. Ensure CLOUDFLARE_API_TOKEN or GITHUB_TOKEN is configured in
          Settings &gt; Secrets.
        </div>
      ) : (
        <div className="space-y-2">
          <div className="text-[11px] text-slate-400">
            Showing {products.length} of {totalMatches.toLocaleString()} confirmed supplier-verified items
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {products.map((item) => {
              const canPolar = item.priceUsd >= 1;
              return (
                <div
                  key={item.sku}
                  className="pb-subtile rounded-xl p-3.5 flex flex-col justify-between gap-2.5 border border-sky-400/15"
                >
                  <div className="space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono-num text-[10px] font-bold text-sky-300">
                        {item.publicCode} · {item.platform}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300 shrink-0">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        Verified
                      </span>
                    </div>
                    <div className="text-xs font-bold text-white line-clamp-1">{item.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {item.category} · {item.region} · {item.stockStatus} ({item.stockCount})
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-sky-400/10">
                    <div>
                      <span className="font-mono-num text-sm font-extrabold text-emerald-400">
                        ${item.priceUsd.toFixed(2)}
                      </span>
                      <span className="font-mono-num ml-1.5 text-[10.5px] text-slate-400">
                        PKR {item.pricePkr.toLocaleString()}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {item.productUrl && (
                        <a
                          href={item.productUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg border border-sky-400/20 p-1.5 text-slate-300 hover:text-white"
                          title="Supplier Reference"
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      <button
                        type="button"
                        disabled={!canPolar || publishingSku !== null}
                        onClick={() =>
                          void handlePublishItemToPolar(
                            item.publicCode,
                            item.name,
                            `${item.platform} ${item.category} (${item.region})`,
                            item.priceUsd,
                          )
                        }
                        title={
                          canPolar
                            ? 'Publish verified SKU to Polar (PLAYBEAT DIGITAL PRIVATE LIMITED)'
                            : 'Polar minimum price is $1.00 USD'
                        }
                        className="flex items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[10.5px] font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40 cursor-pointer"
                      >
                        {publishingSku === item.publicCode ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Send className="h-3 w-3" />
                        )}
                        <span>{canPolar ? 'Push to Polar' : '<$1.00'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
