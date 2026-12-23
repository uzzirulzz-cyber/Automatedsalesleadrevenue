/// <reference path="./cloudflare-runtime.d.ts" />
import crypto from 'node:crypto';
import fs from 'fs';
import path from 'path';
import type {
  AssetSymbol,
  CommunicationProvider,
  CommunicationState,
  CrmDomainIntegration,
  CrmIntegrationEvent,
  CrmIntegrationFailure,
  DomainEventType,
  DomainHealthStatus,
  EcosystemState,
  Lead,
  LeadStage,
  TradeAssetSymbol,
} from '../src/types.ts';
import { isNeonConfigured, loadNeonState, saveNeonState } from './neon.ts';
import { isMongoConfigured, loadMongoState, saveMongoState } from './mongo.ts';

const DATA_DIR = process.env.PLAYBEAT_DATA_DIR
  ? path.resolve(process.env.PLAYBEAT_DATA_DIR)
  : process.env.VERCEL
    ? path.join('/tmp', 'playbeat-data')
    : path.resolve(process.cwd(), '.data');
const DB_FILE = path.join(DATA_DIR, 'playbeat-db.json');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEcosystemState(value: unknown): value is EcosystemState {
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

function parseStoredState(raw: string, source: string): EcosystemState {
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

export const INITIAL_MARKET_PRICES: Record<AssetSymbol, number> = {
  BTC: 0,
  ETH: 0,
  SOL: 0,
  XRP: 0,
  BNB: 0,
  USDT: 1.0,
};

const DEFAULT_COMMUNICATION_PROVIDERS: CommunicationProvider[] = [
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

function createDefaultCommunicationState(): CommunicationState {
  return {
    providers: [...DEFAULT_COMMUNICATION_PROVIDERS],
    conversations: [],
    messages: [],
  };
}

function createDefaultState(): EcosystemState {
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

function ensureDbDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

async function getWorkerDb(): Promise<D1DatabaseLike | null> {
  if (process.env.CLOUDFLARE_WORKER !== 'true') return null;
  const { env } = await import('cloudflare:workers');
  return env.DB;
}

export async function loadDb(): Promise<EcosystemState> {
  // MongoDB Atlas is the central source of truth.
  if (isMongoConfigured()) {
    const mongoState = await loadMongoState();
    if (mongoState) return mongoState;
    const initial = createDefaultState();
    await saveMongoState(initial);
    return initial;
  }

  // Neon Postgres is the central source of truth.
  if (isNeonConfigured()) {
    const neonState = await loadNeonState();
    if (neonState) return neonState;
    const initial = createDefaultState();
    await saveNeonState(initial);
    return initial;
  }

  const workerDb = await getWorkerDb();
  if (workerDb) {
    const row = await workerDb
      .prepare('SELECT state FROM ecosystem_state WHERE id = ?')
      .bind('workspace')
      .first<{ state: string }>();
    if (row?.state) {
      return parseStoredState(row.state, 'Cloudflare D1 workspace state');
    }
    const initial = createDefaultState();
    await saveDb(initial);
    return initial;
  }

  ensureDbDir();
  let raw: string;
  try {
    raw = fs.readFileSync(DB_FILE, 'utf8');
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') {
      const initial = createDefaultState();
      await saveDb(initial);
      return initial;
    }
    throw error;
  }
  return parseStoredState(raw, `Workspace state file ${DB_FILE}`);
}

export async function saveDb(state: EcosystemState): Promise<EcosystemState> {
  // MongoDB Atlas is the central source of truth.
  if (isMongoConfigured()) {
    await saveMongoState(state);
    return state;
  }

  // Neon Postgres is the central source of truth.
  if (isNeonConfigured()) {
    await saveNeonState(state);
    return state;
  }

  const workerDb = await getWorkerDb();
  if (workerDb) {
    await workerDb
      .prepare(
        `INSERT INTO ecosystem_state (id, state, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`,
      )
      .bind('workspace', JSON.stringify(state), new Date().toISOString())
      .run();
    return state;
  }

  ensureDbDir();
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DB_FILE);
  return state;
}

export async function resetDb(): Promise<EcosystemState> {
  const initial = createDefaultState();
  return saveDb(initial);
}

export function nowStamp(): string {
  return new Date().toISOString().slice(0, 16).replace('T', ' ');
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
    time: nowStamp(),
    actor,
    action,
    ip,
    severity,
  });
  state.audits = state.audits.slice(0, 60);
}

