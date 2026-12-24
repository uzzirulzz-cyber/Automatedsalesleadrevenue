import type {
  AiInsightReport,
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CloudflareDnsRecord,
  CloudflareEcosystemData,
  CloudflareOverview,
  CloudflareR2Object,
  CloudflareZoneSummary,
  CrmDomainIntegration,
  CrmIntegrationEvent,
  CommunicationState,
  DomainEventType,
  DomainHealthSummary,
  EcosystemState,
  GcpOverview,
  GoogleAuthStatus,
  Lead,
  MetaCapiDispatchResult,
  MetaOverview,
  MetaWhatsAppSendResult,
  PolarOverview,
  PolarProduct,
  QatomOverview,
  StorefrontCatalogResponse,
  StorefrontOverview,
  TradeAssetSymbol,
  AdsenseAccount,
  AdsenseSite,
  AdsenseReport,
  Ga4Property,
  Ga4Report,
  GoogleAdsenseGa4DomainMapping,
  GoogleAdsenseGa4SyncResult,
} from '../types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...(options?.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const diagnostic = typeof data?.error === 'object' && data.error ? data.error : null;
    const code = diagnostic?.code
      ? ` (Meta ${diagnostic.code}${diagnostic.subcode ? `/${diagnostic.subcode}` : ''})`
      : '';
    const error = new Error(
      (typeof data?.error === 'string' ? data.error : diagnostic?.message)
        ? `${typeof data?.error === 'string' ? data.error : diagnostic.message}${code}`
        : `Request failed (${res.status})`,
    );
    Object.assign(error, { data });
    throw error;
  }
  return data as T;
}

