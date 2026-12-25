// src/types/cloudflare.ts — Cloudflare integration types
// Extracted from src/types.ts (Phase 1: module separation)
import type { AuditEntry, Lead } from './crm.ts';

export interface CloudflareZoneSummary {
  id: string;
  name: string;
  status: string;
  nameServers: string[];
  planName: string;
  paused: boolean;
}

export interface CloudflareDnsRecord {
  id: string;
  type: string;
  name: string;
  content: string;
  proxied: boolean;
  ttl: number;
}

export interface CloudflareR2Bucket {
  name: string;
  creationDate: string;
}

export interface CloudflareR2Object {
  key: string;
  size: number;
  lastModified: string;
}

export interface CloudflareOverview {
  apiConfigured: boolean;
  r2Configured: boolean;
  tokenVerified: boolean;
  accountIdMasked: string;
  domain: string;
  r2EndpointHost: string;
  activeBucket: string;
  zone: CloudflareZoneSummary | null;
  dnsRecords: CloudflareDnsRecord[];
  r2Buckets: CloudflareR2Bucket[];
  r2Objects: CloudflareR2Object[];
  sslMode: string;
  error?: string;
}

export interface CloudflareCrmQuote {
  id: string;
  leadId: string;
  sku: string;
  price: number;
  status: string;
  reference: string;
  createdAt: string;
  sentAt: string | null;
  source: string;
}

export interface CloudflareOutreachRecord {
  id: string;
  leadId: string;
  kind: string;
  channel: string;
  subject: string;
  status: string;
  createdAt: string;
  sentAt: string | null;
  source: string;
}

export interface CloudflareWhatsAppStatus {
  configured: boolean;
  wabaId: string;
  waPhoneNumberId: string;
  datasetId: string;
  metaAppConnected: boolean;
  metaAppEmail: string;
  metaDatasetId: string;
  d1ConversationsCount: number;
  d1MessagesCount: number;
  d1PhoneNumbersCount: number;
  d1IntegrationsCount: number;
  recentMetaLogs: Array<{
    id: string;
    timestamp: string;
    channel: string;
    eventName: string;
    status: string;
    detail: string;
  }>;
  source: string;
}

export interface CloudflareWalletRail {
  id: string;
  type: 'tron_trc20' | 'bank_transfer' | 'ewallet';
  label: string;
  addressOrAccount: string;
  networkOrRouting: string;
  currency: string;
  confirmedBalance: number;
  source: string;
}

export interface CloudflareOnChainPayment {
  id: string;
  quoteId: string;
  reference: string;
  txid: string;
  network: string;
  amountExpected: number;
  amountOnchain: number;
  status: string;
  detail: string;
  createdAt: string;
  source: string;
}

export interface CloudflareOrderRecord {
  orderId: string;
  customerEmail: string;
  customerMobile: string;
  paymentRail: string;
  channel: string;
  totalUsd: number;
  status: string;
  createdAt: string;
  source: string;
}

export interface CloudflareEcosystemData {
  configured: boolean;
  verifiedAt: string | null;
  error?: string;
  zones: CloudflareZoneSummary[];
  d1Databases: Array<{ uuid: string; name: string; fileSize: number; createdAt: string }>;
  workers: Array<{ id: string; routesCount: number }>;
  crm: {
    leads: Lead[];
    quotes: CloudflareCrmQuote[];
    outreach: CloudflareOutreachRecord[];
    skippedProbeLeadsCount: number;
    /** True only if all four legacy agent queries succeeded. */
    salesAgentSnapshotComplete?: boolean;
  };
  whatsapp: CloudflareWhatsAppStatus;
  wallets: {
    rails: CloudflareWalletRail[];
    payments: CloudflareOnChainPayment[];
    orders: CloudflareOrderRecord[];
    verifiedUsdtBalance: number;
    settledUsdOrders: number;
  };
  audits: AuditEntry[];
}
