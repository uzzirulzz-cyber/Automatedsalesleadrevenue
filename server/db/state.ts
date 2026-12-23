// server/db/state.ts — ecosystem state validation, defaults, and parsing
// Extracted from server/db.ts (Phase 1: module separation)

import type {
  AssetSymbol,
  CommunicationProvider,
  CommunicationState,
  EcosystemState,
} from '../../src/types.ts';

export const INITIAL_MARKET_PRICES: Record<AssetSymbol, number> = {
  BTC: 0,
  ETH: 0,
  SOL: 0,
  XRP: 0,
  BNB: 0,
  USDT: 1.0,
};

export const DEFAULT_COMMUNICATION_PROVIDERS: CommunicationProvider[] = [
  {
    id: 'email-resend',
    name: 'Email (Resend)',
    channel: 'email',
    provider: 'Resend',
    status: 'awaiting_configuration',
    configured: false,
    authenticated: false,
    approved: false,
    operational: false,
    senderIdentity: 'business@playbeat.digital',
    webhookUrl: undefined,
    lastSuccessfulSync: undefined,
    lastError: undefined,
    lastErrorAt: undefined,
    requires: ['RESEND_API_KEY'],
  },
  {
    id: 'whatsapp-meta',
    name: 'WhatsApp (Meta Cloud API)',
    channel: 'whatsapp',
    provider: 'Meta WhatsApp Cloud API',
    status: 'awaiting_configuration',
    configured: false,
    authenticated: false,
    approved: false,
    operational: false,
    senderIdentity: undefined,
    webhookUrl: undefined,
    lastSuccessfulSync: undefined,
    lastError: undefined,
    lastErrorAt: undefined,
    requires: ['META_ACCESS_TOKEN'],
  },
  {
    id: 'sms-twilio',
    name: 'SMS (Twilio)',
    channel: 'sms',
    provider: 'Twilio',
    status: 'awaiting_configuration',
    configured: false,
    authenticated: false,
    approved: false,
    operational: false,
    senderIdentity: undefined,
    webhookUrl: undefined,
    lastSuccessfulSync: undefined,
    lastError: undefined,
    lastErrorAt: undefined,
    requires: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_MESSAGING_SERVICE_SID'],
  },
  {
    id: 'voice-twilio',
    name: 'Voice (Twilio)',
    channel: 'voice',
    provider: 'Twilio',
    status: 'awaiting_configuration',
    configured: false,
    authenticated: false,
    approved: false,
    operational: false,
    senderIdentity: undefined,
    webhookUrl: undefined,
    lastSuccessfulSync: undefined,
    lastError: undefined,
    lastErrorAt: undefined,
    requires: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_PHONE_NUMBER'],
  },
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isEcosystemState(value: unknown): value is EcosystemState {
  if (!isRecord(value) || !isRecord(value.wallet) || !isRecord(value.points)) return false;
  if (!isRecord(value.wallet.assets) || !isRecord(value.waCounters) || !isRecord(value.settings)) {
    return false;
  }
  if (!isRecord(value.revenueSeries)) return false;
  if (!isRecord(value.communications)) return false;
  if (
    !isRecord(value.communications) ||
    !Array.isArray(value.communications.providers) ||
    !Array.isArray(value.communications.conversations) ||
    !Array.isArray(value.communications.messages)
  ) {
    return false;
  }

  const arrays = [
    value.leads,
    value.txs,
    value.campaigns,
    value.chats,
    value.automationRules,
    value.audits,
    value.sessions,
    value.devices,
    value.notifications,
    value.points.ledger,
    value.revenueSeries.daily,
    value.revenueSeries.weekly,
    value.revenueSeries.monthly,
    value.communications.providers,
    value.communications.conversations,
    value.communications.messages,
  ];
  return (
    Number.isFinite(value.wallet.usd) &&
    Object.values(value.wallet.assets).every(
      (balance) => typeof balance === 'number' && Number.isFinite(balance),
    ) &&
    Number.isFinite(value.points.balance) &&
    Number.isFinite(value.points.pending) &&
    Number.isFinite(value.points.redeemed) &&
    arrays.every(Array.isArray) &&
    Number.isFinite(value.activeChat) &&
    isRecord(value.waCounters) &&
    Number.isFinite(value.waCounters.sent) &&
    Number.isFinite(value.waCounters.delivered) &&
    Number.isFinite(value.waCounters.replies)
  );
}

export function parseStoredState(raw: string, source: string): EcosystemState {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`${source} contains invalid JSON.`, { cause: error });
  }
  if (!isEcosystemState(parsed)) {
    throw new Error(`${source} does not match the workspace state structure.`);
  }
  return parsed;
}

export function createDefaultCommunicationState(): CommunicationState {
  return {
    providers: [...DEFAULT_COMMUNICATION_PROVIDERS],
    conversations: [],
    messages: [],
  };
}

export function createDefaultState(): EcosystemState {
  return {
    wallet: {
      usd: 0,
      assets: {
        BTC: 0,
        ETH: 0,
        USDT: 0,
        SOL: 0,
        XRP: 0,
        BNB: 0,
      },
    },
    points: {
      balance: 0,
      pending: 0,
      redeemed: 0,
      ledger: [],
    },
    leads: [],
    txs: [],
    campaigns: [],
    chats: [],
    activeChat: 0,
    waCounters: {
      sent: 0,
      delivered: 0,
      replies: 0,
    },
    automationRules: [
      {
        key: 'leadscore',
        name: 'AI Lead Scoring',
        description: 'Score CRM leads on demand using live Gemini intelligence.',
        trigger: 'On-Demand · LeadPulse21',
        enabled: false,
        runsToday: 0,
      },
      {
        key: 'whatsapp',
        name: 'WhatsApp Business Gateway',
        description: 'Routes verified WABA conversations synced from Cloudflare D1.',
        trigger: 'Webhook · Meta Cloud API',
        enabled: false,
        runsToday: 0,
      },
      {
        key: 'report',
        name: 'AI Executive Digest',
        description: 'Generate live financial & CRM analysis from verified workspace state.',
        trigger: 'On-Demand · Analytics',
        enabled: false,
        runsToday: 0,
      },
    ],
    audits: [],
    sessions: [],
    devices: [],
    notifications: [],
    communications: createDefaultCommunicationState(),
    settings: {
      organization: 'PLAYBEAT DIGITAL (PRIVATE) LIMITED',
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
    revenueSeries: {
      daily: [],
      weekly: [],
      monthly: [],
    },
  };
}

export function appendAudit(
  state: EcosystemState,
  actor: string,
  action: string,
  severity: 'info' | 'warning' | 'critical' = 'info',
  ip = 'server',
) {
  state.audits.unshift({
    id: `AUD-${Date.now().toString().slice(-6)}`,
    time: new Date().toISOString().slice(0, 16).replace('T', ' '),
    actor,
    action,
    ip,
    severity,
  });
  state.audits = state.audits.slice(0, 60);
}