export async function mutateWalletTransaction(
  kind: 'deposit' | 'withdraw' | 'transfer',
  amount: number,
  destination: string,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  if (!Number.isFinite(amount) || amount <= 0) {
    return { state, error: 'Enter a valid positive USD amount.' };
  }
  if ((kind === 'withdraw' || kind === 'transfer') && amount > state.wallet.usd) {
    return { state, error: 'Insufficient available USD balance.' };
  }

  if (kind === 'deposit') {
    state.wallet.usd = Number((state.wallet.usd + amount).toFixed(2));
  } else {
    state.wallet.usd = Number((state.wallet.usd - amount).toFixed(2));
  }

  const txId = `TX-${Date.now().toString().slice(-6)}`;
  state.txs.unshift({
    id: txId,
    type: kind,
    amount: Number(amount.toFixed(2)),
    asset: 'USD',
    note: `${kind === 'deposit' ? 'via' : 'to'} ${destination}`,
    status: 'completed',
    time: nowStamp(),
  });

  appendAudit(state, 'PlayBeat Admin', `Wallet ${kind} #${txId}: $${amount.toFixed(2)} USD (${destination})`);
  return { state: await saveDb(state) };
}

export async function mutateTrade(
  side: 'buy' | 'sell',
  symbol: TradeAssetSymbol,
  quantity: number,
  unitPrice: number,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(unitPrice) || unitPrice <= 0) {
    return { state, error: 'Invalid trade quantity or market quote.' };
  }

  const totalUsd = Number((quantity * unitPrice).toFixed(2));
  const currentHolding = state.wallet.assets[symbol] || 0;

  if (side === 'buy') {
    if (totalUsd > state.wallet.usd) {
      return { state, error: `Insufficient USD balance. Need $${totalUsd.toLocaleString()} USD.` };
    }
    state.wallet.usd = Number((state.wallet.usd - totalUsd).toFixed(2));
    state.wallet.assets[symbol] = Number((currentHolding + quantity).toFixed(6));
  } else {
    if (quantity > currentHolding) {
      return { state, error: `Insufficient ${symbol} holdings.` };
    }
    state.wallet.assets[symbol] = Number((currentHolding - quantity).toFixed(6));
    state.wallet.usd = Number((state.wallet.usd + totalUsd).toFixed(2));
  }

  const txId = `TX-${Date.now().toString().slice(-6)}`;
  state.txs.unshift({
    id: txId,
    type: 'trade',
    amount: totalUsd,
    asset: 'USD',
    note: `${side.toUpperCase()} ${quantity.toFixed(4)} ${symbol} @ $${unitPrice.toFixed(2)}`,
    status: 'completed',
    time: nowStamp(),
  });

  appendAudit(
    state,
    'PlayBeat Admin',
    `Exchange order ${side.toUpperCase()} ${quantity.toFixed(4)} ${symbol} ($${totalUsd.toFixed(2)})`,
  );
  return { state: await saveDb(state) };
}

