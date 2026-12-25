import type { CloudflareEcosystemData } from '../../../src/types.ts';
import type { getCfEnv } from './client.ts';
import { d1Query, kvGetJson } from './d1.ts';
import {
  isProbeOrDummyRecord,
  isSettledStorefrontOrder,
  isVerifiedAgentPayment,
  mapAgentStageToLeadStage,
  stableNumericId,
} from './mapping.ts';

type CfEnv = ReturnType<typeof getCfEnv>;

/**
 * Per-source extractors for the Cloudflare ecosystem snapshot. Each extractor
 * fills its own slice of the shared result object. Logic extracted verbatim
 * from the former monolithic server/cloudflare.ts getCloudflareEcosystemData().
 */

export async function extractSalesAgentData(
  env: CfEnv,
  salesAgentDb: { uuid: string },
  target: CloudflareEcosystemData,
): Promise<void> {
  const [agentLeads, agentQuotes, agentOutreach, agentPayments] = await Promise.allSettled([
    d1Query<Record<string, any>>(
      env.accountId,
      salesAgentDb.uuid,
      'SELECT id, business, industry, country, website, channel, email, decision_name, decision_role, primary_sku, score, stage, expected_value, observation, notes, last_contacted, next_follow_up, created_at, do_not_contact FROM leads ORDER BY created_at DESC',
    ),
    d1Query<Record<string, any>>(
      env.accountId,
      salesAgentDb.uuid,
      'SELECT id, lead_id, sku, price, status, reference, created_at, sent_at FROM quotes ORDER BY created_at DESC',
    ),
    d1Query<Record<string, any>>(
      env.accountId,
      salesAgentDb.uuid,
      'SELECT id, lead_id, kind, channel, subject, status, created_at, sent_at FROM outreach ORDER BY created_at DESC',
    ),
    d1Query<Record<string, any>>(
      env.accountId,
      salesAgentDb.uuid,
      'SELECT id, quote_id, reference, txid, network, amount_expected, amount_onchain, status, detail, created_at FROM payments ORDER BY created_at DESC',
    ),
  ]);

  target.crm.salesAgentSnapshotComplete = [agentLeads, agentQuotes, agentOutreach, agentPayments].every(
    (result) => result.status === 'fulfilled',
  );

  if (agentLeads.status === 'fulfilled') {
    for (const row of agentLeads.value) {
      const extId = String(row.id || '');
      const name = String(row.decision_name || row.decision_role || row.business || 'Prospect').trim();
      const company = String(row.business || '').trim();
      const email = String(row.email || '').trim();
      if (isProbeOrDummyRecord([extId, name, company, email])) {
        target.crm.skippedProbeLeadsCount += 1;
        continue;
      }
      const notesText = [row.observation, row.notes].filter(Boolean).join(' · ');
      target.crm.leads.push({
        id: stableNumericId(extId),
        externalId: extId,
        name,
        company,
        email: email || 'No email on record',
        phone: String(row.channel || 'Website / LinkedIn'),
        country: String(row.country || 'Global'),
        industry: String(row.industry || 'Enterprise'),
        stage: mapAgentStageToLeadStage(row.stage),
        score: Number(row.score || 0),
        dealValue: Number(row.expected_value || 0),
        // The legacy source has contact hints, but no contact-verification receipt.
        enriched: false,
        whatsappVerified: false,
        optOut: Number(row.do_not_contact || 0) === 1,
        notes: notesText,
        followUp: String(row.next_follow_up || '').slice(0, 10),
        createdAt: String(row.created_at || '').slice(0, 10),
        website: row.website ? String(row.website) : undefined,
        source: 'Cloudflare D1 · playbeat-sales-agent',
      });

      // Extract official TRON TRC-20 wallet if referenced in verified payment notes
      const walletMatch = notesText.match(/official wallet\s+(T[1-9A-HJ-NP-Za-km-z]{33})/i);
      if (walletMatch && !target.wallets.rails.some((r) => r.addressOrAccount === walletMatch[1])) {
        target.wallets.rails.push({
          id: 'cf-tron-trc20',
          type: 'tron_trc20',
          label: 'PlayBeat Official TRON Treasury Wallet',
          addressOrAccount: walletMatch[1],
          networkOrRouting: 'TRON (TRC-20 USDT)',
          currency: 'USDT',
          confirmedBalance: 0,
          source: 'Cloudflare D1 · playbeat-sales-agent',
        });
      }
    }
  }

  if (agentQuotes.status === 'fulfilled') {
    target.crm.quotes = agentQuotes.value.map((q) => ({
      id: String(q.id),
      leadId: String(q.lead_id || ''),
      sku: String(q.sku || ''),
      price: Number(q.price || 0),
      status: String(q.status || 'issued'),
      reference: String(q.reference || ''),
      createdAt: String(q.created_at || ''),
      sentAt: q.sent_at ? String(q.sent_at) : null,
      source: 'Cloudflare D1 · playbeat-sales-agent',
    }));
  }

  if (agentOutreach.status === 'fulfilled') {
    target.crm.outreach = agentOutreach.value.map((o) => ({
      id: String(o.id),
      leadId: String(o.lead_id || ''),
      kind: String(o.kind || ''),
      channel: String(o.channel || ''),
      subject: String(o.subject || ''),
      status: String(o.status || 'draft'),
      createdAt: String(o.created_at || ''),
      sentAt: o.sent_at ? String(o.sent_at) : null,
      source: 'Cloudflare D1 · playbeat-sales-agent',
    }));
  }

  if (agentPayments.status === 'fulfilled') {
    let receivedUsdt = 0;
    target.wallets.payments = agentPayments.value.map((p) => {
      const onchainAmt = Number(p.amount_onchain || 0);
      if (isVerifiedAgentPayment(p.status, onchainAmt, Number(p.amount_expected || 0))) {
        receivedUsdt += onchainAmt;
      }
      return {
        id: String(p.id),
        quoteId: String(p.quote_id || ''),
        reference: String(p.reference || ''),
        txid: String(p.txid || ''),
        network: String(p.network || 'TRON-TRC20'),
        amountExpected: Number(p.amount_expected || 0),
        amountOnchain: onchainAmt,
        status: String(p.status || ''),
        detail: String(p.detail || ''),
        createdAt: String(p.created_at || ''),
        source: 'Cloudflare D1 · playbeat-sales-agent',
      };
    });
    target.wallets.verifiedUsdtBalance = Number(receivedUsdt.toFixed(2));
    const tronRail = target.wallets.rails.find((r) => r.type === 'tron_trc20');
    if (tronRail) {
      tronRail.confirmedBalance = target.wallets.verifiedUsdtBalance;
    }
  }
}

