import type { CloudflareEcosystemData, DeviceNode, EcosystemState, Transaction } from '../../src/types.ts';
import { buildCrmPipeline } from '../../src/lib/crmPipeline.ts';
import { isSettledStorefrontOrder, isVerifiedAgentPayment } from '../providers/cloudflare/mapping.ts';

/**
 * Pure merge of live Cloudflare ecosystem data into the local workspace state.
 * Extracted verbatim from the former monolithic createApp() in server.ts; the
 * behavior and output shape are unchanged.
 */
export function mergeCloudflareIntoState(base: EcosystemState, eco: CloudflareEcosystemData): EcosystemState {
  if (!eco.configured) return base;

  const cfLeadIds = new Set(eco.crm.leads.map((l) => l.id));
  const localOnlyLeads = base.leads.filter(
    (l) => !cfLeadIds.has(l.id) && !l.source?.startsWith('Cloudflare'),
  );
  const mergedLeads = [...eco.crm.leads, ...localOnlyLeads];

  const cfTxs: Transaction[] = [
    ...eco.wallets.payments.map((p): Transaction => ({
      id: p.id,
      type: 'deposit',
      amount: p.amountOnchain,
      asset: 'USDT',
      note: `${p.network} · ${p.detail || p.reference} (${p.status})`,
      status: isVerifiedAgentPayment(p.status, p.amountOnchain, p.amountExpected)
        ? 'completed'
        : ['rejected', 'failed', 'verified', 'confirmed', 'paid'].includes(p.status.toLowerCase())
          ? 'failed'
          : 'pending',
      time: p.createdAt.slice(0, 16).replace('T', ' '),
    })),
    ...eco.wallets.orders.map((o): Transaction => ({
      id: o.orderId,
      type: 'deposit',
      amount: o.totalUsd,
      asset: 'USD',
      note: `${o.channel} · ${o.customerEmail} (${o.status})`,
      status: isSettledStorefrontOrder(o.status) ? 'completed' : 'pending',
      time: o.createdAt.slice(0, 16).replace('T', ' '),
    })),
  ];
  const cfTxIds = new Set(cfTxs.map((t) => t.id));
  const localOnlyTxs = base.txs.filter((t) => !cfTxIds.has(t.id));

  const zoneNodes: DeviceNode[] = eco.zones.map((z, i) => ({
    id: `CF-ZONE-${i + 1}`,
    name: `Cloudflare Zone: ${z.name}`,
    region: 'Global Edge',
    gridX: 14 + ((i * 15) % 40),
    gridY: 6 + ((i * 4) % 10),
    status: z.paused ? 'warning' : z.status === 'active' ? 'online' : 'warning',
    latencyMs: 0,
    loadPct: 0,
  }));
  const d1Nodes: DeviceNode[] = eco.d1Databases.map((d, i) => ({
    id: `CF-D1-${i + 1}`,
    name: `Cloudflare D1: ${d.name}`,
    region: 'D1 Edge SQL',
    gridX: 25 + ((i * 9) % 30),
    gridY: 8 + ((i * 3) % 10),
    status: 'online',
    latencyMs: 0,
    loadPct: Math.min(100, Math.round(d.fileSize / 10000)),
  }));
  const workerNodes: DeviceNode[] = eco.workers.slice(0, 6).map((w, i) => ({
    id: `CF-WRK-${i + 1}`,
    name: `Worker: ${w.id}`,
    region: 'Cloudflare Workers',
    gridX: 10 + ((i * 11) % 45),
    gridY: 12 + ((i * 2) % 8),
    status: 'online',
    latencyMs: 0,
    loadPct: w.routesCount * 10,
  }));

  const cfAuditIds = new Set(eco.audits.map((a) => a.id));
  const mergedAudits = [...eco.audits, ...base.audits.filter((a) => !cfAuditIds.has(a.id))].slice(0, 60);

  return {
    ...base,
    wallet: {
      usd: base.wallet.usd > 0 ? base.wallet.usd : eco.wallets.settledUsdOrders,
      assets: {
        ...base.wallet.assets,
        USDT: eco.wallets.verifiedUsdtBalance,
      },
    },
    leads: mergedLeads,
    // The editable legacy source view remains intact. The CRM pipeline uses persisted deals, not raw rows.
    crmPipeline: buildCrmPipeline(base),
    txs: [...cfTxs, ...localOnlyTxs],
    devices: [...zoneNodes, ...d1Nodes, ...workerNodes],
    audits: mergedAudits,
    waCounters: {
      sent: eco.crm.outreach.filter((o) => o.status === 'sent').length,
      delivered: eco.whatsapp.d1MessagesCount,
      replies: eco.whatsapp.d1ConversationsCount,
    },
    settings: {
      ...base.settings,
      baseLeadCount: 0,
      baseVerifiedCount: 0,
      baseQualifiedCount: 0,
      baseActiveCampaigns: 0,
      // Legacy compatibility value: storefront USD only. Do not add USDT to USD.
      baseRevenue30d: eco.wallets.settledUsdOrders,
    },
  };
}