export async function mutateCreateLead(
  payload: Partial<Lead>,
): Promise<{ state: EcosystemState; lead: Lead }> {
  const state = await loadDb();
  const newLead: Lead = {
    id: Date.now(),
    ...(payload.externalId ? { externalId: String(payload.externalId) } : {}),
    name: String(payload.name || '').trim(),
    company: String(payload.company || '').trim(),
    email: String(payload.email || '').trim(),
    phone: String(payload.phone || '—').trim(),
    country: String(payload.country || 'Global').trim(),
    industry: String(payload.industry || 'Technology').trim(),
    stage: (payload.stage as LeadStage) || 'New',
    score: typeof payload.score === 'number' ? Math.max(0, Math.min(100, Math.round(payload.score))) : 0,
    dealValue: typeof payload.dealValue === 'number' ? Math.max(0, payload.dealValue) : 0,
    enriched: Boolean(payload.enriched),
    whatsappVerified: Boolean(payload.whatsappVerified),
    notes: String(payload.notes || '').trim(),
    followUp: String(payload.followUp || ''),
    createdAt: new Date().toISOString().slice(0, 10),
    ...(payload.website ? { website: String(payload.website) } : {}),
    ...(payload.source ? { source: String(payload.source) } : {}),
  };

  state.leads.unshift(newLead);
  appendAudit(state, 'PlayBeat Admin', `Lead created: ${newLead.name} (${newLead.company})`);
  return { state: await saveDb(state), lead: newLead };
}

export async function mutateUpdateLead(
  id: number,
  patch: Partial<Lead>,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  const idx = state.leads.findIndex((l) => l.id === id);
  if (idx === -1) return { state, error: 'Lead not found.' };

  state.leads[idx] = {
    ...state.leads[idx],
    ...patch,
    id,
  };
  appendAudit(state, 'PlayBeat Admin', `Lead updated: ${state.leads[idx].name} -> ${state.leads[idx].stage}`);
  return { state: await saveDb(state) };
}

export async function mutateDeleteLead(id: number): Promise<EcosystemState> {
  const state = await loadDb();
  const target = state.leads.find((l) => l.id === id);
  state.leads = state.leads.filter((l) => l.id !== id);
  if (target) {
    appendAudit(state, 'PlayBeat Admin', `Lead removed: ${target.name} (${target.company})`, 'warning');
  }
  return saveDb(state);
}

export async function mutateCreateCampaign(payload: {
  name: string;
  industry: string;
  region: string;
  channel?: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
}): Promise<EcosystemState> {
  const state = await loadDb();
  const newCampaign = {
    id: Date.now(),
    name: payload.name.trim(),
    industry: payload.industry,
    region: payload.region,
    channel: payload.channel || 'WhatsApp',
    status: 'Running' as const,
    leads: state.leads.length,
    sent: 0,
    replyRate: 0,
    roiPct: 0,
    createdAt: new Date().toISOString().slice(0, 10),
  };
  state.campaigns.unshift(newCampaign);
  appendAudit(state, 'PlayBeat Admin', `Campaign created: ${newCampaign.name} (${newCampaign.region})`);
  return saveDb(state);
}

export async function mutateToggleCampaign(id: number): Promise<EcosystemState> {
  const state = await loadDb();
  const c = state.campaigns.find((x) => x.id === id);
  if (c) {
    c.status = c.status === 'Running' ? 'Paused' : 'Running';
    appendAudit(state, 'PlayBeat Admin', `Campaign ${c.status.toLowerCase()}: ${c.name}`);
  }
  return saveDb(state);
}

export async function mutateWhatsAppMessage(
  chatId: number,
  text: string,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  const chat = state.chats.find((c) => c.id === chatId);
  if (!chat) return { state, error: 'No verified WhatsApp conversation selected.' };

  const clean = text.trim();
  if (!clean) return { state, error: 'Message cannot be empty.' };

  const time = new Date().toTimeString().slice(0, 5);
  chat.msgs.push({
    id: `m-${Date.now()}`,
    direction: 'out',
    text: clean,
    time,
    status: 'delivered',
  });
  chat.unread = 0;
  state.activeChat = chatId;
  state.waCounters.sent += 1;
  state.waCounters.delivered += 1;

  return { state: await saveDb(state) };
}

