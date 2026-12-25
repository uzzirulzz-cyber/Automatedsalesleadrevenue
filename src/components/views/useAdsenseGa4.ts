import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AdsenseAccount,
  AdsensePayment,
  AdsenseSite,
  AdsenseReport,
  EcosystemState,
  Ga4Report,
  Ga4Property,
  GoogleAdsenseGa4DomainMapping,
  GoogleAdsenseGa4SyncResult,
  AdsenseGa4NavTab,
  GoogleAuthStatus,
} from '../../types';
import { api } from '../../lib/api';

/** Ecosystem domains that must be registered in AdSense for revenue generation. */
export const ADSENSE_DOMAINS = [
  'playbeat.digital',
  'playbeat.live',
  'playbeatarena.asia',
  'playbeatdigital.world',
  'playbeattv.buzz',
  'magxtv.click',
];

export interface AdsenseGa4ViewProps {
  /** Ecosystem state passed by the shell; unused by this view (kept for future wiring). */
  _state: EcosystemState | null;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefresh: () => void;
}

export function useAdsenseGa4({ onNotify, onRefresh }: AdsenseGa4ViewProps) {
  const [tab, setTab] = useState<AdsenseGa4NavTab>('overview');
  const [accounts, setAccounts] = useState<AdsenseAccount[]>([]);
  const [sites, setSites] = useState<AdsenseSite[]>([]);
  const [properties, setProperties] = useState<Ga4Property[]>([]);
  const [selectedAccount, setSelectedAccount] = useState<string | null>(null);
  const [payments, setPayments] = useState<AdsensePayment[] | null>(null);
  const [paymentsError, setPaymentsError] = useState('');
  const [mappings, setMappings] = useState<GoogleAdsenseGa4DomainMapping[]>([]);
  const [syncResults, setSyncResults] = useState<GoogleAdsenseGa4SyncResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [adsenseReport, setAdsenseReport] = useState<AdsenseReport | null>(null);
  const [ga4Report, setGa4Report] = useState<Ga4Report | null>(null);
  const [authStatus, setAuthStatus] = useState<GoogleAuthStatus | null>(null);
  const [addingSites, setAddingSites] = useState<Record<string, boolean>>({});
  const [addedSites, setAddedSites] = useState<string[]>([]);
  const [form, setForm] = useState({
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
    } catch (_err: any) {
      // Auth status is optional; don't surface as error.
    }
  }, []);

  const adsenseScopeGranted = authStatus?.grantedScopes?.some((s: string) => s.includes('adsense'));
  const ga4ScopeGranted = authStatus?.grantedScopes?.some((s: string) => s.includes('analytics.readonly'));

  const fetchProperties = useCallback(async () => {
    try {
      const data = await api.getGa4Properties();
      setProperties(data.properties || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to list GA4 properties.');
    }
  }, [onNotify]);

  const handleConnectAdSense = useCallback(async () => {
    const width = 600;
    const height = 700;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;
    const popup = window.open(
      'about:blank',
      'adsense_oauth',
      `width=${width},height=${height},left=${left},top=${top}`,
    );
    if (!popup) {
      onNotify('error', 'Popup blocked. Please allow popups for this site.');
      return;
    }
    try {
      const response = await fetch('/api/auth/url?scopeMode=adsense', { credentials: 'same-origin' });
      const data = await response.json();
      if (!response.ok || !data.url) throw new Error(data.error || 'Unable to start Google OAuth.');
      const target = new URL(data.url);
      if (target.origin !== 'https://accounts.google.com')
        throw new Error('Unexpected Google OAuth destination.');
      popup.location.href = target.href;
    } catch (err: any) {
      popup.close();
      onNotify('error', err?.message || 'Unable to start Google OAuth.');
      return;
    }
    const poll = setInterval(() => {
      if (popup.closed) {
        clearInterval(poll);
        void fetchAuthStatus();
        void fetchAccounts();
        void fetchProperties();
      }
    }, 1000);
  }, [fetchAuthStatus, fetchAccounts, fetchProperties, onNotify]);

  const handleAddSitesToAdSense = async () => {
    if (!selectedAccount) {
      onNotify('error', 'Please select an AdSense account first.');
      return;
    }
    if (!adsenseScopeGranted) {
      onNotify('error', 'AdSense OAuth scope not granted. Click "Connect Google (AdSense)" first.');
      return;
    }
    setAddingSites(Object.fromEntries(ADSENSE_DOMAINS.map((domain) => [domain, true])));
    setAddedSites([]);
    try {
      const data = await api.getAdsenseSites(selectedAccount);
      const listed = data.sites || [];
      setSites(listed);
      const matched = ADSENSE_DOMAINS.filter((domain) => listed.some((site) => site.domain === domain));
      setAddedSites(matched);
      const missing = ADSENSE_DOMAINS.filter((domain) => !matched.includes(domain));
      if (missing.length) {
        onNotify(
          'error',
          `${matched.length} of ${ADSENSE_DOMAINS.length} listed. Add ${missing.join(', ')} in Google AdSense Sites.`,
        );
      } else {
        onNotify('success', 'All six priority domains are listed. Site approval is shown separately.');
      }
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to verify priority AdSense sites.');
    } finally {
      setAddingSites({});
    }
  };

  const fetchSites = useCallback(async () => {
    if (!selectedAccount) return;
    try {
      const data = await api.getAdsenseSites(selectedAccount);
      const listed = data.sites || [];
      setSites(listed);
      setAddedSites(ADSENSE_DOMAINS.filter((domain) => listed.some((site) => site.domain === domain)));
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load AdSense sites.');
    }
  }, [selectedAccount, onNotify]);

  const fetchPayments = useCallback(async () => {
    if (!selectedAccount) return;
    setPayments(null);
    setPaymentsError('');
    try {
      const data = await api.getAdsensePayments(selectedAccount);
      setPayments(data.payments);
    } catch (err: any) {
      setPaymentsError(err?.message || 'Publisher payment history unavailable.');
    }
  }, [selectedAccount]);

  const fetchMappings = useCallback(async () => {
    try {
      const data = await api.getAdsenseGa4Mappings();
      const loaded = data.mappings || [];
      setMappings(loaded);
      setSyncResults(loaded.flatMap((mapping) => (mapping.lastResult ? [mapping.lastResult] : [])));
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

  const handleDeleteMapping = async (_id: string) => {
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
      const synced = data.results.filter((r) => r.adsense.synced || r.ga4.synced).length;
      onNotify('success', `Synced ${synced} of ${data.results.length} domain(s).`);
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
        domain: form.domain.trim() || undefined,
      });
      setGa4Report(data.report);
    } catch (err: any) {
      onNotify('error', err?.message || 'GA4 report failed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setSites([]);
    setAddedSites([]);
    setPayments(null);
    setPaymentsError('');
    void fetchSites();
    void fetchPayments();
  }, [fetchSites, fetchPayments]);

  useEffect(() => {
    if (
      authStatus?.connected &&
      authStatus.grantedScopes?.some((scope) => scope.includes('analytics.readonly'))
    ) {
      void fetchProperties();
    }
  }, [authStatus, fetchProperties]);

  // Aggregate metrics across mappings
  const connectedDomains = mappings.filter((m) => m.active).length;
  const syncedDomains = mappings.filter((m) => m.syncStatus === 'success').length;

  useEffect(() => {
    void fetchMappings();
    void fetchAccounts();
    void fetchAuthStatus();
  }, [fetchMappings, fetchAccounts, fetchAuthStatus]);

  return {
    tab,
    setTab,
    accounts,
    sites,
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
    addingSites,
    addedSites,
    form,
    setForm,
    fetchAccounts,
    adsenseScopeGranted,
    ga4ScopeGranted,
    handleConnectAdSense,
    handleAddSitesToAdSense,
    handleSaveMapping,
    handleDeleteMapping,
    handleSync,
    handleGenerateAdsenseReport,
    handleRunGa4Report,
    connectedDomains,
    syncedDomains,
  };
}
