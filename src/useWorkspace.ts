import { useCallback, useEffect, useRef, useState } from 'react';
import { INITIAL_MARKETS } from './data/markets';
import { api } from './lib/api';
import type {
  AiInsightReport,
  CloudflareEcosystemData,
  EcosystemState,
  GoogleAuthStatus,
  Lead,
  MarketAsset,
  NavPage,
  TradeAssetSymbol,
} from './types';

interface ToastMessage {
  id: number;
  kind: 'success' | 'error';
  text: string;
}

/** Minimal valid EcosystemState used when backend initialization fails.
 *  Prevents the app from being stuck on the loading spinner when
 *  /api/state is unreachable. The user can use "Reset & Re-Sync"
 *  from Settings to reload live data from Cloudflare D1/KV. */
const EMPTY_STATE: EcosystemState = {
  wallet: { usd: 0, assets: { BTC: 0, ETH: 0, USDT: 0, SOL: 0, XRP: 0, BNB: 0 } },
  points: { balance: 0, pending: 0, redeemed: 0, ledger: [] },
  leads: [],
  txs: [],
  campaigns: [],
  chats: [],
  activeChat: 0,
  waCounters: { sent: 0, delivered: 0, replies: 0 },
  automationRules: [],
  audits: [],
  sessions: [],
  devices: [],
  notifications: [],
  settings: {
    organization: 'PLAYBEAT DIGITAL',
    domain: 'playbeat.digital',
    plan: 'Enterprise Global',
    baseCurrency: 'USD',
    twoFactorRequired: true,
    amlAutoScreening: true,
    baseLeadCount: 0,
    baseVerifiedCount: 0,
    baseQualifiedCount: 0,
    baseActiveCampaigns: 0,
    baseRevenue30d: 0,
  },
  revenueSeries: { daily: [], weekly: [], monthly: [] },
  communications: {
    providers: [],
    conversations: [],
    messages: [],
  },
};