export async function mutatePointsAction(
  action: 'earn' | 'redeem' | 'convert',
  payload: { points?: number; reason?: string; rewardName?: string; creditWallet?: boolean },
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();

  if (action === 'earn') {
    const pts = Math.max(1, Math.round(payload.points || 0));
    state.points.balance += pts;
    state.points.ledger.unshift({
      id: `PT-${Date.now().toString().slice(-6)}`,
      type: 'credit',
      pts,
      reason: payload.reason || 'Verified activity credit',
      time: nowStamp(),
      status: 'completed',
    });
    appendAudit(state, 'PlayBeat Admin', `Points credited: +${pts} pts (${payload.reason || 'Activity'})`);
    return { state: await saveDb(state) };
  }

  const pts = Math.max(1, Math.round(payload.points || 0));
  if (pts > state.points.balance) {
    return { state, error: `Insufficient points balance. Need ${pts.toLocaleString()} pts.` };
  }

  state.points.balance -= pts;
  state.points.redeemed += pts;

  if (action === 'convert') {
    const usd = Number((pts / 100).toFixed(2));
    state.wallet.usd = Number((state.wallet.usd + usd).toFixed(2));
    state.points.ledger.unshift({
      id: `PT-${Date.now().toString().slice(-6)}`,
      type: 'debit',
      pts: -pts,
      reason: `Converted ${pts.toLocaleString()} pts -> $${usd.toFixed(2)} USD`,
      time: nowStamp(),
      status: 'completed',
    });
    state.txs.unshift({
      id: `TX-${Date.now().toString().slice(-6)}`,
      type: 'points-convert',
      amount: usd,
      asset: 'USD',
      note: `Points conversion (${pts.toLocaleString()} pts)`,
      status: 'completed',
      time: nowStamp(),
    });
    appendAudit(state, 'PlayBeat Admin', `Converted ${pts.toLocaleString()} pts to $${usd.toFixed(2)} USD`);
    return { state: await saveDb(state) };
  }

  state.points.ledger.unshift({
    id: `PT-${Date.now().toString().slice(-6)}`,
    type: 'debit',
    pts: -pts,
    reason: `Redeemed: ${payload.rewardName || 'Settlement'}`,
    time: nowStamp(),
    status: 'completed',
  });
  appendAudit(state, 'PlayBeat Admin', `Points debited: ${pts.toLocaleString()} pts`);
  return { state: await saveDb(state) };
}

/* ------------------------------------------------------------------ */
/* Multi-domain CRM integration: D1-backed domain registry and events */
/* ------------------------------------------------------------------ */

const DOMAIN_TABLE_SQL = [
  `CREATE TABLE IF NOT EXISTS crm_domain_integrations (
    id TEXT PRIMARY KEY,
    source_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    business_identity TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    permitted_event_types TEXT NOT NULL DEFAULT '[]',
    secret_hash TEXT,
    health_status TEXT NOT NULL DEFAULT 'pending',
    last_successful_event TEXT,
    lead_count INTEGER NOT NULL DEFAULT 0,
    customer_count INTEGER NOT NULL DEFAULT 0,
    order_count INTEGER NOT NULL DEFAULT 0,
    attributed_revenue REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_domain_integrations_source ON crm_domain_integrations(source_id)`,
  `CREATE INDEX IF NOT EXISTS idx_domain_integrations_health ON crm_domain_integrations(health_status)`,
  `CREATE TABLE IF NOT EXISTS crm_integration_events (
    id TEXT PRIMARY KEY,
    event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL,
    source_domain TEXT NOT NULL,
    source_site TEXT,
    occurred_at TEXT NOT NULL,
    customer_id TEXT,
    lead_id TEXT,
    payload TEXT NOT NULL,
    received_at TEXT NOT NULL,
    processed INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_integration_events_source ON crm_integration_events(source_domain, received_at)`,
  `CREATE INDEX IF NOT EXISTS idx_integration_events_type ON crm_integration_events(event_type)`,
  `CREATE TABLE IF NOT EXISTS crm_integration_failures (
    id TEXT PRIMARY KEY,
    event_id TEXT,
    source_domain TEXT NOT NULL,
    event_type TEXT,
    error TEXT NOT NULL,
    received_at TEXT NOT NULL,
    retried INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_integration_failures_source ON crm_integration_failures(source_domain, received_at)`,
];