export const api = {
  getHealth: () => request<{ ok: boolean; timestamp: string; dbReady: boolean }>('/api/health'),
  getState: () => request<EcosystemState>('/api/state'),
  getLiveMarkets: () => request<{ quotes: Record<TradeAssetSymbol, number>; source: string }>('/api/markets'),

  walletTransaction: (payload: {
    kind: 'deposit' | 'withdraw' | 'transfer';
    amount: number;
    destination: string;
  }) =>
    request<EcosystemState>('/api/wallet/transaction', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  executeTrade: (payload: {
    side: 'buy' | 'sell';
    symbol: TradeAssetSymbol;
    quantity: number;
    unitPrice: number;
  }) =>
    request<EcosystemState>('/api/trade', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  discoverLeads: (payload: { region: string; industry: string; maxResults: number; requireEmail: boolean; requireWhatsApp: boolean }) =>
    request<{ state: EcosystemState; added: number; skipped: number; discovered: number }>('/api/leads/discover', {
      method: 'POST', body: JSON.stringify(payload),
    }),

  createLead: (payload: Partial<Lead>) =>
    request<{ state: EcosystemState; lead: Lead }>('/api/leads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateLead: (id: number, patch: Partial<Lead>) =>
    request<EcosystemState>(`/api/leads/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteLead: (id: number) =>
    request<EcosystemState>(`/api/leads/${id}`, {
      method: 'DELETE',
    }),

  enrichAllLeads: () =>
    request<{ state: EcosystemState; updatedCount: number }>('/api/leads/enrich-all', {
      method: 'POST',
    }),

  createCampaign: (payload: {
    name: string;
    industry: string;
    region: string;
    channel?: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
  }) =>
    request<EcosystemState>('/api/campaigns', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleCampaign: (id: number) =>
    request<EcosystemState>(`/api/campaigns/${id}/toggle`, {
      method: 'POST',
    }),

  sendWhatsApp: (chatId: number, text: string) =>
    request<EcosystemState>('/api/whatsapp/send', {
      method: 'POST',
      body: JSON.stringify({ chatId, text }),
    }),

  setActiveChat: (chatId: number) =>
    request<EcosystemState>('/api/whatsapp/active', {
      method: 'PATCH',
      body: JSON.stringify({ chatId }),
    }),

  pointsAction: (payload: {
    action: 'earn' | 'redeem' | 'convert';
    points?: number;
    reason?: string;
    rewardName?: string;
    creditWallet?: boolean;
  }) =>
    request<EcosystemState>('/api/points/action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  toggleAutomation: (key: string) =>
    request<EcosystemState>(`/api/automation/${key}/toggle`, {
      method: 'POST',
    }),

  markAllNotificationsRead: () =>
    request<EcosystemState>('/api/notifications/read-all', {
      method: 'POST',
    }),

  revokeSession: (id: string) =>
    request<EcosystemState>(`/api/security/sessions/${id}`, {
      method: 'DELETE',
    }),

  updateSettings: (patch: Partial<EcosystemState['settings']>) =>
    request<EcosystemState>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  resetDemo: () =>
    request<EcosystemState>('/api/reset', {
      method: 'POST',
    }),

  generateAiInsights: () =>
    request<{ report: AiInsightReport; state: EcosystemState }>('/api/ai/insights', {
      method: 'POST',
    }),

  scoreLeadWithAi: (id: number) =>
    request<{
      state: EcosystemState;
      rationale: string;
      nextAction: string;
      score: number;
    }>(`/api/ai/score-lead/${id}`, {
      method: 'POST',
    }),

  draftWhatsAppReply: (chatId: number) =>
    request<{ reply: string }>('/api/ai/draft-reply', {
      method: 'POST',
      body: JSON.stringify({ chatId }),
    }),

  // Google OAuth 2.0 & Google Cloud Platform
  getGoogleAuthStatus: () => request<GoogleAuthStatus>('/api/auth/status'),
  getGoogleAuthUrl: (scopeMode: 'identity' | 'gcp' = 'identity') =>
    request<{ url: string; redirectUri: string; scope: string }>(
      `/api/auth/url?scopeMode=${encodeURIComponent(scopeMode)}`,
    ),
  logoutGoogleAuth: () =>
    request<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),
  getGcpOverview: () => request<GcpOverview>('/api/gcp/overview'),

  // Cloudflare Zone, DNS, R2 & Ecosystem (CRM, WhatsApp, Wallets)
  getCloudflareOverview: (domain?: string) =>
    request<CloudflareOverview>(
      `/api/cloudflare/overview${domain ? `?domain=${encodeURIComponent(domain)}` : ''}`,
    ),

  getCloudflareEcosystem: () => request<CloudflareEcosystemData>('/api/cloudflare/ecosystem'),

  syncCloudflareEcosystem: () =>
    request<{ ecosystem: CloudflareEcosystemData; state: EcosystemState }>('/api/cloudflare/sync', {
      method: 'POST',
    }),

  ensureCloudflareZone: (domain: string) =>
    request<{ zone: CloudflareZoneSummary; overview: CloudflareOverview }>('/api/cloudflare/zone/ensure', {
      method: 'POST',
      body: JSON.stringify({ domain }),
    }),

  createCloudflareDns: (payload: {
    zoneId: string;
    type: string;
    name: string;
    content: string;
    proxied: boolean;
  }) =>
    request<{ record: CloudflareDnsRecord }>('/api/cloudflare/dns', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCloudflareDns: (zoneId: string, recordId: string) =>
    request<{ ok: boolean }>(`/api/cloudflare/dns/${zoneId}/${recordId}`, {
      method: 'DELETE',
    }),

  purgeCloudflareCache: (zoneId: string) =>
    request<{ ok: boolean }>('/api/cloudflare/cache/purge', {
      method: 'POST',
      body: JSON.stringify({ zoneId }),
    }),

  createR2Bucket: (name: string) =>
    request<{ ok: boolean }>('/api/cloudflare/r2/buckets', {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),

  listR2Objects: (bucket: string) =>
    request<{ bucket: string; objects: CloudflareR2Object[] }>(
      `/api/cloudflare/r2/objects?bucket=${encodeURIComponent(bucket)}`,
    ),

  snapshotToR2: (bucket: string) =>
    request<{ ok: boolean; key: string; bucket: string }>('/api/cloudflare/r2/snapshot', {
      method: 'POST',
      body: JSON.stringify({ bucket }),
    }),

  // Polar.sh Verified Billing Gateway
  getPolarOverview: () => request<PolarOverview>('/api/polar/overview'),

  createPolarProduct: (payload: {
    organizationId: string;
    name: string;
    description?: string;
    priceUsdCents: number;
    recurringInterval?: 'month' | 'year' | null;
  }) =>
    request<{ product: PolarProduct; overview: PolarOverview }>('/api/polar/products', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createPolarCheckout: (payload: { productId: string; customerEmail?: string }) =>
    request<{ id: string; url: string; status: string }>('/api/polar/checkout', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Verified Storefront Catalog (Cloudflare KV + GitHub storefulhistorylnew)
  getStorefrontOverview: () => request<StorefrontOverview>('/api/storefront/overview'),

  syncStorefrontCatalog: () => request<StorefrontOverview>('/api/storefront/sync', { method: 'POST' }),

  queryStorefrontCatalog: (params: {
    q?: string;
    category?: string;
    maxPriceUsd?: number;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.category && params.category !== 'all') qs.set('category', params.category);
    if (params.maxPriceUsd && params.maxPriceUsd > 0) qs.set('maxPriceUsd', String(params.maxPriceUsd));
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    return request<StorefrontCatalogResponse>(`/api/storefront/catalog?${qs.toString()}`);
  },

  // Qatom Agentic Commerce & MCP Integration
  getQatomOverview: () => request<QatomOverview>('/api/qatom/overview'),

  testQatomCatalogSearch: (payload: {
    query?: string;
    kind?: 'digital' | 'services' | 'livetv';
    limit?: number;
  }) =>
    request<{ result: any; summary: string }>('/api/qatom/catalog-search', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  submitQatomFeedback: (payload: { message: string; rating?: number }) =>
    request<{ result: any; summary: string }>('/api/qatom/feedback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Meta Business Portfolio, Conversions API & WhatsApp Cloud API
  getMetaOverview: () => request<MetaOverview>('/api/meta/overview'),

  syncMetaAssets: () =>
    request<{ overview: MetaOverview; state: EcosystemState }>('/api/meta/sync', {
      method: 'POST',
    }),

  sendMetaCapiEvent: (payload: {
    datasetId?: string;
    eventName: string;
    value?: number;
    currency?: string;
    email?: string;
    phone?: string;
    externalId?: string;
    eventSourceUrl?: string;
    actionSource?: string;
    testEventCode?: string;
  }) =>
    request<MetaCapiDispatchResult>('/api/meta/capi/event', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendMetaWhatsAppMessage: (payload: {
    phoneNumberId?: string;
    to: string;
    mode?: 'text' | 'template';
    body?: string;
    templateName?: string;
    languageCode?: string;
  }) =>
    request<MetaWhatsAppSendResult>('/api/meta/whatsapp/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Unified Communications
  getCommunicationProviders: () =>
    request<{ providers: CommunicationProvider[] }>('/api/communications/providers'),

  testCommunicationProvider: (id: string) =>
    request<{ provider: CommunicationProvider }>(
      `/api/communications/providers/${encodeURIComponent(id)}/test`,
      { method: 'POST' },
    ),

  getCommunicationConversations: () =>
    request<{ conversations: CommunicationConversation[] }>('/api/communications/conversations'),

  getCommunicationConversation: (conversationId: string) =>
    request<{ conversation: CommunicationConversation; messages: CommunicationMessage[] }>(
      `/api/communications/conversations/${encodeURIComponent(conversationId)}`,
    ),

  sendConversationMessage: (payload: {
    conversationId: string;
    channel: CommunicationChannel;
    providerId: string;
    to: string;
    from?: string;
    body: string;
  }) =>
    request<{ conversation: CommunicationConversation; message: CommunicationMessage }>(
      `/api/communications/conversations/${encodeURIComponent(payload.conversationId)}/messages`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),

  getCommunicationMessages: (params?: { channel?: CommunicationChannel; direction?: 'in' | 'out' }) => {
    const qs = new URLSearchParams();
    if (params?.channel) qs.set('channel', params.channel);
    if (params?.direction) qs.set('direction', params.direction);
    return request<{ messages: CommunicationMessage[] }>(
      `/api/communications/messages${qs.toString() ? `?${qs.toString()}` : ''}`,
    );
  },

  sendCommunicationMessage: (payload: {
    channel: CommunicationChannel;
    providerId: string;
    to: string;
    from?: string;
    subject?: string;
    body: string;
    leadId?: number;
    customerId?: string;
    idempotencyKey?: string;
  }) =>
    request<{ message: CommunicationMessage; state: CommunicationState }>('/api/communications/send', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getCommunicationHistory: (entityType: 'lead' | 'customer', entityId: number | string) =>
    request<CommunicationState>(
      `/api/communications/history/${encodeURIComponent(entityType)}/${encodeURIComponent(String(entityId))}`,
    ),

  // Multi-domain CRM integration registry & event ingestion
  getDomains: () => request<{ domains: CrmDomainIntegration[] }>('/api/domains'),
  getDomainHealth: () => request<{ domains: DomainHealthSummary[] }>('/api/domains/health'),
  createDomain: (payload: {
    source_id: string;
    name: string;
    business_identity?: string;
    active?: boolean;
    permitted_event_types?: DomainEventType[];
    secret?: string;
  }) =>
    request<{ domain: CrmDomainIntegration }>('/api/domains', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDomain: (id: string, patch: Partial<CrmDomainIntegration>) =>
    request<{ domain: CrmDomainIntegration }>(`/api/domains/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteDomain: (id: string) =>
    request<{ ok: boolean }>(`/api/domains/${id}`, {
      method: 'DELETE',
    }),
  getDomainEvents: (sourceId: string) =>
    request<{ events: CrmIntegrationEvent[] }>(`/api/domains/${encodeURIComponent(sourceId)}/events`),

  // Google AdSense + GA4
  getAdsenseAccounts: () => request<{ accounts: AdsenseAccount[] }>('/api/adsense/accounts'),

  getAdsenseSites: (accountId: string) =>
    request<{ sites: AdsenseSite[] }>(`/api/adsense/accounts/${encodeURIComponent(accountId)}/sites`),

  createAdsenseSite: (payload: { accountId: string; domain: string }) =>
    request<{ site: AdsenseSite }>(`/api/adsense/accounts/${encodeURIComponent(payload.accountId)}/sites`, {
      method: 'POST',
      body: JSON.stringify({ domain: payload.domain }),
    }),

  getAdsenseReport: (params: { accountId: string; startDate: string; endDate: string; siteId?: string }) => {
    const qs = new URLSearchParams();
    qs.set('startDate', params.startDate);
    qs.set('endDate', params.endDate);
    if (params.siteId) qs.set('siteId', params.siteId);
    return request<{ report: AdsenseReport }>(
      `/api/adsense/accounts/${encodeURIComponent(params.accountId)}/reports?${qs.toString()}`,
    );
  },

  getGa4Properties: () => request<{ properties: Ga4Property[] }>('/api/ga4/properties'),

  runGa4Report: (params: { propertyId: string; startDate: string; endDate: string }) =>
    request<{ report: Ga4Report }>(`/api/ga4/properties/${encodeURIComponent(params.propertyId)}/report`, {
      method: 'POST',
      body: JSON.stringify({ startDate: params.startDate, endDate: params.endDate }),
    }),

  getAdsenseGa4Mappings: () =>
    request<{ mappings: GoogleAdsenseGa4DomainMapping[] }>('/api/adsense-ga4/mappings'),

  saveAdsenseGa4Mapping: (payload: {
    domain: string;
    sourceId: string;
    adsenseAccountId?: string;
    adsenseAccountName?: string;
    adsenseSiteId?: string;
    adsenseSiteName?: string;
    ga4PropertyId?: string;
    ga4PropertyName?: string;
    active?: boolean;
  }) =>
    request<{ mapping: GoogleAdsenseGa4DomainMapping }>('/api/adsense-ga4/mappings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncAdsenseGa4: () =>
    request<{ results: GoogleAdsenseGa4SyncResult[] }>('/api/adsense-ga4/sync', {
      method: 'POST',
    }),
};
