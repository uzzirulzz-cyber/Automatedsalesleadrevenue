import type { AuditEntry, CloudflareEcosystemData, EcosystemState, Lead } from '../../src/types.ts';

/* ------------------------------------------------------------------ */
/* Fixtures                                                            */
/* ------------------------------------------------------------------ */

export function makeLead(id: number, source?: string): Lead {
  return {
    id,
    name: `Lead ${id}`,
    company: `Company ${id}`,
    email: `lead${id}@playbeat.digital`,
    phone: '+923001234567',
    country: 'PK',
    industry: 'Technology',
    stage: 'New',
    score: 50,
    dealValue: 1000,
    enriched: true,
    whatsappVerified: true,
    notes: '',
    followUp: '',
    createdAt: '2025-01-01T00:00:00Z',
    ...(source !== undefined ? { source } : {}),
  };
}

export function makeAudit(id: string): AuditEntry {
  return {
    id,
    time: '2025-01-01 10:00',
    actor: 'system',
    action: `action-${id}`,
    ip: '127.0.0.1',
    severity: 'info',
  };
}

export function makeBase(overrides: Partial<EcosystemState> = {}): EcosystemState {
  const base: EcosystemState = {
    wallet: {
      usd: 0,
      assets: { BTC: 1.5, ETH: 10, SOL: 50, XRP: 500, BNB: 20, USDT: 6 },
    },
    points: { balance: 10, pending: 2, redeemed: 1, ledger: [] },
    leads: [makeLead(100, 'Manual'), makeLead(101, 'Cloudflare D1 (playbeat-crm)')],
    txs: [
      {
        id: 'local-tx-1',
        type: 'deposit',
        amount: 5,
        asset: 'USDT',
        note: 'local only',
        status: 'completed',
        time: '2024-12-01 00:00',
      },
      {
        id: 'pay-1', // duplicates a CF payment id → dropped from the merge
        type: 'deposit',
        amount: 999,
        asset: 'USDT',
        note: 'stale duplicate',
        status: 'completed',
        time: '2024-12-01 00:00',
      },
    ],
    campaigns: [],
    chats: [],
    activeChat: 0,
    waCounters: { sent: 0, delivered: 0, replies: 0 },
    automationRules: [],
    audits: Array.from({ length: 65 }, (_, i) => makeAudit(`b-${i + 1}`)),
    sessions: [],
    devices: [],
    notifications: [],
    settings: {
      organization: 'PlayBeat Digital',
      domain: 'playbeat.digital',
      plan: 'Enterprise Global',
      baseCurrency: 'USD',
      twoFactorRequired: true,
      amlAutoScreening: true,
      baseLeadCount: 42,
      baseVerifiedCount: 7,
      baseQualifiedCount: 3,
      baseActiveCampaigns: 4,
      baseRevenue30d: 999,
    },
    revenueSeries: { daily: [], weekly: [], monthly: [] },
    communications: { providers: [], conversations: [], messages: [] },
  };
  return { ...base, ...overrides };
}

export function makeEco(overrides: Partial<CloudflareEcosystemData> = {}): CloudflareEcosystemData {
  const eco: CloudflareEcosystemData = {
    configured: true,
    verifiedAt: '2025-01-02T03:04:05.000Z',
    zones: [
      {
        id: 'zone-1',
        name: 'paused.example',
        status: 'active',
        nameServers: [],
        planName: 'Free',
        paused: true,
      },
      {
        id: 'zone-2',
        name: 'live.example',
        status: 'active',
        nameServers: [],
        planName: 'Pro',
        paused: false,
      },
      {
        id: 'zone-3',
        name: 'pending.example',
        status: 'pending',
        nameServers: [],
        planName: 'Free',
        paused: false,
      },
    ],
    d1Databases: [
      { uuid: 'd1-uuid-1', name: 'playbeat-crm', fileSize: 250_000, createdAt: '2024-01-01T00:00:00Z' },
    ],
    workers: Array.from({ length: 7 }, (_, i) => ({ id: `worker-${i + 1}`, routesCount: i + 1 })),
    crm: {
      leads: [makeLead(1, 'Cloudflare D1 (playbeat-crm)'), makeLead(2, 'Cloudflare D1 (playbeat-crm)')],
      quotes: [],
      outreach: [
        {
          id: 'o1',
          leadId: '1',
          kind: 'email',
          channel: 'email',
          subject: 'hi',
          status: 'sent',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o2',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'sent',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o3',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'failed',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'o4',
          leadId: '2',
          kind: 'whatsapp',
          channel: 'whatsapp',
          subject: 'hi',
          status: 'delivered',
          createdAt: '2025-01-01T00:00:00Z',
          sentAt: null,
          source: 'Cloudflare D1 (playbeat-crm)',
        },
      ],
      skippedProbeLeadsCount: 0,
    },
    whatsapp: {
      configured: true,
      wabaId: 'waba',
      waPhoneNumberId: 'phone',
      datasetId: 'ds',
      metaAppConnected: true,
      metaAppEmail: 'ops@playbeat.digital',
      metaDatasetId: 'meta-ds',
      d1ConversationsCount: 12,
      d1MessagesCount: 40,
      d1PhoneNumbersCount: 1,
      d1IntegrationsCount: 1,
      recentMetaLogs: [],
      source: 'Cloudflare D1 (playbeat-crm) + KV (playbeat-digital-kv)',
    },
    wallets: {
      rails: [],
      payments: [
        {
          id: 'pay-1',
          quoteId: 'q1',
          reference: 'REF-1',
          txid: 'tx1',
          network: 'TRON',
          amountExpected: 100.5,
          amountOnchain: 100.5,
          status: 'confirmed',
          detail: 'TRC20 settled',
          createdAt: '2025-01-02T03:04:56Z',
          source: 'Cloudflare D1 (playbeat-crm)',
        },
        {
          id: 'pay-2',
          quoteId: 'q2',
          reference: 'REF-9',
          txid: 'tx2',
          network: 'TRON',
          amountExpected: 50,
          amountOnchain: 50,
          status: 'rejected',
          detail: '',
          createdAt: '2025-01-03T23:59:59Z',
          source: 'Cloudflare D1 (playbeat-crm)',
        },
      ],
      orders: [
        {
          orderId: 'order-1',
          customerEmail: 'buyer@example.com',
          customerMobile: '+92300',
          paymentRail: 'card',
          channel: 'storefront',
          totalUsd: 250,
          status: 'paid',
          createdAt: '2025-01-04T12:00:00Z',
          source: 'KV (playbeat-digital-kv)',
        },
        {
          orderId: 'order-2',
          customerEmail: 'buyer2@example.com',
          customerMobile: '+92300',
          paymentRail: 'bank',
          channel: 'storefront',
          totalUsd: 75,
          status: 'Pending',
          createdAt: '2025-01-05T01:02:03Z',
          source: 'KV (playbeat-digital-kv)',
        },
      ],
      verifiedUsdtBalance: 500,
      settledUsdOrders: 1250,
    },
    audits: Array.from({ length: 5 }, (_, i) => makeAudit(`cf-a${i + 1}`)),
  };
  return { ...eco, ...overrides };
}
