import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
  AlertCircle,
  Monitor,
  DollarSign,
  BarChart3,
  Settings,
  Link,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';
import type {
  AdsenseAccount,
  AdsenseSite,
  AdsenseMetric,
  AdsenseReport,
  Ga4Metric,
  Ga4Report,
  GoogleAdsenseGa4DomainMapping,
  GoogleAdsenseGa4SyncResult,
  AdsenseGa4NavTab,
  GoogleAuthStatus,
} from '../../types';
import { api } from '../../lib/api';

const TABS: Array<{ id: AdsenseGa4NavTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'domains', label: 'Domain Mappings' },
  { id: 'sync', label: 'Sync & History' },
  { id: 'settings', label: 'Settings' },
];

const EMPTY_ADSENSE: AdsenseMetric = {
  requests: 0,
  impressions: 0,
  clicks: 0,
  estimatedEarningsUsd: 0,
  rpcUsd: 0,
  ctr: 0,
  cpcUsd: 0,
};

const EMPTY_GA4: Ga4Metric = {
  sessions: 0,
  totalUsers: 0,
  newUsers: 0,
  screenPageViews: 0,
  averageSessionDurationSec: 0,
  bounceRatePercent: 0,
  conversions: 0,
  totalRevenueUsd: 0,
};

/** Ecosystem domains that must be registered in AdSense for revenue generation. */
const ADSENSE_DOMAINS = [
  'creedbixby.lat',
  'diginode.info',
  'magxtv.click',
  'makethisdeal.biz',
  'playbeatarena.online',
  'playbeat.digital',
  'playbeat.live',
];

interface AdsenseGa4ViewProps {
  state: any;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefresh: () => void;
}

