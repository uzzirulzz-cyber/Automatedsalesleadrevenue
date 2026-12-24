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
  RepQueue,
  SalesRep,
  SalesFlowCollections,
  LeadScoreResult,
  ScoreSignal,
  FlowDeal,
  DealStage,
  FlowQuote,
  FlowPayment,
  FlowRefund,
  FlowPaymentStatus,
  QuoteLineItem,
  OutreachDraft,
  OutreachKind,
  FlowRevenueSummary,
  FlowAdConfig,
  AdsenseEarningSnapshot,
  AdSpendSnapshot,
  MetricOrigin,
  UtmParams,
  ConsentRecord,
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

  // ---------------------------------------------------------------------------
  // Sales flow — lead-to-revenue operator workflow (/api/flow/*)
  // ---------------------------------------------------------------------------

  getFlowQueue: (params?: { repId?: string; horizonDays?: number }) => {
    const qs = new URLSearchParams();
    if (params?.repId) qs.set('repId', params.repId);
    if (params?.horizonDays) qs.set('horizonDays', String(params.horizonDays));
    const query = qs.toString();
    return request<{ queue: RepQueue; reps: SalesRep[] }>(`/api/flow/queue${query ? `?${query}` : ''}`);
  },

  getFlowReps: () => request<{ reps: SalesRep[] }>('/api/flow/reps'),

  createFlowRep: (payload: {
    id?: string;
    name: string;
    email?: string;
    region?: string;
    active?: boolean;
    demo?: boolean;
  }) => request<{ rep: SalesRep }>('/api/flow/reps', { method: 'POST', body: JSON.stringify(payload) }),

  captureFlowLead: (payload: FlowLeadCapturePayload) =>
    request<FlowLeadCaptureResult>('/api/flow/leads/capture', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  importFlowLeads: (payload: {
    items: FlowLeadCapturePayload[];
    requireConsent?: boolean;
    source?: string;
    demo?: boolean;
  }) =>
    request<{
      created: number;
      duplicates: number;
      rejected: Array<{ index: number; error: string }>;
      leads: Lead[];
    }>('/api/flow/leads/import', { method: 'POST', body: JSON.stringify(payload) }),

  scoreFlowLead: (id: number, applyStage = true) =>
    request<LeadScoreResult>(`/api/flow/leads/${id}/score${applyStage ? '?applyStage=true' : ''}`, {
      method: 'POST',
    }),

  optOutFlowLead: (id: number, payload: { reason: string; actor?: string }) =>
    request<{ ok: boolean; leadId: number; optOut: boolean }>(`/api/flow/leads/${id}/opt-out`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFlowDeal: (id: number) => request<FlowDealDetail>(`/api/flow/deals/${id}`),

  assignFlowDeal: (id: number, repId: string, auto = false) =>
    request<{ deal: FlowDeal; mode: 'auto' | 'manual'; rep?: unknown; load?: unknown; reason?: string }>(
      `/api/flow/deals/${id}/assign`,
      {
        method: 'POST',
        body: JSON.stringify(auto ? { auto: true } : { repId }),
      },
    ),

  getFlowAssignmentRules: () =>
    request<{
      strategy: string;
      tieBreaker: string;
      repCap: number;
      eligibility: string[];
      loads: Array<{
        repId: string;
        name: string;
        active: boolean;
        openDeals: number;
        overdue: number;
        remainingCapacity: number;
      }>;
      unassigned: number;
      note: string;
    }>('/api/flow/assignment/rules'),

  setFlowDealNextAction: (id: number, payload: { text: string; dueAt?: string }) =>
    request<{ deal: FlowDeal }>(`/api/flow/deals/${id}/next-action`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  setFlowDealStage: (id: number, payload: { stage: DealStage; reason?: string; approvalRef?: string }) =>
    request<{ deal: FlowDeal }>(`/api/flow/deals/${id}/stage`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  patchFlowDealTerms: (
    id: number,
    payload: { pipelineValue?: number; currency?: string; approvalRef: string },
  ) =>
    request<{ deal: FlowDeal }>(`/api/flow/deals/${id}/terms`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createFlowQuote: (payload: {
    dealId: number;
    items: QuoteLineItem[];
    discountPct?: number;
    currency?: string;
    validUntil?: string;
    dueAt?: string;
  }) => request<{ quote: FlowQuote }>('/api/flow/quotes', { method: 'POST', body: JSON.stringify(payload) }),

  approveFlowQuote: (id: number, payload: { approvalRef: string; approvedBy?: string; note?: string }) =>
    request<{ quote: FlowQuote }>(`/api/flow/quotes/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  sendFlowQuote: (id: number) =>
    request<{ quote: FlowQuote }>(`/api/flow/quotes/${id}/send`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  reviseFlowQuote: (
    id: number,
    payload: { items?: QuoteLineItem[]; discountPct?: number; validUntil?: string; dueAt?: string },
  ) =>
    request<{ quote: FlowQuote }>(`/api/flow/quotes/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  expireFlowQuotes: () =>
    request<{ expired: string[] }>('/api/flow/quotes/expire-check', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getFlowDrafts: () => request<{ drafts: OutreachDraft[] }>('/api/flow/outreach/drafts'),

  createFlowDraft: (payload: {
    leadId: number;
    kind: OutreachKind;
    subject?: string;
    body?: string;
    channel?: string;
    actor?: string;
  }) =>
    request<{ draft: OutreachDraft; warning?: string }>('/api/flow/outreach/drafts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  approveFlowDraft: (id: number, approvalRef: string) =>
    request<{ draft: OutreachDraft }>(`/api/flow/outreach/drafts/${id}/approve`, {
      method: 'POST',
      body: JSON.stringify({ approvalRef }),
    }),

  rejectFlowDraft: (id: number) =>
    request<{ draft: OutreachDraft }>(`/api/flow/outreach/drafts/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  markFlowDraftSent: (id: number) =>
    request<{ draft: OutreachDraft; note: string }>(`/api/flow/outreach/drafts/${id}/mark-sent`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  createFlowCheckout: (payload: { quoteId: number; demo?: boolean }) =>
    request<{
      checkoutId: string;
      reference: string;
      amount: number;
      currency: string;
      status: 'created';
      live: false;
      note: string;
    }>('/api/flow/checkout', { method: 'POST', body: JSON.stringify(payload) }),

  recordFlowPayment: (payload: {
    dealId: number;
    quoteId?: number;
    amount: number;
    currency?: string;
    provider: 'demo' | 'manual' | 'polar' | 'tron';
    status?: FlowPaymentStatus;
    externalId?: string;
    idempotencyKey?: string;
    demo?: boolean;
    receivedAt?: string;
  }) => request<FlowPaymentResult>('/api/flow/payments', { method: 'POST', body: JSON.stringify(payload) }),

  refundFlowPayment: (paymentId: number, payload: FlowRefundPayload) =>
    request<FlowRefundResult>(`/api/flow/payments/${paymentId}/refund`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFlowRevenue: (params?: {
    from?: string;
    to?: string;
    source?: string;
    repId?: string;
    includeDemo?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.from) qs.set('from', params.from);
    if (params?.to) qs.set('to', params.to);
    if (params?.source) qs.set('source', params.source);
    if (params?.repId) qs.set('repId', params.repId);
    if (params?.includeDemo !== undefined) qs.set('includeDemo', String(params.includeDemo));
    const query = qs.toString();
    return request<FlowRevenueSummary>(`/api/flow/revenue${query ? `?${query}` : ''}`);
  },

  getFlowAdRevenue: () =>
    request<{
      config: FlowAdConfig;
      adsenseEarnings: AdsenseEarningSnapshot[];
      adSpend: AdSpendSnapshot[];
      note: string;
    }>('/api/flow/ad-revenue'),

  patchFlowAdConfig: (payload: {
    adsense?: {
      publisherId?: string;
      siteId?: string;
      earningsSource?: MetricOrigin;
      reportDelayDays?: number;
    };
    googleAds?: {
      customerId?: string;
      hasPaidCampaigns?: boolean;
      spendSource?: MetricOrigin;
      reportDelayDays?: number;
    };
    placement?: { publicPageAllowlist?: string[] };
  }) =>
    request<{ config: FlowAdConfig; adsDisabled: true; note: string }>('/api/flow/ad-revenue/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  recordFlowAdsenseEarning: (payload: {
    day: string;
    revenue: number;
    currency?: string;
    impressions?: number;
    clicks?: number;
    source?: string;
    demo?: boolean;
  }) =>
    request<{ snapshot: AdsenseEarningSnapshot; replaced: boolean }>('/api/flow/ad-revenue/adsense', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  recordFlowAdSpend: (payload: {
    day: string;
    spend: number;
    currency?: string;
    campaign?: string;
    source?: string;
    demo?: boolean;
  }) =>
    request<{ snapshot: AdSpendSnapshot; replaced: boolean }>('/api/flow/ad-revenue/spend', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getFlowAgentReport: (date?: string) =>
    request<FlowAgentReport>(`/api/flow/agent-report${date ? `?date=${encodeURIComponent(date)}` : ''}`),

  seedFlowDemo: (payload?: {
    reps?: number;
    leadsPerRep?: number;
    includePayment?: boolean;
    currency?: string;
  }) =>
    request<SalesFlowCollections & { note?: string; [key: string]: unknown }>('/api/flow/demo/seed', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
};

// -----------------------------------------------------------------------------
// Sales flow payload/result shapes (responses are defined by src/types/salesflow.ts)
// -----------------------------------------------------------------------------

export interface FlowLeadCapturePayload {
  name: string;
  company?: string;
  email?: string;
  phone?: string;
  country?: string;
  industry?: string;
  website?: string;
  notes?: string;
  source?: string;
  utm?: UtmParams;
  consent?: ConsentRecord;
  dealValue?: number;
  currency?: string;
  repId?: string;
  demo?: boolean;
  externalId?: string;
}

export interface FlowLeadCaptureResult {
  outcome: 'created' | 'duplicate';
  leadId: number;
  dealId: number;
  firstTouchPreserved: boolean;
  score: { total: number; tier: 'hot' | 'warm' | 'cold'; method: string };
  signals: ScoreSignal[];
  warnings: string[];
}

export interface FlowNetCollected {
  gross: number;
  refunded: number;
  net: number;
  currency: string;
}

export interface FlowDealDetail {
  deal: FlowDeal;
  lead?: Lead;
  quotes: FlowQuote[];
  payments: FlowPayment[];
  refunds: FlowRefund[];
  netCollected: FlowNetCollected;
  drafts: OutreachDraft[];
}

export interface FlowPaymentResult {
  outcome: 'recorded' | 'duplicate';
  counted: boolean;
  payment: FlowPayment;
  dealId: number;
  netCollected: FlowNetCollected;
  note?: string;
}

export interface FlowRefundPayload {
  paymentId: number;
  amount?: number;
  currency?: string;
  reason?: string;
  externalId?: string;
  idempotencyKey?: string;
}

export interface FlowRefundResult {
  outcome: 'recorded' | 'duplicate';
  counted: boolean;
  refund: FlowRefund;
  payment: FlowPayment;
  netCollected: FlowNetCollected;
}

export interface FlowAgentReport {
  status: 'ok' | 'unavailable' | string;
  markdown?: string;
  data?: unknown;
  reason?: string;
  fallback?: string;
}
