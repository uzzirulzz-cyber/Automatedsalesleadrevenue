import { RefreshCw } from 'lucide-react';

import { ADSENSE_DOMAINS, type useAdsenseGa4 } from './useAdsenseGa4';
export function AdsenseDomains({
  accounts,
  sites,
  properties,
  selectedAccount,
  setSelectedAccount,
  mappings,
  loading,
  addingSites,
  addedSites,
  form,
  setForm,
  fetchAccounts,
  adsenseScopeGranted,
  handleAddSitesToAdSense,
  handleSaveMapping,
  handleDeleteMapping,
}: ReturnType<typeof useAdsenseGa4>) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Add mapping form */}
      <div className="lg:col-span-1">
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <h3 className="text-sm font-semibold text-slate-300 mb-4">Register Domain Mapping</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveMapping();
            }}
            className="space-y-3"
          >
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Domain</label>
              <input
                name="domain"
                placeholder="e.g. diginode.info"
                className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                value={form.domain}
                onChange={(e) => {
                  setForm({ ...form, domain: e.target.value });
                }}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">Source ID</label>
              <input
                name="sourceId"
                placeholder="e.g. diginode-info"
                className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                value={form.sourceId}
                onChange={(e) => {
                  setForm({ ...form, sourceId: e.target.value });
                }}
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">AdSense Account ID</label>
              <select
                name="adsenseAccountId"
                className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                value={form.adsenseAccountId}
                onChange={(e) => {
                  setForm({
                    ...form,
                    adsenseAccountId: e.target.value,
                    adsenseAccountName: accounts.find((a) => a.id === e.target.value)?.name || '',
                    adsenseSiteId: '',
                    adsenseSiteName: '',
                  });
                  setSelectedAccount(e.target.value || null);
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
                  setForm({
                    ...form,
                    adsenseSiteId: e.target.value,
                    adsenseSiteName: sites.find((s) => s.id === e.target.value)?.name || '',
                  });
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
                list="known-ga4-properties"
                placeholder="e.g. 123456789"
                className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
                value={form.ga4PropertyId}
                onChange={(e) => {
                  setForm({ ...form, ga4PropertyId: e.target.value });
                }}
              />
              <datalist id="known-ga4-properties">
                {properties.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.displayName}
                  </option>
                ))}
              </datalist>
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
                onChange={(e) => {
                  setForm({ ...form, ga4PropertyName: e.target.value });
                }}
              />
            </div>
            <div className="flex items-end gap-2">
              <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={form.active}
                  onChange={(e) => {
                    setForm({ ...form, active: e.target.checked });
                  }}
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
                Verify Priority Domains in AdSense
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Check the six current PlayBeat domains in the selected publisher account. Add missing sites in
                Google AdSense; listing is not approval.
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
                <RefreshCw className="h-3 w-3" />
                {Object.values(addingSites).some(Boolean) ? 'Checking…' : 'Verify All Six'}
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
                    <tr key={domain} className="border-b border-white/5 hover:bg-white/5 transition-colors">
                      <td className="py-3">
                        <div className="font-medium text-slate-200">{domain}</div>
                      </td>
                      <td className="py-3 text-right">
                        {adding ? (
                          <span className="text-xs text-sky-400 animate-pulse">Checking…</span>
                        ) : alreadyAdded ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-500/10 text-slate-200 border border-slate-500/20 text-[10px] font-bold">
                            Listed
                            {site ? ` · ${site.state}` : ''}
                          </span>
                        ) : (
                          <span className="text-[10px] text-slate-500">Not listed / not checked</span>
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
              Connect Google with the read-only AdSense and GA4 scopes, then choose a publisher account.
            </p>
          )}
          {addedSites.length > 0 && (
            <p className="text-[10px] text-emerald-400 mt-3">
              {addedSites.length} of {ADSENSE_DOMAINS.length} priority domains listed. Only sites marked READY
              are eligible for ad serving.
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
                          {m.syncStatus === 'success'
                            ? 'Synced'
                            : m.syncStatus === 'failed'
                              ? 'Failed'
                              : 'Idle'}
                        </span>
                        {m.syncError && <p className="text-[10px] text-rose-400 mt-0.5">{m.syncError}</p>}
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
  );
}