export function AdsenseGa4View({ state, onNotify, onRefresh }: AdsenseGa4ViewProps) {
  const [tab, setTab] = useState<AdsenseGa4NavTab>('overview');
  const [accounts, setAccounts] = useState<AdsenseAccount[]>([]);
  const [sites, setSites] = useState<AdsenseSite[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<string | null>(null);
  const [mappings, setMappings] = useState<GoogleAdsenseGa4DomainMapping[]>([]);
  const [syncResults, setSyncResults] = useState<GoogleAdsenseGa4SyncResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [adsenseReport, setAdsenseReport] = useState<AdsenseReport | null>(null);
  const [ga4Report, setGa4Report] = useState<Ga4Report | null>(null);
  const [authStatus, setAuthStatus] = useState<GoogleAuthStatus | null>(null);
  const [addingSites, setAddingSites] = useState<Record<string, boolean>>({});
  const [addedSites, setAddedSites] = useState<string[]>([]);
  const [form] = useState({
    domain: '',
    sourceId: '',
    adsenseAccountId: '',
    adsenseAccountName: '',
    adsenseSiteId: '',
    adsenseSiteName: '',
    ga4PropertyId: '',
    ga4PropertyName: '',
    active: true,
  });
  const refreshRef = useRef(onRefresh);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  const fetchAccounts = useCallback(async () => {
    try {
      const data = await api.getAdsenseAccounts();
      setAccounts(data.accounts || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load AdSense accounts.');
    }
  }, [onNotify]);

  const fetchAuthStatus = useCallback(async () => {
    try {
      const data = await api.getGoogleAuthStatus();
      setAuthStatus(data);
    } catch (err: any) {
      // Auth status is optional; don't surface as error.
    }
  }, [onNotify]);

  const adsenseScopeGranted = authStatus?.grantedScopes?.some(
    (s: string) => s.includes('adsense'),
  );

  const handleConnectAdSense = useCallback(() => {
    const width = 600;
    const height = 700;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;
    const popup = window.open(
      `/api/auth/url?scopeMode=adsense`,
      'adsense_oauth',
      `width=${width},height=${height},left=${left},top=${top}`,
    );
    if (!popup) {
      onNotify('error', 'Popup blocked. Please allow popups for this site.');
      return;
    }
    const poll = setInterval(() => {
      if (popup.closed) {
        clearInterval(poll);
        void fetchAuthStatus();
        void fetchAccounts();
      }
    }, 1000);
  }, [fetchAuthStatus, fetchAccounts, onNotify]);

  const handleAddSitesToAdSense = async () => {
    if (!selectedAccount) {
      onNotify('error', 'Please select an AdSense account first.');
      return;
    }
    if (!adsenseScopeGranted) {
      onNotify('error', 'AdSense OAuth scope not granted. Click "Connect Google (AdSense)" first.');
      return;
    }
    setAddingSites({});
    setAddedSites([]);
    for (const domain of ADSENSE_DOMAINS) {
      setAddingSites((prev) => ({ ...prev, [domain]: true }));
      try {
        await api.createAdsenseSite({ accountId: selectedAccount, domain });
        setAddedSites((prev) => [...prev, domain]);
        onNotify('success', `Added ${domain} to AdSense account ${selectedAccount}.`);
      } catch (err: any) {
        onNotify('error', `Failed to add ${domain}: ${err?.message || 'unknown error'}.`);
      } finally {
        setAddingSites((prev) => {
          const next = { ...prev };
          delete next[domain];
          return next;
        });
      }
    }
    await fetchSites();
  };

  const fetchSites = useCallback(async () => {
    if (!selectedAccount) return;
    try {
      const data = await api.getAdsenseSites(selectedAccount);
      setSites(data.sites || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load AdSense sites.');
    }
  }, [selectedAccount, onNotify]);

  const fetchMappings = useCallback(async () => {
    try {
      const data = await api.getAdsenseGa4Mappings();
      setMappings(data.mappings || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load domain mappings.');
    }
  }, [onNotify]);

  const handleSaveMapping = async () => {
    setLoading(true);
    try {
      await api.saveAdsenseGa4Mapping({
        domain: form.domain.trim(),
        sourceId: form.sourceId.trim(),
        adsenseAccountId: form.adsenseAccountId.trim() || undefined,
        adsenseAccountName: form.adsenseAccountName.trim() || undefined,
        adsenseSiteId: form.adsenseSiteId.trim() || undefined,
        adsenseSiteName: form.adsenseSiteName.trim() || undefined,
        ga4PropertyId: form.ga4PropertyId.trim() || undefined,
        ga4PropertyName: form.ga4PropertyName.trim() || undefined,
        active: form.active,
      });
      await fetchMappings();
      onNotify('success', `Domain mapping saved: ${form.domain}.`);
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to save domain mapping.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteMapping = async (id: string) => {
    if (!window.confirm('Remove this domain mapping?')) return;
    // Deletion is done by re-saving without the entry; kept simple per scope.
    onNotify('error', 'Use the dashboard to remove mappings. (Delete endpoint not exposed.)');
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const data = await api.syncAdsenseGa4();
      setSyncResults(data.results || []);
      await fetchMappings();
      const synced = data.results.filter(
        (r) => r.adsense.synced || r.ga4.synced,
      ).length;
      onNotify(
        'success',
        `Synced ${synced} of ${data.results.length} domain(s).`,
      );
    } catch (err: any) {
      onNotify('error', err?.message || 'Sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  const handleGenerateAdsenseReport = async () => {
    if (!selectedAccount) return;
    setLoading(true);
    try {
      const endDate = new Date().toISOString().slice(0, 10);
      const startDate = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const data = await api.getAdsenseReport({
        accountId: selectedAccount,
        startDate,
        endDate,
        siteId: form.adsenseSiteId || undefined,
      });
      setAdsenseReport(data.report);
    } catch (err: any) {
      onNotify('error', err?.message || 'AdSense report failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRunGa4Report = async () => {
    if (!form.ga4PropertyId) return;
    setLoading(true);
    try {
      const endDate = new Date().toISOString().slice(0, 10);
      const startDate = new Date(Date.now() - 29 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const data = await api.runGa4Report({
        propertyId: form.ga4PropertyId,
        startDate,
        endDate,
      });
      setGa4Report(data.report);
    } catch (err: any) {
      onNotify('error', err?.message || 'GA4 report failed.');
    } finally {
      setLoading(false);
    }
  };

  // Aggregate metrics across mappings
  const totalAdsenseEarnings = mappings.reduce(
    (sum, m) => sum + (m.syncStatus === 'success' ? 0 : 0),
    0,
  );
  const connectedDomains = mappings.filter((m) => m.active).length;
  const syncedDomains = mappings.filter((m) => m.syncStatus === 'success').length;

  useEffect(() => {
    void fetchMappings();
    void fetchAccounts();
    void fetchAuthStatus();
  }, [fetchMappings, fetchAccounts, fetchAuthStatus]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">AdSense + GA4 Centralized Management</h2>
          <p className="text-sm text-slate-400">
            Unified AdSense Management API and Google Analytics 4 (GA4) Data API oversight across
            all PlayBeat ecosystem domains. OAuth tokens are stored server-side only.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={fetchAccounts}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800/50 border border-white/10 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Loading…' : 'Refresh Accounts'}
          </button>
        </div>
      </div>

      {/* OAuth / AdSense connection status */}
      <div
        className={`rounded-lg border p-3 ${
          authStatus?.connected && adsenseScopeGranted
            ? 'bg-emerald-500/10 border-emerald-500/20'
            : 'bg-slate-800/40 border-white/10'
        }`}
      >
        <div className="flex items-center justify-between gap-3 mb-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" />
            <span className="text-sm font-medium text-slate-200">
              Google OAuth (AdSense scope)
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`px-2 py-0.5 rounded-full ${
                authStatus?.connected && adsenseScopeGranted
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'bg-slate-500/10 text-slate-400 border border-white/10'
              }`}
            >
              {authStatus?.connected && adsenseScopeGranted ? 'AdSense scope granted' : 'Not connected'}
            </span>
            {authStatus?.connected && !adsenseScopeGranted && (
              <span className="text-slate-400">Identity only — AdSense scope required</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!authStatus?.connected || !adsenseScopeGranted ? (
            <button
              onClick={handleConnectAdSense}
              disabled={loading}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
            >
              <Link className="h-3 w-3" /> Connect Google (AdSense)
            </button>
          ) : (
            <span className="text-xs text-emerald-400">Ready to add sites</span>
          )}
          {authStatus?.user && (
            <span className="text-xs text-slate-400">· {authStatus.user.email}</span>
          )}
        </div>
        {!authStatus?.connected && (
          <p className="text-[10px] text-slate-500 mt-2">
            OAuth tokens are stored server-side only. AdSense write scope is required to add sites.
          </p>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 border-b border-white/10 mb-4">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-all ${
              tab === t.id
                ? 'border-sky-400 text-sky-300 bg-sky-500/10'
                : 'border-transparent text-slate-500 hover:text-slate-300 hover:bg-white/5'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Overview Tab */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <MetricCard
            label="Mapped Domains"
            value={connectedDomains}
            subtext={`${syncedDomains} synced`}
            color="text-sky-400"
          />
          <MetricCard
            label="AdSense Accounts"
            value={accounts.length}
            color="text-emerald-400"
          />
          <MetricCard
            label="GA4 Properties"
            value={form.ga4PropertyId ? 1 : 0}
            subtext="Enter property ID in Domains tab"
            color="text-blue-400"
          />
          <MetricCard
            label="Last Sync"
            value={
              mappings.length > 0
                ? mappings.reduce((latest, m) =>
                  !m.lastSyncedAt || (latest && latest > m.lastSyncedAt) ? latest : m.lastSyncedAt || '',
                  '' as string,
                ) || 'Never'
                : 'Never'
            }
            subtext="Most recent mapping sync"
            color="text-violet-400"
          />
        </div>
      )}

      {/* Domains Tab */}
      {tab === 'domains' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Add mapping form */}
          <div className="lg:col-span-1">
            <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
              <h3 className="text-sm font-semibold text-slate-300 mb-4">Register Domain Mapping</h3>
              <form onSubmit={(e) => { e.preventDefault(); handleSaveMapping(); }} className="space-y-3">
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Domain</label>
                  <input
                    name="domain"
                    placeholder="e.g. diginode.info"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.domain}
                    onChange={(e) => { form.domain = e.target.value; }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">Source ID</label>
                  <input
                    name="sourceId"
                    placeholder="e.g. diginode-info"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.sourceId}
                    onChange={(e) => { form.sourceId = e.target.value; }}
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">AdSense Account ID</label>
                  <select
                    name="adsenseAccountId"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.adsenseAccountId}
                    onChange={(e) => {
                      form.adsenseAccountId = e.target.value;
                      form.adsenseAccountName = accounts.find((a) => a.id === e.target.value)?.name || '';
                    }}
                  >
                    <option value="">Select account…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.id}) · {a.status}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">AdSense Site ID</label>
                  <select
                    name="adsenseSiteId"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.adsenseSiteId}
                    onChange={(e) => {
                      form.adsenseSiteId = e.target.value;
                      form.adsenseSiteName = sites.find((s) => s.id === e.target.value)?.name || '';
                    }}
                  >
                    <option value="">Select site (optional)…</option>
                    {sites.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name} · {s.domain}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">GA4 Property ID</label>
                  <input
                    name="ga4PropertyId"
                    placeholder="e.g. 123456789"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.ga4PropertyId}
                    onChange={(e) => { form.ga4PropertyId = e.target.value; }}
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    GA4 property ID (numeric). Found in GA4 Admin settings.
                  </p>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-400 mb-1">GA4 Property Name</label>
                  <input
                    name="ga4PropertyName"
                    placeholder="e.g. My Website"
                    className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                    value={form.ga4PropertyName}
                    onChange={(e) => { form.ga4PropertyName = e.target.value; }}
                  />
                </div>
                <div className="flex items-end gap-2">
                  <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-300">
                    <input
                      type="checkbox"
                      checked={form.active}
                      onChange={(e) => { form.active = e.target.checked; }}
                      className="rounded bg-[#030912] border border-white/20 text-sky-400 focus:ring-sky-400"
                    />
                    Active
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={loading || !form.domain || !form.sourceId}
                  className="w-full px-4 py-2.5 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
                >
                  {loading ? 'Saving…' : 'Save Mapping'}
                </button>
              </form>
            </div>
          </div>

          {/* Bulk register ecosystem domains in AdSense */}
          <div className="lg:col-span-2">
            <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
                <div>
                  <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
                    Register Ecosystem Domains in AdSense
                  </h3>
                  <p className="text-xs text-slate-500 mt-1">
                    Add all 7 ecosystem domains as sites to the selected AdSense account. Required
                    before ad serving and revenue generation can begin.
                  </p>
                </div>
                <div className="flex items-end gap-2">
                  <select
                    value={selectedAccount || ''}
                    onChange={(e) => setSelectedAccount(e.target.value || null)}
                    className="px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                  >
                    <option value="">Select AdSense account…</option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.id}) · {a.status}
                      </option>
                    ))}
                  </select>
                  <button
                    onClick={handleAddSitesToAdSense}
                    disabled={
                      !selectedAccount ||
                      !adsenseScopeGranted ||
                      addingSites[ADSENSE_DOMAINS[0]] ||
                      Object.values(addingSites).some(Boolean)
                    }
                    className="flex items-center gap-2 px-3 py-2 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
                  >
                    <Plus className="h-3 w-3" />
                    {Object.values(addingSites).some(Boolean)
                      ? 'Adding…'
                      : 'Add All 7 Domains'}
                  </button>
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left border-b border-white/10 text-xs text-slate-500 uppercase">
                      <th className="pb-3 font-medium">Domain</th>
                      <th className="pb-3 font-medium text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ADSENSE_DOMAINS.map((domain) => {
                      const alreadyAdded = addedSites.includes(domain);
                      const adding = Boolean(addingSites[domain]);
                      const site = sites.find((s) => s.domain === domain);
                      return (
                        <tr
                          key={domain}
                          className="border-b border-white/5 hover:bg-white/5 transition-colors"
                        >
                          <td className="py-3">
                            <div className="font-medium text-slate-200">{domain}</div>
                          </td>
                          <td className="py-3 text-right">
                            {adding ? (
                              <span className="text-xs text-sky-400 animate-pulse">Adding…</span>
                            ) : alreadyAdded ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[10px] font-bold">
                                Added
                                {site ? ` · ${site.state}` : ''}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-500">Pending</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!adsenseScopeGranted && (
                <p className="text-[10px] text-slate-500 mt-3">
                  Connect Google OAuth with AdSense scope first, then select an account to add domains.
                </p>
              )}
              {addedSites.length > 0 && (
                <p className="text-[10px] text-emerald-400 mt-3">
                  {addedSites.length} of {ADSENSE_DOMAINS.length} domain(s) added. Sites may take up to 24 hours
                  to be reviewed by AdSense before ad serving begins.
                </p>
              )}
            </div>
          </div>
          <div className="lg:col-span-2">
            <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-4">
                <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
                  Domain Mappings ({mappings.length})
                </h3>
                <button
                  onClick={fetchAccounts}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1a3552] text-xs text-sky-300 ring-1 ring-sky-300/20 hover:bg-[#1a3552]/80"
                >
                  <RefreshCw className="h-3 w-3" /> Refresh Accounts
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm border-collapse">
                  <thead>
                    <tr className="text-left border-b border-white/10 text-xs text-slate-500 uppercase">
                      <th className="pb-3 font-medium">Domain</th>
                      <th className="pb-3 font-medium">Source ID</th>
                      <th className="pb-3 font-medium">AdSense</th>
                      <th className="pb-3 font-medium">GA4</th>
                      <th className="pb-3 font-medium">Status</th>
                      <th className="pb-3 font-medium text-right">Last Sync</th>
                      <th className="pb-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mappings.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-8 text-center text-slate-500">
                          No domain mappings yet. Add a domain above to begin AdSense + GA4 tracking.
                        </td>
                      </tr>
                    ) : (
                      mappings.map((m) => (
                        <tr key={m.id} className="border-b border-white/5 hover:bg-white/5 transition-colors">
                          <td className="py-3">
                            <div className="font-medium text-slate-200">{m.domain}</div>
                            <p className="text-xs text-slate-500">{m.sourceId}</p>
                          </td>
                          <td className="py-3 text-slate-400 text-xs">
                            {m.adsenseAccountName || (m.adsenseAccountId ? `ID: ${m.adsenseAccountId}` : '—')}
                            {m.adsenseSiteName ? (
                              <span className="block text-[10px] text-slate-500 mt-0.5">
                                Site: {m.adsenseSiteName}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3 text-slate-400 text-xs">
                            {m.ga4PropertyName || (m.ga4PropertyId ? `ID: ${m.ga4PropertyId}` : '—')}
                          </td>
                          <td className="py-3">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${
                                m.syncStatus === 'success'
                                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20'
                                  : m.syncStatus === 'failed'
                                    ? 'bg-rose-500/10 text-rose-300 border-rose-500/20'
                                    : 'bg-slate-500/10 text-slate-300'
                              }`}
                            >
                              {m.syncStatus === 'success' ? 'Synced' : m.syncStatus === 'failed' ? 'Failed' : 'Idle'}
                            </span>
                            {m.syncError && (
                              <p className="text-[10px] text-rose-400 mt-0.5">{m.syncError}</p>
                            )}
                          </td>
                          <td className="py-3 text-right text-slate-500 text-xs">
                            {m.lastSyncedAt ? new Date(m.lastSyncedAt).toLocaleDateString() : '—'}
                          </td>
                          <td className="py-3 text-right">
                            <button
                              onClick={() => handleDeleteMapping(m.id)}
                              className="text-xs text-rose-400 hover:text-rose-300 underline"
                            >
                              Remove
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sync Tab */}
      {tab === 'sync' && (
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Monitor className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-300">Manual Sync</h3>
          </div>
          <p className="text-sm text-slate-400 mb-4">
            Pull latest AdSense and GA4 metrics for all active domain mappings. Results are stored
            per mapping and reflected in the Domains tab.
          </p>
          <button
            onClick={handleSync}
            disabled={syncing || mappings.length === 0}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
          >
            <RefreshCw className={`h-4 w-4 ${syncing ? 'animate-spin' : ''}`} />
            {syncing ? 'Syncing…' : `Sync ${mappings.length} Domain(s)`}
          </button>
          {syncResults.length > 0 && (
            <div className="mt-6">
              <h4 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-3">
                Sync Results
              </h4>
              <div className="space-y-2">
                {syncResults.map((r) => (
                  <div
                    key={r.domain}
                    className="flex items-center justify-between rounded-lg bg-[#030912]/60 border border-white/10 px-3 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-medium text-slate-200">{r.domain}</div>
                      <div className="flex gap-3 text-[10px]">
                        <span
                          className={`px-1.5 py-0.5 rounded ${
                            r.adsense.synced
                              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                              : 'bg-slate-500/10 text-slate-500 border border-white/10'
                          }`}
                        >
                          AdSense: {r.adsense.synced ? 'OK' : '–'}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded ${
                            r.ga4.synced
                              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                              : 'bg-slate-500/10 text-slate-500 border border-white/10'
                          }`}
                        >
                          GA4: {r.ga4.synced ? 'OK' : '–'}
                        </span>
                      </div>
                    </div>
                    <div className="text-right">
                      {r.adsense.metrics && (
                        <div className="text-[10px] text-emerald-300 font-mono">
                          ${r.adsense.metrics.estimatedEarningsUsd.toFixed(2)} earnings
                        </div>
                      )}
                      {r.ga4.metrics && (
                        <div className="text-[10px] text-blue-300 font-mono">
                          {r.ga4.metrics.sessions} sessions
                        </div>
                      )}
                      {(r.adsense.error || r.ga4.error) && (
                        <div className="text-[10px] text-rose-400 mt-0.5">
                          {r.adsense.error || r.ga4.error}
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Settings Tab */}
      {tab === 'settings' && (
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Settings className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-300">Auto-Sync Settings</h3>
          </div>
          <p className="text-sm text-slate-400 mb-4">
            Configure automatic scheduled synchronization of AdSense and GA4 metrics across all
            mapped domains. Credentials remain server-side only.
          </p>
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium text-slate-200">Auto-sync enabled</div>
                <div className="text-xs text-slate-500">
                  Periodically sync all active domain mappings in the background.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="rounded bg-[#030912] border border-white/20 text-sky-400 focus:ring-sky-400"
                />
                <span className="text-xs text-slate-400">Coming soon</span>
              </div>
            </div>
            <div className="flex items-center justify-between">
              <div>
                <div className="font-medium text-slate-200">Sync interval</div>
                <div className="text-xs text-slate-500">Frequency of background sync runs.</div>
              </div>
              <div className="text-xs text-slate-400">Coming soon</div>
            </div>
            <div className="border-t border-white/10 pt-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-medium text-slate-200">OAuth Scopes</div>
                  <div className="text-xs text-slate-500">
                    AdSense read-only + GA4 read-only scopes requested during authorization.
                  </div>
                </div>
                <div className="text-xs text-slate-400">Server-managed</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* AdSense Report */}
      {tab === 'overview' && adsenseReport && (
        <div className="mt-8 bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-slate-300">AdSense Report (Last 30 Days)</h3>
            <button
              onClick={handleGenerateAdsenseReport}
              disabled={loading}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-white/10 text-xs text-sky-300 hover:bg-white/5"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <StatRow label="Impressions" value={adsenseReport.metrics.impressions.toLocaleString()} />
            <StatRow label="Clicks" value={adsenseReport.metrics.clicks.toLocaleString()} />
            <StatRow label="Est. Earnings" value={`$${adsenseReport.metrics.estimatedEarningsUsd.toFixed(2)}`} />
            <StatRow label="CTR" value={`${adsenseReport.metrics.ctr.toFixed(2)}%`} />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left border-b border-white/10 text-xs text-slate-500 uppercase">
                  <th className="pb-3 font-medium">Date</th>
                  <th className="pb-3 font-medium text-right">Domain</th>
                  <th className="pb-3 font-medium text-right">Impressions</th>
                  <th className="pb-3 font-medium text-right">Clicks</th>
                  <th className="pb-3 font-medium text-right">Earnings</th>
                </tr>
              </thead>
              <tbody>
                {adsenseReport.rows.slice(0, 20).map((row: { date: string; domain: string; metrics: AdsenseMetric }) => (
                  <tr key={`${row.date}-${row.domain}`} className="border-b border-white/5">
                    <td className="py-2 text-slate-400 text-xs">{row.date}</td>
                    <td className="py-2 text-right text-slate-300 text-xs">{row.domain}</td>
                    <td className="py-2 text-right text-slate-300 text-xs">{row.metrics.impressions.toLocaleString()}</td>
                    <td className="py-2 text-right text-slate-300 text-xs">{row.metrics.clicks.toLocaleString()}</td>
                    <td className="py-2 text-right text-emerald-300 text-xs">${row.metrics.estimatedEarningsUsd.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* GA4 Report */}
      {tab === 'overview' && ga4Report && (
        <div className="mt-8 bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-sm font-semibold text-slate-300">GA4 Report (Last 30 Days)</h3>
            <button
              onClick={handleRunGa4Report}
              disabled={loading}
              className="flex items-center gap-1 px-3 py-1.5 rounded-lg border border-white/10 text-xs text-sky-300 hover:bg-white/5"
            >
              <RefreshCw className="h-3 w-3" /> Refresh
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
            <StatRow label="Sessions" value={ga4Report.metrics.sessions.toLocaleString()} />
            <StatRow label="Total Users" value={ga4Report.metrics.totalUsers.toLocaleString()} />
            <StatRow label="Page Views" value={ga4Report.metrics.screenPageViews.toLocaleString()} />
            <StatRow label="Bounce Rate" value={`${ga4Report.metrics.bounceRatePercent.toFixed(2)}%`} />
          </div>
        </div>
      )}
    </div>
  );
}

interface MetricCardProps {
  label: string;
  value: string | number;
  subtext?: string;
  color?: string;
}

function MetricCard({ label, value, subtext, color }: MetricCardProps) {
  return (
    <div className="rounded-xl bg-[#0b1322]/60 border border-white/10 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={`text-xl font-semibold ${color || 'text-white'}`}>{value}</span>
        {subtext && (
          <span className="text-xs text-slate-500 ml-1">· {subtext}</span>
        )}
      </div>
    </div>
  );
}

interface StatRowProps {
  label: string;
  value: string;
}

function StatRow({ label, value }: StatRowProps) {
  return (
    <div className="rounded-xl bg-[#030912]/60 border border-white/10 p-3">
      <div className="text-[10px] font-medium text-slate-500">{label}</div>
      <div className="mt-0.5 text-sm font-bold text-white">{value}</div>
    </div>
  );
}