export async function extractCrmData(
  env: CfEnv,
  crmDb: { uuid: string },
  target: CloudflareEcosystemData,
): Promise<void> {
  const [crmLeads, convCnt, msgCnt, phoneCnt, intCnt, crmAudits] = await Promise.allSettled([
    d1Query<Record<string, any>>(
      env.accountId,
      crmDb.uuid,
      'SELECT id, businessName, contactPerson, email, whatsapp, phone, country, industry, status, score, emailVerified, whatsappAvailable, notes, createdAt FROM "Lead" ORDER BY createdAt DESC LIMIT 100',
    ),
    d1Query<{ c: number }>(env.accountId, crmDb.uuid, 'SELECT COUNT(*) as c FROM "Conversation"'),
    d1Query<{ c: number }>(env.accountId, crmDb.uuid, 'SELECT COUNT(*) as c FROM "Message"'),
    d1Query<{ c: number }>(env.accountId, crmDb.uuid, 'SELECT COUNT(*) as c FROM "PhoneNumber"'),
    d1Query<{ c: number }>(env.accountId, crmDb.uuid, 'SELECT COUNT(*) as c FROM "Integration"'),
    d1Query<Record<string, any>>(
      env.accountId,
      crmDb.uuid,
      'SELECT id, userName, action, entity, details, ip, createdAt FROM "AuditLog" ORDER BY createdAt DESC LIMIT 30',
    ),
  ]);

  if (crmLeads.status === 'fulfilled') {
    for (const row of crmLeads.value) {
      const bName = String(row.businessName || '');
      const email = String(row.email || '');
      const notes = String(row.notes || '');
      if (isProbeOrDummyRecord([bName, email, notes, row.contactPerson])) {
        target.crm.skippedProbeLeadsCount += 1;
        continue;
      }
      target.crm.leads.push({
        id: stableNumericId(String(row.id)),
        externalId: String(row.id),
        name: String(row.contactPerson || bName || 'Lead'),
        company: bName,
        email: email || '—',
        phone: String(row.whatsapp || row.phone || '—'),
        country: String(row.country || 'Global'),
        industry: String(row.industry || 'Digital'),
        stage: mapAgentStageToLeadStage(row.status),
        score: Number(row.score || 0),
        dealValue: 0,
        enriched: Boolean(row.emailVerified),
        whatsappVerified: Boolean(row.whatsappAvailable),
        notes,
        followUp: '',
        createdAt: String(row.createdAt || '').slice(0, 10),
        source: 'Cloudflare D1 · playbeat-crm',
      });
    }
  }

  if (convCnt.status === 'fulfilled') {
    target.whatsapp.d1ConversationsCount = Number(convCnt.value[0]?.c || 0);
  }
  if (msgCnt.status === 'fulfilled') {
    target.whatsapp.d1MessagesCount = Number(msgCnt.value[0]?.c || 0);
  }
  if (phoneCnt.status === 'fulfilled') {
    target.whatsapp.d1PhoneNumbersCount = Number(phoneCnt.value[0]?.c || 0);
  }
  if (intCnt.status === 'fulfilled') {
    target.whatsapp.d1IntegrationsCount = Number(intCnt.value[0]?.c || 0);
  }

  if (crmAudits.status === 'fulfilled') {
    for (const a of crmAudits.value) {
      const actor = String(a.userName || 'System');
      const details = String(a.details || a.action || '');
      if (isProbeOrDummyRecord([actor, details])) continue;
      target.audits.push({
        id: String(a.id).slice(0, 14),
        time: String(a.createdAt || '')
          .slice(0, 16)
          .replace('T', ' '),
        actor,
        action: `${a.action} · ${a.entity}${a.details ? ` (${String(a.details).slice(0, 80)})` : ''}`,
        ip: String(a.ip || 'cloudflare-d1'),
        severity: 'info',
      });
    }
  }
}

