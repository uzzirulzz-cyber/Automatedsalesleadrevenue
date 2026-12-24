import { errorMessage } from '../../lib/errorMessage';
import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, Package, RefreshCw } from 'lucide-react';
import { api } from '../../lib/api';
import type { PolarOverview, StorefrontOverview } from '../../types';
import { BusinessServicesPanel } from './BusinessServicesPanel';
import { DigitalProductsPanel } from './DigitalProductsPanel';
import { LiveTvChannelsPanel } from './LiveTvChannelsPanel';
import { PolarGatewayPanel } from '../PolarGatewayPanel';
import { QatomGatewayPanel } from '../QatomGatewayPanel';
import { SourceStatusStrip } from './SourceStatusStrip';

export interface StorefrontCommerceViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefreshState: () => Promise<void>;
}

export const StorefrontCommerceView: React.FC<StorefrontCommerceViewProps> = ({
  onNotify,
  onRefreshState,
}) => {
  const [overview, setOverview] = useState<StorefrontOverview | null>(null);
  const [polar, setPolar] = useState<PolarOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);

  const [activeTab, setActiveTab] = useState<'digital' | 'services' | 'livetv'>('digital');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [products, setProducts] = useState<StorefrontOverview['featuredDigitalProducts']>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [searching, setSearching] = useState(false);
  const [publishingSku, setPublishingSku] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [sf, pl] = await Promise.all([
        api.getStorefrontOverview(),
        api.getPolarOverview().catch(() => null),
      ]);
      setOverview(sf);
      if (pl) setPolar(pl);
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Unable to load verified storefront catalog.'));
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSearchCatalog = async (nextQ = query, nextCat = category) => {
    setSearching(true);
    try {
      const res = await api.queryStorefrontCatalog({
        q: nextQ.trim(),
        category: nextCat,
        limit: 18,
        offset: 0,
      });
      setProducts(res.items);
      setTotalMatches(res.total);
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Catalog search failed.'));
    } finally {
      setSearching(false);
    }
  };

  const handleForceSync = async () => {
    setSyncing(true);
    try {
      const sf = await api.syncStorefrontCatalog();
      setOverview(sf);
      await handleSearchCatalog(query, category);
      await onRefreshState();
      onNotify(
        'success',
        `Verified ${sf.counts.digitalProducts.toLocaleString()} digital SKUs and ${sf.counts.businessServices} services from true sources.`,
      );
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Storefront sync failed.'));
    } finally {
      setSyncing(false);
    }
  };

  const handlePublishItemToPolar = async (
    sku: string,
    name: string,
    description: string,
    usdAmount: number,
  ) => {
    const orgId = polar?.organizations[0]?.id;
    if (!orgId) {
      onNotify('error', 'Configure POLAR_ACCESS_TOKEN for PLAYBEAT DIGITAL PRIVATE LIMITED first.');
      return;
    }
    const priceCents = Math.round(usdAmount * 100);
    if (priceCents < 100) {
      onNotify('error', 'Polar checkout requires at least $1.00 USD minimum price.');
      return;
    }

    setPublishingSku(sku);
    try {
      const res = await api.createPolarProduct({
        organizationId: orgId,
        name: name.slice(0, 96),
        description: `[${sku}] ${description}`.slice(0, 240),
        priceUsdCents: priceCents,
        recurringInterval: null,
      });
      setPolar(res.overview);
      await onRefreshState();
      onNotify('success', `Published confirmed SKU ${sku} to Polar (${polar.organizations[0].name}).`);
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Failed to publish item to Polar.'));
    } finally {
      setPublishingSku(null);
    }
  };

  const filteredServices = (overview?.businessServices || []).filter((s) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      s.name.toLowerCase().includes(q) ||
      s.sku.toLowerCase().includes(q) ||
      s.category.toLowerCase().includes(q) ||
      s.shortDescription.toLowerCase().includes(q)
    );
  });

  const filteredChannels = (overview?.liveTvChannels || []).filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.country.toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">
            Storefront, Polar &amp; Qatom Agentic Commerce
          </h1>
          <p className="text-xs text-slate-400">
            Verified catalog synced from Cloudflare KV (playbeat-digital-kv) &amp; GitHub store repository,
            wired to Polar.sh and Qatom MCP
          </p>
        </div>

        <button
          type="button"
          disabled={syncing}
          onClick={() => void handleForceSync()}
          className="flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3.5 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          <span>{syncing ? 'Syncing True Sources...' : 'Sync Storefront Catalog'}</span>
        </button>
      </div>

      {/* Verified Source Status Strip */}
      <SourceStatusStrip overview={overview} polar={polar} />

      {/* Confirmed Storefront Catalog Explorer */}
      <div className="pb-card rounded-2xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-sky-400/15 pb-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setActiveTab('digital')}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                activeTab === 'digital'
                  ? 'bg-sky-500 text-[#041024]'
                  : 'border border-sky-400/20 bg-[#08132c] text-slate-300 hover:text-white'
              }`}
            >
              <Package className="h-3.5 w-3.5" />
              <span>Digital Products ({overview?.counts.digitalProducts.toLocaleString() || 0})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('services')}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                activeTab === 'services'
                  ? 'bg-sky-500 text-[#041024]'
                  : 'border border-sky-400/20 bg-[#08132c] text-slate-300 hover:text-white'
              }`}
            >
              <span className="font-bold text-white">Business Services</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('livetv')}
              className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold cursor-pointer ${
                activeTab === 'livetv'
                  ? 'bg-sky-500 text-[#041024]'
                  : 'border border-sky-400/20 bg-[#08132c] text-slate-300 hover:text-white'
              }`}
            >
              <span className="font-bold text-white">LIVE TV Channels</span>
            </button>
          </div>
        </div>

        {loading && !overview ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-slate-400">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Loading verified storefront catalog...</span>
          </div>
        ) : activeTab === 'digital' ? (
          <DigitalProductsPanel
            products={products}
            totalMatches={totalMatches}
            query={query}
            category={category}
            overview={overview}
            onQueryChange={setQuery}
            onCategoryChange={setCategory}
            onSearch={() => void handleSearchCatalog(query, category)}
            searching={searching}
            onPublishItem={handlePublishItemToPolar}
            publishingSku={publishingSku}
          />
        ) : activeTab === 'services' ? (
          <BusinessServicesPanel
            services={filteredServices}
            query={query}
            onPublishItem={handlePublishItemToPolar}
            publishingSku={publishingSku}
          />
        ) : (
          <LiveTvChannelsPanel channels={filteredChannels} query={query} />
        )}
      </div>

      {/* Qatom Agentic Commerce & MCP Console */}
      <QatomGatewayPanel onNotify={onNotify} onRefreshState={onRefreshState} />

      {/* Polar.sh Verified Billing Gateway */}
      <PolarGatewayPanel onNotify={onNotify} onRefreshState={onRefreshState} />
    </div>
  );
};