export function useWorkspace() {
  const [state, setState] = useState<EcosystemState | null>(null);
  const [cfEcosystem, setCfEcosystem] = useState<CloudflareEcosystemData | null>(null);
  const [cfSyncing, setCfSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [systemOnline, setSystemOnline] = useState(true);
  const [activePage, setActivePage] = useState<NavPage>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [markets, setMarkets] = useState<Record<TradeAssetSymbol, MarketAsset>>(INITIAL_MARKETS);
  const [selectedSymbol, setSelectedSymbol] = useState<TradeAssetSymbol>('BTC');

  const [aiReport, setAiReport] = useState<AiInsightReport | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [scoringLeadId, setScoringLeadId] = useState<number | null>(null);
  const [googleAuth, setGoogleAuth] = useState<GoogleAuthStatus | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const popupRef = useRef<Window | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // Modal states
  const [tradeModal, setTradeModal] = useState<{ side: 'buy' | 'sell'; symbol: TradeAssetSymbol } | null>(
    null,
  );
  const [walletModal, setWalletModal] = useState<'deposit' | 'withdraw' | 'transfer' | null>(null);
  const [leadModal, setLeadModal] = useState<{ open: boolean; editing: Lead | null }>({
    open: false,
    editing: null,
  });
  const [campaignModalOpen, setCampaignModalOpen] = useState(false);
  const [convertModalOpen, setConvertModalOpen] = useState(false);
  const [ecosystemModalOpen, setEcosystemModalOpen] = useState(false);
  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);

  const notify = useCallback((kind: 'success' | 'error', text: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const applyLiveQuotes = useCallback((quotes: Record<TradeAssetSymbol, number> | undefined) => {
    if (!quotes) return;
    setMarkets((prev) => {
      const next = { ...prev };
      (Object.keys(next) as TradeAssetSymbol[]).forEach((sym) => {
        const livePrice = quotes[sym];
        if (!Number.isFinite(livePrice) || livePrice <= 0) return;
        const item = next[sym];
        const prevHist = item.history;
        const nextHist =
          prevHist.length > 0 && prevHist[prevHist.length - 1] === livePrice
            ? prevHist
            : [...prevHist.slice(-19), livePrice];
        const basePrice = nextHist[0] || livePrice;
        const pct = basePrice > 0 ? Number((((livePrice - basePrice) / basePrice) * 100).toFixed(2)) : 0;
        next[sym] = {
          ...item,
          price: livePrice,
          change24h: pct,
          high24h: item.high24h > 0 ? Math.max(item.high24h, livePrice) : livePrice,
          low24h: item.low24h > 0 ? Math.min(item.low24h, livePrice) : livePrice,
          history: nextHist,
        };
      });
      return next;
    });
  }, []);

  const refreshAllState = useCallback(async () => {
    const [data, auth, eco] = await Promise.all([
      api.getState(),
      api.getGoogleAuthStatus().catch(() => null),
      api.getCloudflareEcosystem().catch(() => null),
    ]);
    setState(data);
    if (auth) setGoogleAuth(auth);
    if (eco) setCfEcosystem(eco);
  }, []);

  const handleSyncCloudflare = useCallback(async () => {
    setCfSyncing(true);
    try {
      const res = await api.syncCloudflareEcosystem();
      setState(res.state);
      setCfEcosystem(res.ecosystem);
      notify(
        res.ecosystem.configured ? 'success' : 'error',
        res.ecosystem.configured
          ? `Synced ${res.ecosystem.crm.leads.length} leads, ${res.ecosystem.wallets.rails.length} wallet rails, and ${res.ecosystem.zones.length} zones from Cloudflare.`
          : 'Configure CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in Settings > Secrets to sync live Cloudflare D1 & KV.',
      );
    } catch (err: any) {
      notify('error', err?.message || 'Cloudflare sync failed.');
    } finally {
      setCfSyncing(false);
    }
  }, [notify]);

  // Load persisted backend state + Cloudflare D1/KV + Coinbase spot prices
  useEffect(() => {
    let mounted = true;
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    const initTimeout = new Promise<void>((_resolve, reject) => {
      initTimer = setTimeout(
        () => reject(new Error('Initialization timed out. Check your connection and secrets.')),
        20_000,
      );
    });
    (async () => {
      try {
        await Promise.race([
          (async () => {
            const [data, health, auth, eco, liveMarkets] = await Promise.all([
              api.getState(),
              api.getHealth(),
              api.getGoogleAuthStatus().catch(() => null),
              api.getCloudflareEcosystem().catch(() => null),
              api.getLiveMarkets().catch(() => null),
            ]);
            if (mounted) {
              setState(data);
              setSystemOnline(health.ok);
              if (auth) setGoogleAuth(auth);
              if (eco) setCfEcosystem(eco);
              if (liveMarkets?.quotes) applyLiveQuotes(liveMarkets.quotes);
            }
          })(),
          initTimeout,
        ]);
      } catch (err: any) {
        if (mounted) {
          setSystemOnline(false);
          notify('error', err?.message || 'Unable to connect to PlayBeat backend.');
          setLoading(false);
          // Set a valid default state so the app renders instead of being stuck
          // on the spinner when /api/state is unreachable.
          setState(EMPTY_STATE);
        }
      } finally {
        if (mounted) {
          clearTimeout(initTimer);
          setLoading(false);
        }
      }
    })();
    return () => {
      mounted = false;
      clearTimeout(initTimer);
    };
  }, [notify, applyLiveQuotes]);

  // Listen for OAuth popup same-origin completion
  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (popupRef.current && event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        popupRef.current = null;
        setAuthBusy(false);
        await refreshAllState();
        notify('success', 'Google OAuth identity verified and connected.');
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        popupRef.current = null;
        setAuthBusy(false);
        notify('error', event.data?.error || 'Google OAuth sign-in failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [notify, refreshAllState]);

  const handleConnectGoogle = async (scopeMode: 'identity' | 'gcp' = 'identity') => {
    setAuthBusy(true);
    try {
      const { url } = await api.getGoogleAuthUrl(scopeMode);
      const win = window.open(url, 'oauth_popup', 'width=600,height=700');
      if (!win) {
        setAuthBusy(false);
        notify('error', 'Popup was blocked by browser. Please allow popups for PlayBeat.');
        return;
      }
      popupRef.current = win;
      const poll = setInterval(() => {
        if (!popupRef.current || popupRef.current.closed) {
          clearInterval(poll);
          popupRef.current = null;
          setAuthBusy(false);
          void refreshAllState();
        }
      }, 600);
    } catch (err: any) {
      setAuthBusy(false);
      notify('error', err?.message || 'Unable to initiate Google OAuth.');
    }
  };

  const handleDisconnectGoogle = async () => {
    setAuthBusy(true);
    try {
      await api.logoutGoogleAuth();
      await refreshAllState();
      notify('success', 'Disconnected Google OAuth session.');
    } catch (err: any) {
      notify('error', err?.message || 'Unable to disconnect Google session.');
    } finally {
      setAuthBusy(false);
    }
  };

  // Poll verified Coinbase spot market feed (no Math.random simulation)
  useEffect(() => {
    const timer = setInterval(() => {
      void api
        .getLiveMarkets()
        .then((res) => {
          if (res?.quotes) applyLiveQuotes(res.quotes);
        })
        .catch(() => {});
    }, 30_000);
    return () => clearInterval(timer);
  }, [applyLiveQuotes]);

  return {
    state,
    setState,
    cfEcosystem,
    setCfEcosystem,
    cfSyncing,
    loading,
    systemOnline,
    activePage,
    setActivePage,
    mobileNavOpen,
    setMobileNavOpen,
    markets,
    selectedSymbol,
    setSelectedSymbol,
    aiReport,
    setAiReport,
    aiLoading,
    setAiLoading,
    scoringLeadId,
    setScoringLeadId,
    googleAuth,
    authBusy,
    toasts,
    setToasts,
    tradeModal,
    setTradeModal,
    walletModal,
    setWalletModal,
    leadModal,
    setLeadModal,
    campaignModalOpen,
    setCampaignModalOpen,
    convertModalOpen,
    setConvertModalOpen,
    ecosystemModalOpen,
    setEcosystemModalOpen,
    confirmState,
    setConfirmState,
    notify,
    refreshAllState,
    handleSyncCloudflare,
    handleConnectGoogle,
    handleDisconnectGoogle,
  };
}
