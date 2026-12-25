import type {
  AiInsightReport,
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CrmDomainIntegration,
  CrmIntegrationEvent,
  CommunicationState,
  DomainEventType,
  DomainHealthSummary,
  EcosystemState,
  Lead,
  TradeAssetSymbol,
  AdsenseAccount,
  AdsenseSite,
  AdsenseReport,
  Ga4Property,
  Ga4Report,
  GoogleAdsenseGa4DomainMapping,
  GoogleAdsenseGa4SyncResult,
} from '../types';

import { request } from './http';
import { providerApi } from './providerApi';
import { flowApi } from './flowApi';
export type {
  FlowLeadCapturePayload,
  FlowLeadCaptureResult,
  FlowNetCollected,
  FlowDealDetail,
  FlowPaymentResult,
  FlowRefundPayload,
  FlowRefundResult,
  FlowAgentReport,
} from './flowApi';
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
    request<{
      state: EcosystemState;
      updatedCount: number;
      missingContactCount: number;
      unverifiedCount: number;
      message: string;
    }>('/api/leads/enrich-all', {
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

  ...providerApi,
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

  composeApprovedEmail: (payload: { to: string; subject: string; body: string; approved: true }) =>
    request<{ message: CommunicationMessage; conversation: CommunicationConversation; duplicate: boolean }>(
      '/api/communications/compose-email',
      { method: 'POST', body: JSON.stringify(payload) },
    ),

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

  ...flowApi,
};
