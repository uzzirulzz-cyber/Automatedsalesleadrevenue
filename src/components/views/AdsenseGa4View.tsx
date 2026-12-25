import { RefreshCw, Monitor, Settings, Link, ShieldCheck } from 'lucide-react';
import type { AdsenseMetric, AdsenseGa4NavTab } from '../../types';
import { useAdsenseGa4, type AdsenseGa4ViewProps } from './useAdsenseGa4';
import { AdsenseDomains } from './AdsenseDomains';

const TABS: Array<{ id: AdsenseGa4NavTab; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'domains', label: 'Domain Mappings' },
  { id: 'sync', label: 'Sync & History' },
  { id: 'settings', label: 'Settings' },
];

export function AdsenseGa4View(props: AdsenseGa4ViewProps) {
  const model = useAdsenseGa4(props);
  const {
    tab,
    setTab,
    accounts,
    properties,
    selectedAccount,
    setSelectedAccount,
    payments,
    paymentsError,
    fetchPayments,
    mappings,
    syncResults,
    loading,
    syncing,
    adsenseReport,
    ga4Report,
    authStatus,
    form,
    fetchAccounts,
    adsenseScopeGranted,
    ga4ScopeGranted,
    handleConnectAdSense,
    handleSync,
    handleGenerateAdsenseReport,
    handleRunGa4Report,
    connectedDomains,
    syncedDomains,
  } = model;
  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">AdSense + GA4 Centralized Management</h2>
          <p className="text-sm text-slate-400">
            Unified AdSense Management API and Google Analytics 4 (GA4) Data API oversight across all PlayBeat
            ecosystem domains. OAuth tokens are stored server-side only.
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
          authStatus?.connected && adsenseScopeGranted && ga4ScopeGranted
            ? 'bg-emerald-500/10 border-emerald-500/20'
            : 'bg-slate-800/40 border-white/10'
        }`}
      >
        <div className="flex items-center justify-between gap-3 mb-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4" />
            <span className="text-sm font-medium text-slate-200">Google OAuth (AdSense + GA4)</span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`px-2 py-0.5 rounded-full ${
                authStatus?.connected && adsenseScopeGranted && ga4ScopeGranted
                  ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                  : 'bg-slate-500/10 text-slate-400 border border-white/10'
              }`}
            >
              {authStatus?.connected && adsenseScopeGranted && ga4ScopeGranted
                ? 'AdSense and GA4 scopes granted'
                : 'Incomplete authorization'}
            </span>
            {authStatus?.connected && !adsenseScopeGranted && (
              <span className="text-slate-400">AdSense read-only grant required</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!authStatus?.connected || !adsenseScopeGranted || !ga4ScopeGranted ? (
            <button
              onClick={handleConnectAdSense}
              disabled={loading}
              className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
            >
              <Link className="h-3 w-3" /> Connect Google (AdSense + GA4)
            </button>
          ) : (
            <span className="text-xs text-emerald-400">Ready to verify sites and report</span>
          )}
          {authStatus?.user && <span className="text-xs text-slate-400">· {authStatus.user.email}</span>}
        </div>
        {!authStatus?.connected && (
          <p className="text-[10px] text-slate-500 mt-2">
            OAuth tokens stay server-side. AdSense and GA4 are requested read-only; manage sites in Google
            AdSense.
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
          <MetricCard label="AdSense Accounts" value={accounts.length} color="text-emerald-400" />
          <MetricCard
            label="GA4 Properties"
            value={properties.length}
            subtext="Accessible properties; map a hostname in Domains"
            color="text-blue-400"
          />
          <MetricCard
            label="Last Sync"
            value={
              mappings.length > 0
                ? mappings.reduce(
                    (latest, m) =>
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

      {tab === 'overview' && (
        <section className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div>
              <h3 className="font-semibold text-slate-200">Publisher payments (account level)</h3>
              <p className="text-xs text-slate-400">
                Google-reported unpaid earnings and credited payments. Never allocated to websites or added to
                CRM sales cash.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <select
                aria-label="Publisher payment account"
                value={selectedAccount || ''}
                onChange={(e) => setSelectedAccount(e.target.value || null)}
                className="rounded-lg bg-[#030912] border border-white/10 text-sm p-2"
              >
                <option value="">Choose publisher…</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} ({account.id})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={fetchPayments}
                disabled={!selectedAccount}
                className="rounded-lg border border-white/10 px-3 py-2 text-xs disabled:opacity-50"
              >
                Refresh payments
              </button>
            </div>
          </div>
          {!selectedAccount ? (
            <p className="text-xs text-slate-400">Choose a publisher to see its payment records.</p>
          ) : paymentsError ? (
            <p className="text-xs text-amber-300">Unavailable: {paymentsError}</p>
          ) : payments === null ? (
            <p className="text-xs text-slate-400">Loading publisher payments…</p>
          ) : payments.length === 0 ? (
            <p className="text-xs text-slate-400">Google returned no AdSense payment records.</p>
          ) : (
            <div className="space-y-1">
              {payments.map((payment) => (
                <div
                  key={payment.id}
                  className="flex items-center justify-between rounded-lg border border-white/10 p-2 text-sm"
                >
                  <span>
                    {payment.status === 'unpaid'
                      ? 'Unpaid current earnings'
                      : `Credited ${payment.date} (billing timezone)`}
                  </span>
                  <strong>{payment.amountFormatted}</strong>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {tab === 'domains' && <AdsenseDomains {...model} />}
      {/* Sync Tab */}
      {tab === 'sync' && (
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Monitor className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-300">Manual Sync</h3>
          </div>
          <p className="text-sm text-slate-400 mb-4">
            Pull 30 completed days of AdSense estimates and GA4 traffic for active mapped hostnames. Results
            persist across refreshes; they are not settled CRM sales.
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
                    className="rounded-lg bg-[#030912]/60 border border-white/10 px-3 py-2.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="font-medium text-slate-200">{r.domain}</div>
                        <div className="text-[10px] text-slate-400">
                          {r.startDate && r.endDate
                            ? `${r.startDate} to ${r.endDate}`
                            : 'Date window unavailable'}
                          {r.checkedAt ? ` · checked ${new Date(r.checkedAt).toLocaleString()}` : ''}
                        </div>
                        <div className="flex gap-3 text-[10px]">
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              r.adsense.synced
                                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                                : 'bg-slate-500/10 text-slate-500 border border-white/10'
                            }`}
                          >
                            AdSense:{' '}
                            {r.adsense.synced ? 'Reported' : r.adsense.error ? 'Unavailable' : 'Not mapped'}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded ${
                              r.ga4.synced
                                ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                                : 'bg-slate-500/10 text-slate-500 border border-white/10'
                            }`}
                          >
                            GA4: {r.ga4.synced ? 'Reported' : r.ga4.error ? 'Unavailable' : 'Not mapped'}
                          </span>
                        </div>
                      </div>
                      <div className="text-right">
                        {r.adsense.metrics && (
                          <div className="text-[10px] text-emerald-300 font-mono">
                            ${r.adsense.metrics.estimatedEarningsUsd.toFixed(2)} estimated ads ·{' '}
                            {r.adsense.metrics.impressions.toLocaleString()} impressions
                          </div>
                        )}
                        {r.ga4.metrics && (
                          <div className="text-[10px] text-blue-300 font-mono">
                            {r.ga4.metrics.sessions.toLocaleString()} sessions ·{' '}
                            {r.ga4.metrics.screenPageViews.toLocaleString()} views
                          </div>
                        )}
                        {(r.adsense.error || r.ga4.error) && (
                          <div className="text-[10px] text-rose-400 mt-0.5">
                            {r.adsense.error || r.ga4.error}
                          </div>
                        )}
                      </div>
                    </div>
                    {((r.adsense.rows?.length || 0) > 0 || (r.ga4.rows?.length || 0) > 0) && (
                      <details className="mt-3 border-t border-white/10 pt-2">
                        <summary className="cursor-pointer text-sky-300">Daily provider records</summary>
                        <div className="mt-2 overflow-x-auto">
                          <table className="w-full text-left text-[11px]">
                            <thead>
                              <tr className="text-slate-400">
                                <th>Date / hostname</th>
                                <th>Source</th>
                                <th>Views</th>
                                <th>Impressions / sessions</th>
                                <th>Revenue (USD)</th>
                              </tr>
                            </thead>
                            <tbody>
                              {r.adsense.rows?.map((row, index) => (
                                <tr key={`ads-${row.date}-${row.domain}-${index}`}>
                                  <td>
                                    {row.date} · {row.domain}
                                  </td>
                                  <td>AdSense estimated</td>
                                  <td>{row.metrics.pageViews?.toLocaleString() ?? '—'}</td>
                                  <td>{row.metrics.impressions.toLocaleString()} impressions</td>
                                  <td>${row.metrics.estimatedEarningsUsd.toFixed(2)}</td>
                                </tr>
                              ))}
                              {r.ga4.rows?.map((row, index) => (
                                <tr key={`ga4-${row.date}-${row.domain}-${index}`}>
                                  <td>
                                    {row.date} · {row.domain}
                                  </td>
                                  <td>GA4 reported</td>
                                  <td>{row.metrics.screenPageViews.toLocaleString()}</td>
                                  <td>{row.metrics.sessions.toLocaleString()} sessions</td>
                                  <td>${row.metrics.totalRevenueUsd.toFixed(2)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          <p className="mt-2 text-slate-400">
                            GA4 revenue may include advertising; do not add it to AdSense estimates or settled
                            sales.
                          </p>
                        </div>
                      </details>
                    )}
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
            Configure automatic scheduled synchronization of AdSense and GA4 metrics across all mapped
            domains. Credentials remain server-side only.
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
                  disabled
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
            <StatRow
              label="Est. Earnings"
              value={`$${adsenseReport.metrics.estimatedEarningsUsd.toFixed(2)}`}
            />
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
                {adsenseReport.rows
                  .slice(0, 20)
                  .map((row: { date: string; domain: string; metrics: AdsenseMetric }) => (
                    <tr key={`${row.date}-${row.domain}`} className="border-b border-white/5">
                      <td className="py-2 text-slate-400 text-xs">{row.date}</td>
                      <td className="py-2 text-right text-slate-300 text-xs">{row.domain}</td>
                      <td className="py-2 text-right text-slate-300 text-xs">
                        {row.metrics.impressions.toLocaleString()}
                      </td>
                      <td className="py-2 text-right text-slate-300 text-xs">
                        {row.metrics.clicks.toLocaleString()}
                      </td>
                      <td className="py-2 text-right text-emerald-300 text-xs">
                        ${row.metrics.estimatedEarningsUsd.toFixed(2)}
                      </td>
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
        {subtext && <span className="text-xs text-slate-500 ml-1">· {subtext}</span>}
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
