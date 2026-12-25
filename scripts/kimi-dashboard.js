#!/usr/bin/env node
/**
 * kimi-dashboard.js — PlayBeat Daily Status Report ($5,000/day tracker)
 *
 * Checks: leads added, agents/API health, outreach queue, quotes, payments,
 * verified revenue vs the $5,000/day target. Outputs a formatted summary
 * suitable for console, email, or a dashboard widget.
 *
 * Usage:
 *   node scripts/kimi-dashboard.js               # console report
 *   node scripts/kimi-dashboard.js --markdown    # markdown output (for email/Slack)
 *   node scripts/kimi-dashboard.js --email you@playbeat.digital   # send via Resend (needs RESEND_API_KEY)
 *
 * Crontab:
 *   0 8 * * * node scripts/kimi-dashboard.js --email admin@playbeat.digital
 *
 * Env:
 *   PB_API_BASE       default https://org.playbeat.digital
 *   PB_ADMIN_TOKEN    required
 *   RESEND_API_KEY    optional — for --email
 *   PB_DAILY_REVENUE_TARGET  default 5000
 */

import { reportMetrics } from './sales-report-metrics.js';

const API_BASE = (process.env.PB_API_BASE || 'https://org.playbeat.digital').replace(/\/+$/, '');
const ADMIN_TOKEN = process.env.PB_ADMIN_TOKEN;
if (!ADMIN_TOKEN) {
  throw new Error('PB_ADMIN_TOKEN is required; configure it in the approved secret store.');
}
const TARGET = Number(process.env.PB_DAILY_REVENUE_TARGET || 5000);
const args = process.argv.slice(2);
const AS_MARKDOWN = args.includes('--markdown');
const emailIdx = args.indexOf('--email');
const EMAIL_TO = emailIdx > -1 ? args[emailIdx + 1] : null;

