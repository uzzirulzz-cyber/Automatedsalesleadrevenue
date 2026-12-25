// src/types/crm.ts — CRM core types: leads, transactions, campaigns, WhatsApp, audit, ecosystem state
// Extracted from src/types.ts (Phase 1: module separation)
import type { CommunicationState } from './communication.ts';
import type { SalesFlowCollections } from './salesflow.ts';

export interface MarketAsset {
  symbol: import('./core.ts').TradeAssetSymbol;
  name: string;
  iconChar: string;
  color: string;
  price: number;
  change24h: number;
  high24h: number;
  low24h: number;
  volumeLabel: string;
  history: number[];
}

export interface Lead {
  id: number;
  externalId?: string;
  name: string;
  company: string;
  email: string;
  phone: string;
  country: string;
  industry: string;
  stage: import('./core.ts').LeadStage;
  score: number;
  dealValue: number;
  enriched: boolean;
  whatsappVerified: boolean;
  notes: string;
  followUp: string;
  createdAt: string;
  website?: string;
  source?: string;
  // Lead-to-revenue workflow additions (all optional for stored documents).
  utm?: import('./salesflow.ts').UtmParams;
  consent?: import('./salesflow.ts').ConsentRecord;
  optOut?: boolean;
  repId?: string;
  dealId?: number;
  scoreSignals?: import('./salesflow.ts').ScoreSignal[];
  scoreTier?: import('./salesflow.ts').LeadScoreResult['tier'];
  scoreMethod?: import('./salesflow.ts').LeadScoreResult['method'];
  demo?: boolean;
  dedupeKey?: string;
  lastActivityAt?: string;
  currency?: string;
}

/** Read-only projection of persisted workflow deals for the CRM board. */
export interface CrmPipelineCard {
  dealId: number;
  leadId: number;
  name: string;
  company: string;
  stage: import('./salesflow.ts').DealStage;
  source: string;
  currency: string;
  pipelineValue: number;
  score?: number;
  leadMissing: boolean;
}

export interface Transaction {
  id: string;
  type: 'deposit' | 'withdraw' | 'transfer' | 'trade' | 'points-convert';
  amount: number;
  asset: string;
  note: string;
  status: 'completed' | 'pending' | 'failed';
  time: string;
}

export interface Campaign {
  id: number;
  name: string;
  industry: string;
  region: string;
  channel: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
  status: 'Running' | 'Paused' | 'Completed';
  leads: number;
  sent: number;
  replyRate: number;
  roiPct: number;
  createdAt: string;
}

export interface WhatsAppMessage {
  id: string;
  direction: 'in' | 'out';
  text: string;
  time: string;
  status: 'sent' | 'delivered' | 'read';
}

export interface WhatsAppChat {
  id: number;
  from: string;
  company: string;
  phone: string;
  country: string;
  avatarIndex: number;
  unread: number;
  leadId?: number;
  msgs: WhatsAppMessage[];
}

export interface PointsEntry {
  id: string;
  type: 'credit' | 'debit';
  pts: number;
  reason: string;
  time: string;
  status: 'completed';
}

export interface AuditEntry {
  id: string;
  time: string;
  actor: string;
  action: string;
  ip: string;
  severity: 'info' | 'warning' | 'critical';
}

export interface DeviceNode {
  id: string;
  name: string;
  region: string;
  gridX: number;
  gridY: number;
  status: 'online' | 'warning' | 'offline';
  latencyMs: number;
  loadPct: number;
}

export interface SessionRecord {
  id: string;
  device: string;
  location: string;
  ip: string;
  lastActive: string;
  current: boolean;
}

export interface AutomationRule {
  key: string;
  name: string;
  description: string;
  trigger: string;
  enabled: boolean;
  runsToday: number;
}

export interface NotificationItem {
  id: string;
  severity: 'info' | 'warning' | 'success';
  title: string;
  detail: string;
  time: string;
  read: boolean;
}

// The optional salesflow collections are absent on documents written before the
// workflow existed; server/salesflow/state.ts materialises them on read.
export interface EcosystemState extends SalesFlowCollections {
  wallet: {
    usd: number;
    assets: Record<import('./core.ts').AssetSymbol, number>;
  };
  points: {
    balance: number;
    pending: number;
    redeemed: number;
    ledger: PointsEntry[];
  };
  leads: Lead[];
  /** Response-only projection; raw source contacts remain in leads. */
  crmPipeline?: CrmPipelineCard[];
  txs: Transaction[];
  campaigns: Campaign[];
  chats: WhatsAppChat[];
  activeChat: number;
  waCounters: {
    sent: number;
    delivered: number;
    replies: number;
  };
  automationRules: AutomationRule[];
  audits: AuditEntry[];
  sessions: SessionRecord[];
  devices: DeviceNode[];
  notifications: NotificationItem[];
  settings: import('./workspace.ts').WorkspaceSettings;
  revenueSeries: {
    daily: import('./workspace.ts').RevenuePoint[];
    weekly: import('./workspace.ts').RevenuePoint[];
    monthly: import('./workspace.ts').RevenuePoint[];
  };
  communications: CommunicationState;
}