export async function extractAdminSettings(
  env: CfEnv,
  adminDb: { uuid: string },
  target: CloudflareEcosystemData,
): Promise<void> {
  const settingsRows = await d1Query<{ key: string; value: string }>(
    env.accountId,
    adminDb.uuid,
    'SELECT key, value FROM "Setting" WHERE key = \'payment_instructions\'',
  ).catch(() => []);
  const rawInstr = settingsRows[0]?.value || '';
  const bankMatch = rawInstr.match(/Bank:\s*([^\n]+)/i);
  const ewalletMatch = rawInstr.match(/e-wallet:\s*([^\s\n]+)/i);
  if (bankMatch) {
    target.wallets.rails.push({
      id: 'cf-bank-settlement',
      type: 'bank_transfer',
      label: 'PlayBeat Corporate Bank Settlement',
      addressOrAccount: bankMatch[1].trim(),
      networkOrRouting: 'Wire / IBAN Settlement',
      currency: 'USD',
      confirmedBalance: 0,
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
  }
  if (ewalletMatch) {
    target.wallets.rails.push({
      id: 'cf-ewallet-settlement',
      type: 'ewallet',
      label: 'PlayBeat Merchant E-Wallet',
      addressOrAccount: ewalletMatch[1].trim(),
      networkOrRouting: 'Direct E-Wallet Rail',
      currency: 'USD',
      confirmedBalance: 0,
      source: 'Cloudflare D1 · playbeat-admin-db',
    });
  }
}

export async function extractKvData(
  env: CfEnv,
  kvNs: { id: string },
  target: CloudflareEcosystemData,
): Promise<void> {
  const [metaCfg, channelsCfg, metaLogs, ordersRaw] = await Promise.all([
    kvGetJson<{ wabaId?: string; waPhoneNumberId?: string; datasetId?: string }>(
      env.accountId,
      kvNs.id,
      'pb:meta:config:v1',
    ),
    kvGetJson<Record<string, any>>(env.accountId, kvNs.id, 'pb:admin:channels:v1'),
    kvGetJson<Array<Record<string, any>>>(env.accountId, kvNs.id, 'pb:admin:meta-logs:v1'),
    kvGetJson<{ orders?: Array<Record<string, any>> }>(env.accountId, kvNs.id, 'orders:v1'),
  ]);

  if (metaCfg) {
    target.whatsapp.wabaId = String(metaCfg.wabaId || '');
    target.whatsapp.waPhoneNumberId = String(metaCfg.waPhoneNumberId || '');
    target.whatsapp.datasetId = String(metaCfg.datasetId || '');
    target.whatsapp.configured = Boolean(metaCfg.wabaId && metaCfg.waPhoneNumberId);
  }

  if (channelsCfg?.facebook) {
    target.whatsapp.metaAppConnected = Boolean(channelsCfg.facebook.connected);
    target.whatsapp.metaAppEmail = String(channelsCfg.facebook.connectedEmail || '');
    target.whatsapp.metaDatasetId = String(channelsCfg.facebook.accountId || '');
  }

  if (Array.isArray(metaLogs)) {
    target.whatsapp.recentMetaLogs = metaLogs
      .filter((m) => !isProbeOrDummyRecord([String(m.entityRef || ''), String(m.eventId || '')]))
      .slice(0, 12)
      .map((m) => ({
        id: String(m.id || ''),
        timestamp: String(m.timestamp || ''),
        channel: String(m.channel || ''),
        eventName: String(m.eventName || ''),
        status: String(m.status || ''),
        detail: String(m.detail || ''),
      }));
  }

  if (Array.isArray(ordersRaw?.orders)) {
    let settledUsd = 0;
    for (const o of ordersRaw.orders) {
      const email = String(o.customerEmail || '');
      const orderId = String(o.orderId || '');
      if (isProbeOrDummyRecord([email, orderId, String(o.customerMobile || '')])) continue;
      const amt = Number(o.totalUsd || 0);
      if (isSettledStorefrontOrder(o.status) && Number.isFinite(amt) && amt > 0) {
        settledUsd += amt;
      }
      target.wallets.orders.push({
        orderId,
        customerEmail: email,
        customerMobile: String(o.customerMobile || ''),
        paymentRail: String(o.paymentRail || ''),
        channel: String(o.manualChannel || o.paymentRail || ''),
        totalUsd: amt,
        status: String(o.status || ''),
        createdAt: String(o.createdAt || ''),
        source: 'Cloudflare KV · playbeat-digital-kv',
      });
    }
    target.wallets.settledUsdOrders = Number(settledUsd.toFixed(2));
  }
}