export async function initDomainIntegrationTables(db: D1DatabaseLike): Promise<void> {
  for (const sql of DOMAIN_TABLE_SQL) {
    await db.prepare(sql).run();
  }
}

function domainRowToIntegration(row: Record<string, unknown>): CrmDomainIntegration {
  return {
    id: String(row.id),
    source_id: String(row.source_id),
    name: String(row.name),
    business_identity: row.business_identity ? String(row.business_identity) : undefined,
    active: Boolean(row.active),
    permitted_event_types: (() => {
      try {
        const parsed = JSON.parse(String(row.permitted_event_types || '[]'));
        return Array.isArray(parsed) ? (parsed as DomainEventType[]) : [];
      } catch {
        return [];
      }
    })(),
    secret_hash: row.secret_hash ? String(row.secret_hash) : undefined,
    health_status: (row.health_status as DomainHealthStatus) || 'pending',
    last_successful_event: row.last_successful_event ? String(row.last_successful_event) : undefined,
    lead_count: Number(row.lead_count || 0),
    customer_count: Number(row.customer_count || 0),
    order_count: Number(row.order_count || 0),
    attributed_revenue: Number(row.attributed_revenue || 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function getDomainIntegrations(db: D1DatabaseLike): Promise<CrmDomainIntegration[]> {
  const { results } = await db
    .prepare(
      'SELECT * FROM crm_domain_integrations ORDER BY name ASC',
    )
    .all<Record<string, unknown>>();
  return (results || []).map(domainRowToIntegration);
}

export async function getDomainIntegration(
  db: D1DatabaseLike,
  sourceId: string,
): Promise<CrmDomainIntegration | null> {
  const row = await db
    .prepare('SELECT * FROM crm_domain_integrations WHERE source_id = ?')
    .bind(sourceId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return domainRowToIntegration(row);
}

export async function createDomainIntegration(
  db: D1DatabaseLike,
  input: {
    source_id: string;
    name: string;
    business_identity?: string;
    active?: boolean;
    permitted_event_types?: DomainEventType[];
    secret?: string;
  },
): Promise<CrmDomainIntegration> {
  const now = new Date().toISOString();
  const id = `DOM-${crypto.randomUUID().slice(0, 8)}`;
  const secretHash = input.secret
    ? crypto.createHash('sha256').update(input.secret).digest('hex')
    : undefined;

  await db
    .prepare(
      `INSERT INTO crm_domain_integrations
        (id, source_id, name, business_identity, active, permitted_event_types,
         secret_hash, health_status, last_successful_event, lead_count,
         customer_count, order_count, attributed_revenue, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      id,
      input.source_id,
      input.name,
      input.business_identity ?? null,
      input.active ?? true ? 1 : 0,
      JSON.stringify(input.permitted_event_types ?? []),
      secretHash ?? null,
      'pending',
      null,
      0,
      0,
      0,
      0,
      now,
      now,
    )
    .run();

  const created = await getDomainIntegration(db, input.source_id);
  if (!created) throw new Error('Failed to create domain integration.');
  return created;
}

export async function updateDomainIntegration(
  db: D1DatabaseLike,
  id: string,
  patch: {
    name?: string;
    business_identity?: string;
    active?: boolean;
    permitted_event_types?: DomainEventType[];
    secret?: string;
    health_status?: DomainHealthStatus;
    last_successful_event?: string;
    lead_count?: number;
    customer_count?: number;
    order_count?: number;
    attributed_revenue?: number;
  },
): Promise<CrmDomainIntegration | null> {
  const now = new Date().toISOString();
  const updates: string[] = [];
  const values: unknown[] = [];

  if (patch.name !== undefined) {
    updates.push('name = ?');
    values.push(patch.name);
  }
  if (patch.business_identity !== undefined) {
    updates.push('business_identity = ?');
    values.push(patch.business_identity);
  }
  if (patch.active !== undefined) {
    updates.push('active = ?');
    values.push(patch.active ? 1 : 0);
  }
  if (patch.permitted_event_types !== undefined) {
    updates.push('permitted_event_types = ?');
    values.push(JSON.stringify(patch.permitted_event_types));
  }
  if (patch.secret !== undefined) {
    updates.push('secret_hash = ?');
    values.push(
      crypto.createHash('sha256').update(patch.secret).digest('hex'),
    );
  }
  if (patch.health_status !== undefined) {
    updates.push('health_status = ?');
    values.push(patch.health_status);
  }
  if (patch.last_successful_event !== undefined) {
    updates.push('last_successful_event = ?');
    values.push(patch.last_successful_event);
  }
  if (patch.lead_count !== undefined) {
    updates.push('lead_count = ?');
    values.push(patch.lead_count);
  }
  if (patch.customer_count !== undefined) {
    updates.push('customer_count = ?');
    values.push(patch.customer_count);
  }
  if (patch.order_count !== undefined) {
    updates.push('order_count = ?');
    values.push(patch.order_count);
  }
  if (patch.attributed_revenue !== undefined) {
    updates.push('attributed_revenue = ?');
    values.push(patch.attributed_revenue);
  }

  if (updates.length === 0) {
    const row = await db
      .prepare('SELECT * FROM crm_domain_integrations WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return domainRowToIntegration(row);
  }

  updates.push('updated_at = ?');
  values.push(now, id);

  await db
    .prepare(`UPDATE crm_domain_integrations SET ${updates.join(', ')} WHERE id = ?`)
    .bind(...values)
    .run();

  const row = await db
    .prepare('SELECT * FROM crm_domain_integrations WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return domainRowToIntegration(row);
}

export async function deleteDomainIntegration(db: D1DatabaseLike, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM crm_domain_integrations WHERE id = ?')
    .bind(id)
    .run();
  return Boolean(result.success);
}

export async function verifyDomainSecret(
  db: D1DatabaseLike,
  sourceId: string,
  secret: string,
): Promise<CrmDomainIntegration | null> {
  const domain = await getDomainIntegration(db, sourceId);
  if (!domain || !domain.active || !domain.secret_hash) return null;
  const provided = crypto.createHash('sha256').update(secret).digest('hex');
  // Timing-safe comparison to avoid leaking the stored hash.
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(domain.secret_hash, 'hex');
  if (a.length !== b.length) return null;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= a[i] ^ b[i];
  }
  return difference === 0 ? domain : null;
}

export async function ingestDomainEvent(
  db: D1DatabaseLike,
  event: Omit<CrmIntegrationEvent, 'id' | 'processed'>,
): Promise<{ inserted: boolean; event: CrmIntegrationEvent }> {
  const now = new Date().toISOString();
  const id = `EVT-${crypto.randomUUID().slice(0, 12)}`;

  const existing = await db
    .prepare('SELECT * FROM crm_integration_events WHERE event_id = ?')
    .bind(event.event_id)
    .first<Record<string, unknown>>();
  if (existing) {
    return {
      inserted: false,
      event: {
        id: String(existing.id),
        event_id: String(existing.event_id),
        event_type: String(existing.event_type) as DomainEventType,
        source_domain: String(existing.source_domain),
        source_site: existing.source_site ? String(existing.source_site) : undefined,
        occurred_at: String(existing.occurred_at),
        customer_id: existing.customer_id ? String(existing.customer_id) : undefined,
        lead_id: existing.lead_id ? String(existing.lead_id) : undefined,
        payload: (() => {
          try {
            return JSON.parse(String(existing.payload || '{}'));
          } catch {
            return {};
          }
        })(),
        received_at: String(existing.received_at),
        processed: Boolean(existing.processed),
      },
    };
  }

  await db
    .prepare(
      `INSERT INTO crm_integration_events
        (id, event_id, event_type, source_domain, source_site, occurred_at,
         customer_id, lead_id, payload, received_at, processed)
       VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
    )
    .bind(
      id,
      event.event_id,
      event.event_type,
      event.source_domain,
      event.source_site ?? null,
      event.occurred_at,
      event.customer_id ?? null,
      event.lead_id ?? null,
      JSON.stringify(event.payload ?? {}),
      now,
    )
    .run();

  return {
    inserted: true,
    event: {
      id,
      event_id: event.event_id,
      event_type: event.event_type,
      source_domain: event.source_domain,
      source_site: event.source_site,
      occurred_at: event.occurred_at,
      customer_id: event.customer_id,
      lead_id: event.lead_id,
      payload: event.payload ?? {},
      received_at: now,
      processed: false,
    },
  };
}

export async function getDomainEvents(
  db: D1DatabaseLike,
  sourceId: string,
  limit = 100,
): Promise<CrmIntegrationEvent[]> {
  const { results } = await db
    .prepare(
      'SELECT * FROM crm_integration_events WHERE source_domain = ? ORDER BY received_at DESC LIMIT ?',
    )
    .bind(sourceId, limit)
    .all<Record<string, unknown>>();
  return (results || []).map((row) => ({
    id: String(row.id),
    event_id: String(row.event_id),
    event_type: String(row.event_type) as DomainEventType,
    source_domain: String(row.source_domain),
    source_site: row.source_site ? String(row.source_site) : undefined,
    occurred_at: String(row.occurred_at),
    customer_id: row.customer_id ? String(row.customer_id) : undefined,
    lead_id: row.lead_id ? String(row.lead_id) : undefined,
    payload: (() => {
      try {
        return JSON.parse(String(row.payload || '{}'));
      } catch {
        return {};
      }
    })(),
    received_at: String(row.received_at),
    processed: Boolean(row.processed),
  }));
}

export async function recordDomainFailure(
  db: D1DatabaseLike,
  input: {
    event_id?: string;
    source_domain: string;
    event_type?: DomainEventType;
    error: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO crm_integration_failures
        (id, event_id, source_domain, event_type, error, received_at, retried)
       VALUES (?,?,?,?,?,?,0)`,
    )
    .bind(
      `FLR-${crypto.randomUUID().slice(0, 8)}`,
      input.event_id ?? null,
      input.source_domain,
      input.event_type ?? null,
      input.error,
      new Date().toISOString(),
    )
    .run();
}

export async function getDomainIntegrationFailures(
  db: D1DatabaseLike,
  sourceId: string,
  limit = 50,
): Promise<CrmIntegrationFailure[]> {
  const { results } = await db
    .prepare(
      'SELECT * FROM crm_integration_failures WHERE source_domain = ? ORDER BY received_at DESC LIMIT ?',
    )
    .bind(sourceId, limit)
    .all<Record<string, unknown>>();
  return (results || []).map((row) => ({
    id: String(row.id),
    event_id: row.event_id ? String(row.event_id) : undefined,
    source_domain: String(row.source_domain),
    event_type: row.event_type ? (String(row.event_type) as DomainEventType) : undefined,
    error: String(row.error),
    received_at: String(row.received_at),
    retried: Number(row.retried || 0),
  }));
}

export async function getWorkerDomainDb(): Promise<D1DatabaseLike | null> {
  if (process.env.CLOUDFLARE_WORKER !== 'true') return null;
  const { env } = await import('cloudflare:workers');
  return env.DB;
}