async function api(method, path, body) {
  const res = await fetch(`${API_BASE}/api/sales${path}`, {
    method,
    headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${path} → ${res.status}`);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

const dayOf = () => new Date().toISOString().slice(0, 10);
const bar = (pct, width = 24) => {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
};
const money = (n) =>
  n === null || n === undefined
    ? 'unavailable'
    : `${Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 })} USDT`;
const count = (n) => (n === null || n === undefined ? 'unavailable' : String(n));

async function buildReport() {
  const today = dayOf();
  const [health, leads, queue, payments, catalog, report] = await Promise.all([
    api('GET', '/health'),
    api('GET', '/leads'),
    api('GET', '/queue'),
    api('GET', '/payments'),
    api('GET', '/catalog'),
    api('GET', `/report?date=${today}&format=json`).catch(() => ({})),
  ]);

  const leadsToday = (leads || []).filter((l) => String(l.created_at || '').slice(0, 10) === today);
  const metrics = reportMetrics(report, today);
  const verifiedRevenue = metrics.verifiedRevenue;
  const verifiedPayments = (payments || []).filter(
    (p) =>
      p.status === 'verified' &&
      Number(p.amount_onchain) > 0 &&
      Number(p.amount_onchain) === Number(p.amount_expected),
  );
  const pendingPayments = (payments || []).filter((p) => ['pending', 'claimed'].includes(p.status));
  const openQuotes = metrics.openQuotes;
  const pct = verifiedRevenue !== null && TARGET > 0 ? (verifiedRevenue / TARGET) * 100 : null;

  // Endpoint checks measure availability, not autonomous agent execution.
  const agents = [
    ['Intelligence endpoint', Array.isArray(leads)],
    ['Acquisition endpoint', Boolean(health.ok && Array.isArray(queue))],
    ['Quotation catalog', Array.isArray(catalog)],
    ['Payment endpoint', Array.isArray(payments)],
    ['Dated report', metrics.verifiedRevenue !== null],
  ];

  return {
    today,
    leads,
    leadsToday,
    queue,
    payments,
    verifiedPayments,
    pendingPayments,
    openQuotes,
    verifiedRevenue,
    pct,
    agents,
    health,
  };
}

function renderText(r) {
  const lines = [];
  lines.push(`╔══════════════════════════════════════════════════════════╗`);
  lines.push(`║  PLAYBEAT DAILY STATUS — ${r.today}                          ║`);
  lines.push(`╚══════════════════════════════════════════════════════════╝`);
  lines.push(``);
  lines.push(
    `  REVENUE vs TARGET            ${r.pct === null ? 'unavailable' : `${bar(r.pct)}  ${r.pct.toFixed(1)}%`}`,
  );
  lines.push(`  Verified today: ${money(r.verifiedRevenue)}  /  Target: ${money(TARGET)}`);
  lines.push(``);
  lines.push(`  API READINESS (not agent execution)`);
  for (const [name, ok] of r.agents)
    lines.push(`   ${ok ? '●' : '○'} ${name.padEnd(26)} ${ok ? 'RESPONDING' : 'UNAVAILABLE'}`);
  lines.push(``);
  lines.push(`  PIPELINE`);
  lines.push(`   Leads total ......... ${r.leads.length}`);
  lines.push(`   Leads added today ... ${r.leadsToday.length}  (target 10)`);
  const qualified = r.leads.filter((l) => Number(l.score || 0) >= 60).length;
  lines.push(`   Qualified (≥60) ..... ${qualified}`);
  lines.push(`   Outreach drafts ..... ${r.queue.length}`);
  lines.push(`   Open quotes ......... ${count(r.openQuotes)}`);
  lines.push(
    `   Payments verified ... ${r.verifiedPayments.length} (${money(r.verifiedPayments.reduce((s, p) => s + Number(p.amount_onchain), 0))})`,
  );
  lines.push(`   Payments pending .... ${r.pendingPayments.length}`);
  lines.push(``);
  if (r.pendingPayments.length) {
    lines.push(`  ⚠ PENDING PAYMENT CLAIMS (verify on-chain)`);
    for (const p of r.pendingPayments.slice(0, 5))
      lines.push(
        `   ${p.reference || p.id}: ${p.txid ? p.txid.slice(0, 16) + '…' : 'no txid'} — ${p.detail || p.status}`,
      );
    lines.push(``);
  }
  lines.push(
    `  Bottleneck: ${r.verifiedRevenue === null ? 'REPORT UNAVAILABLE — verify source' : r.leadsToday.length < 10 ? 'LEAD FLOW — run kimi-lead-gen.js' : r.openQuotes === null ? 'QUOTE DATA UNAVAILABLE' : r.openQuotes === 0 ? 'QUOTES — interested leads need proposals' : r.verifiedPayments.length === 0 ? 'CLOSING — quotes need follow-up' : 'DELIVERY — keep fulfillment moving'}`,
  );
  return lines.join('\n');
}

function renderMarkdown(r) {
  const pctRow = `| Revenue vs target | ${money(r.verifiedRevenue)} / ${money(TARGET)} | ${r.pct === null ? 'unavailable' : `${r.pct.toFixed(1)}%`} |`;
  return [
    `# PlayBeat Daily Status — ${r.today}`,
    ``,
    `| Metric | Value | Target |`,
    `|---|---|---|`,
    `| Leads added today | ${r.leadsToday.length} | 10 |`,
    `| Qualified leads (score ≥ 60) | ${r.leads.filter((l) => Number(l.score || 0) >= 60).length} | — |`,
    `| Outreach drafts in queue | ${r.queue.length} | 0 backlog |`,
    `| Open quotes | ${count(r.openQuotes)} | 1–2/day |`,
    `| Payments verified | ${r.verifiedPayments.length} | 1–3/day |`,
    pctRow,
    ``,
    `**API readiness (not agent execution):** ${r.agents.map(([n, ok]) => `${n} ${ok ? '✅' : '⚪'}`).join(' · ')}`,
    r.pendingPayments.length
      ? `\n**⚠ Pending payment claims:**\n${r.pendingPayments
          .slice(0, 5)
          .map((p) => `- ${p.reference || p.id} — ${p.detail || p.status}`)
          .join('\n')}`
      : '',
    `\n_Generated by kimi-dashboard.js at ${new Date().toISOString()}_`,
  ]
    .filter(Boolean)
    .join('\n');
}

async function sendEmail(html, verifiedRevenue) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY not set — cannot email');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: 'PlayBeat Ops <business@playbeat.digital>',
      to: [EMAIL_TO],
      subject: `PlayBeat Daily Status ${dayOf()} — ${money(verifiedRevenue)} of ${money(TARGET)}`,
      text: html,
    }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
  console.log(`✔ emailed to ${EMAIL_TO}`);
}

async function main() {
  const r = await buildReport();
  const out = AS_MARKDOWN ? renderMarkdown(r) : renderText(r);
  console.log(out);
  if (EMAIL_TO) await sendEmail(out, r.verifiedRevenue);
}

main().catch((err) => {
  console.error('FATAL:', err.message);
  process.exit(1);
});
