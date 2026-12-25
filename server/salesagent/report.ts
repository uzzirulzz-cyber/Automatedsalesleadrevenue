// server/salesagent/report.ts — daily sales cycle and report generation
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env, Task } from './types.ts';
import { getCatalog } from './catalog.ts';
import { LEVEL, LEVEL_NAME } from './scoring.ts';
import { dayOf, num, scalar } from './queue.ts';
import { buildQueue } from './queue.ts';
import { sendApproved } from './sending.ts';
import { checkPendingPayments } from './payments.ts';

export const pct = (a: number, t: number) =>
  t <= 0 ? (a > 0 ? 100 : 100) : Math.min(100, Math.round((a / t) * 100));
const lv = (n: number) => LEVEL_NAME[n];

export async function siteCheck(env: Env) {
  try {
    const r = await fetch(env.SITE_URL, { method: 'GET' });
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(
        new Date().toISOString(),
        dayOf(),
        'site_check',
        env.SITE_URL,
        r.ok ? LEVEL.VERIFIED : LEVEL.LOGGED,
        `HTTP ${r.status}`,
      )
      .run();
    return r.status;
  } catch (e: any) {
    await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
      .bind(
        new Date().toISOString(),
        dayOf(),
        'site_check',
        env.SITE_URL,
        LEVEL.LOGGED,
        `FAILED ${e.message}`,
      )
      .run();
    return 0;
  }
}

export async function morningCycle(env: Env) {
  const site = await siteCheck(env);
  const queue = await buildQueue(env);
  const send = await sendApproved(env);
  await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
    .bind(
      new Date().toISOString(),
      dayOf(),
      'cycle_morning',
      null,
      LEVEL.LOGGED,
      JSON.stringify({ site, queue, send }),
    )
    .run();
  return { site, queue, send };
}

export async function eveningCycle(env: Env) {
  const send = await sendApproved(env);
  const pay = await checkPendingPayments(env);
  const rep = await buildReport(env, dayOf());
  await env.DB.prepare('INSERT OR REPLACE INTO reports (day,markdown,json,created_at) VALUES (?,?,?,?)')
    .bind(rep.day, rep.markdown, JSON.stringify(rep.data), new Date().toISOString())
    .run();
  await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
    .bind(
      new Date().toISOString(),
      dayOf(),
      'cycle_evening',
      null,
      LEVEL.LOGGED,
      JSON.stringify({ send, payments_checked: pay }),
    )
    .run();
  if (env.OWNER_EMAIL && env.RESEND_API_KEY && env.SENDER_FROM) {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.SENDER_FROM,
        to: [env.OWNER_EMAIL],
        subject: `PlayBeat daily sales report ${rep.day}`,
        text: rep.markdown,
      }),
    }).catch(() => {});
  }
  return rep;
}

export async function buildReport(env: Env, day: string) {
  const q = (sql: string, ...b: any[]) => scalar(env, sql, ...b);
  const month = day.slice(0, 7);
  const salesTarget = num(env.DAILY_SALES_TARGET, 3),
    revTarget = num(env.DAILY_REVENUE_TARGET, 5000);
  const cap = num(env.DAILY_OUTREACH_CAP, 40),
    leadTarget = num(env.DAILY_NEW_LEADS_TARGET, 10);

  const newLeads = await q('SELECT COUNT(*) n FROM leads WHERE substr(created_at,1,10)=?', day);
  const newLeadsEvid = await q(
    "SELECT COUNT(*) n FROM leads WHERE substr(created_at,1,10)=? AND source_urls LIKE 'http%'",
    day,
  );
  const totalLeads = await q('SELECT COUNT(*) n FROM leads');
  const qualified = await q("SELECT COUNT(*) n FROM leads WHERE score>=60 AND stage NOT IN ('Archive')");
  const priority = await q('SELECT COUNT(*) n FROM leads WHERE score>=80');
  const nurture = await q('SELECT COUNT(*) n FROM leads WHERE score BETWEEN 40 AND 59');
  const pipelineValue = await q(
    "SELECT COALESCE(SUM(expected_value),0) n FROM leads WHERE score>=60 AND stage!='Archive'",
  );
  const drafted = await q('SELECT COUNT(*) n FROM outreach WHERE substr(created_at,1,10)=?', day);
  const approved = await q('SELECT COUNT(*) n FROM outreach WHERE substr(approved_at,1,10)=?', day);
  const pendingApproval = await q("SELECT COUNT(*) n FROM outreach WHERE status='draft'");
  const sent3 = await q(
    "SELECT COUNT(*) n FROM outreach WHERE status='sent' AND substr(sent_at,1,10)=? AND confirm_level=3",
    day,
  );
  const sent2 = await q(
    "SELECT COUNT(*) n FROM outreach WHERE status='sent' AND substr(sent_at,1,10)=? AND confirm_level=2",
    day,
  );
  const replies = await q('SELECT COUNT(*) n FROM replies WHERE substr(received_at,1,10)=?', day);
  const repliesHandled = await q(
    'SELECT COUNT(*) n FROM replies WHERE substr(received_at,1,10)=? AND handled=1',
    day,
  );
  const interested = await q(
    "SELECT COUNT(*) n FROM replies WHERE substr(received_at,1,10)=? AND interest='interested'",
    day,
  );
  const demos = await q(
    "SELECT COUNT(*) n FROM leads WHERE stage IN ('Demonstration scheduled','Demo completed')",
  );
  const proposals = await q(
    "SELECT COUNT(*) n FROM quotes WHERE status IN ('sent','accepted') AND substr(sent_at,1,10)=?",
    day,
  );
  const negotiating = await q("SELECT COUNT(*) n FROM leads WHERE stage='Negotiation'");
  const salesToday = await q('SELECT COUNT(*) n FROM sales WHERE substr(registered_at,1,10)=?', day);
  const revToday = await q(
    'SELECT COALESCE(SUM(amount),0) n FROM sales WHERE substr(registered_at,1,10)=?',
    day,
  );
  const salesMtd = await q('SELECT COUNT(*) n FROM sales WHERE substr(registered_at,1,7)=?', month);
  const revMtd = await q(
    'SELECT COALESCE(SUM(amount),0) n FROM sales WHERE substr(registered_at,1,7)=?',
    month,
  );
  const pendingPay = await q("SELECT COUNT(*) n FROM payments WHERE status='pending'");
  const openQuotes = await q("SELECT COUNT(*) n FROM quotes WHERE status IN ('issued','sent')");
  const invoicedOpen = await q(
    "SELECT COALESCE(SUM(q.price),0) n FROM quotes q WHERE q.status IN ('issued','sent') AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.quote_id=q.id AND p.status IN ('pending','verified'))",
  );
  const pendingPayVal = await q(
    "SELECT COALESCE(SUM(amount_expected),0) n FROM payments WHERE status='pending'",
  );
  const rejectedPay = await q(
    "SELECT COUNT(*) n FROM payments WHERE status='rejected' AND substr(created_at,1,10)=?",
    day,
  );
  const pendingDeliv = await q("SELECT COUNT(*) n FROM sales WHERE delivery_status!='delivered'");
  const delivered = await q('SELECT COUNT(*) n FROM sales WHERE substr(delivered_at,1,10)=?', day);
  const siteOk = await q(
    "SELECT COUNT(*) n FROM events WHERE day=? AND type='site_check' AND confirm_level=3 AND detail='HTTP 200'",
    day,
  );
  const needsResearch = await env.DB.prepare(
    'SELECT id,business FROM leads WHERE score>=60 AND do_not_contact=0 AND (observation IS NULL OR length(observation)<20) LIMIT 20',
  ).all<any>();
  const unverifiedObs = await q(
    "SELECT COUNT(*) n FROM leads WHERE observation_verified=0 AND observation IS NOT NULL AND length(observation)>=20 AND id NOT IN (SELECT lead_id FROM outreach WHERE status='sent')",
  );
  const unevidenced = await q('SELECT COUNT(*) n FROM leads WHERE score>=60 AND score_detail IS NULL');
  const txs = await env.DB.prepare(
    'SELECT s.txid, s.amount, s.sku, s.registered_at FROM sales s WHERE substr(s.registered_at,1,10)=?',
  )
    .bind(day)
    .all<any>();
  const sold = await env.DB.prepare(
    'SELECT sku, COUNT(*) c, SUM(amount) a FROM sales WHERE substr(registered_at,1,10)=? GROUP BY sku',
  )
    .bind(day)
    .all<any>();
  const queueDue = await q(
    "SELECT COUNT(*) n FROM leads WHERE score>=60 AND do_not_contact=0 AND observation IS NOT NULL AND length(observation)>=20 AND id NOT IN (SELECT lead_id FROM outreach WHERE kind='first')",
  );

  const tasks: Task[] = [
    {
      block: 'Morning',
      key: 'catalog_live',
      title: 'Storefront availability check',
      target: 1,
      actual: siteOk ? 1 : 0,
      level: siteOk ? 3 : 0,
      note: siteOk ? 'HTTP 200 recorded by cron' : 'no HTTP 200 check recorded today',
    },
    {
      block: 'Morning',
      key: 'queue_built',
      title: 'Outreach drafts prepared from Qualified queue',
      target: Math.min(cap, queueDue + drafted),
      actual: drafted,
      level: 1,
    },
    {
      block: 'Midday',
      key: 'new_leads',
      title: 'New researched leads added (with source URL)',
      target: leadTarget,
      actual: newLeadsEvid,
      level: newLeads ? 1 : 0,
      note:
        newLeads > newLeadsEvid
          ? `${newLeads - newLeadsEvid} added without source URL (not counted)`
          : undefined,
    },
    {
      block: 'Midday',
      key: 'drafts_approved',
      title: 'Drafts approved by owner',
      target: Math.min(cap, pendingApproval + approved),
      actual: approved,
      level: 2,
    },
    {
      block: 'Midday',
      key: 'outreach_sent',
      title: 'Outreach sent (provider-verified = C3, owner-marked = C2)',
      target: Math.min(cap, approved + sent3 + sent2),
      actual: sent3 + sent2,
      level: sent3 ? 3 : sent2 ? 2 : 0,
      note: `${sent3} provider-verified · ${sent2} owner-marked`,
    },
    {
      block: 'Afternoon',
      key: 'replies_handled',
      title: 'Replies answered/triaged (SLA 4h)',
      target: replies,
      actual: repliesHandled,
      level: 2,
    },
    {
      block: 'Afternoon',
      key: 'proposals',
      title: 'Quotations sent (floors + discount limits enforced)',
      target: interested,
      actual: proposals,
      level: 2,
    },
    {
      block: 'Evening',
      key: 'payments_checked',
      title: 'Pending USDT payments resolved on-chain',
      target: pendingPay + salesToday + rejectedPay,
      actual: salesToday + rejectedPay,
      level: 3,
    },
    {
      block: 'Evening',
      key: 'report',
      title: 'Daily report generated from CRM state',
      target: 1,
      actual: 1,
      level: 1,
    },
  ];
  const targets = [
    { name: 'Confirmed sales today', target: salesTarget, actual: salesToday, unit: 'sales', level: 3 },
    { name: 'Verified revenue today', target: revTarget, actual: revToday, unit: 'USDT', level: 3 },
    {
      name: 'Month-to-date revenue',
      target: num(env.MONTHLY_REVENUE_TARGET, 150000),
      actual: revMtd,
      unit: 'USDT',
      level: 3,
    },
    {
      name: 'Month-to-date transactions',
      target: num(env.MONTHLY_TX_TARGET, 90),
      actual: salesMtd,
      unit: 'tx',
      level: 3,
    },
  ];
  const taskScore = Math.round(tasks.reduce((a, t) => a + pct(t.actual, t.target), 0) / tasks.length);
  const bar = (p: number) => '█'.repeat(Math.round(p / 10)) + '░'.repeat(10 - Math.round(p / 10));
  const T = (t: Task) =>
    `| ${t.block} | ${t.title} | ${t.actual}/${t.target} | ${pct(t.actual, t.target)}% | ${lv(t.level)} |${t.note ? ' ' + t.note : ''}`;
  const md = `# PLAYBEAT DIGITAL — DAILY SALES REPORT
**Date:** ${day} · generated by the sales-agent Worker from live CRM state · confirm levels: C0 claimed · C1 logged · C2 owner-confirmed · C3 externally verified

## Target completion (verified level only)
| Target | Actual | Goal | Completion |
|---|---|---|---|
${targets.map((t) => `| ${t.name} | ${t.actual}${t.unit === 'USDT' ? ' USDT' : ''} | ${t.target} | ${bar(pct(t.actual, t.target))} ${pct(t.actual, t.target)}% (${lv(t.level)}) |`).join('\n')}

**Daily task completion: ${taskScore}%** ${bar(taskScore)}

| Block | Task | Done/Goal | % | Confirm level | Note |
|---|---|---|---|---|---|
${tasks.map(T).join('\n')}

## Daily report (20 fields)
| # | Field | Value | Confirm |
|---|---|---|---|
| 1 | Assets audited | Baseline $58,450 estimate (catalog) · storefront ${siteOk ? 'HTTP 200 verified today' : 'NOT verified today'} | ${siteOk ? 'C3' : 'C0'} |
| 2 | Products cataloged | ${getCatalog().length} SKUs in agent catalog (floors + discount limits enforced in code) | C1 |
| 3 | New buyers identified | ${newLeads} added today (${newLeadsEvid} with source URL) · CRM total ${totalLeads} | C1 |
| 4 | Qualified leads (≥60) | ${qualified} · Priority 80+: ${priority} · Nurture: ${nurture} · pipeline value $${pipelineValue.toFixed(0)} (expected, not revenue) | C1 |
| 5 | Outreach sent | ${sent3 + sent2} (${sent3} provider-verified, ${sent2} owner-marked) · drafts awaiting approval: ${pendingApproval} | C${sent3 ? 3 : sent2 ? 2 : 1} |
| 6 | Responses received | ${replies} (${interested} interested, ${repliesHandled} handled) | C2 |
| 7 | Demonstrations | ${demos} in pipeline | C1 |
| 8 | Proposals submitted | ${proposals} | C2 |
| 9 | Negotiations active | ${negotiating} | C1 |
| 10 | Confirmed sales | **${salesToday}** (MTD ${salesMtd}) | C3 |
| 11 | USDT received | **$${revToday.toFixed(2)}** · MTD $${revMtd.toFixed(2)} · invoiced-open $${invoicedOpen.toFixed(2)} · pending-on-chain $${pendingPayVal.toFixed(2)} | C3 |
| 12 | Transaction hashes | ${txs.results.length ? txs.results.map((x: any) => `\`${x.txid}\` ($${x.amount})`).join('; ') : 'none'} | ${txs.results.length ? 'C3' : '—'} |
| 13 | Products sold | ${sold.results.length ? sold.results.map((x: any) => `${x.sku} ×${x.c} ($${x.a})`).join(', ') : 'none'} | C3 |
| 14 | Customers onboarded | ${salesToday} | C3 |
| 15 | Solutions delivered | ${delivered} | C2 |
| 16 | Outstanding payments | ${pendingPay} awaiting finality ($${pendingPayVal.toFixed(2)}); not counted as revenue | C1 |
| 17 | Pending deliveries | ${pendingDeliv} | C1 |
| 18 | Lost opportunities | ${await q("SELECT COUNT(*) n FROM leads WHERE stage='Archive'")} archived · ${rejectedPay} payment(s) rejected today | C1 |
| 19 | Problems | ${
    [
      !siteOk ? 'storefront HTTP 200 not recorded today' : '',
      needsResearch.results.length
        ? `${needsResearch.results.length} qualified lead(s) lack a verified observation — cannot draft (${needsResearch.results.map((x: any) => x.business).join(', ')})`
        : '',
      unevidenced
        ? `${unevidenced} qualified score(s) have no evidence breakdown — re-score via POST /api/leads/:id/score`
        : '',
      unverifiedObs
        ? `${unverifiedObs} lead observation(s) not owner-verified — spot-check before approving`
        : '',
      env.SENDER_CHANNEL !== 'resend'
        ? 'no automated sender channel — approved drafts need manual sending + /mark-sent'
        : '',
      rejectedPay ? `${rejectedPay} payment(s) rejected (wrong amount/token/recipient)` : '',
    ]
      .filter(Boolean)
      .join(' · ') || 'none'
  } | C1 |
| 20 | Tomorrow's priorities | ${
    [
      pendingApproval ? `approve ${pendingApproval} pending draft(s)` : '',
      queueDue ? `${queueDue} qualified lead(s) ready to draft` : '',
      newLeadsEvid < leadTarget ? `research ${leadTarget - newLeadsEvid} more leads with source URLs` : '',
      pendingPay ? `watch ${pendingPay} payment(s) for finality` : '',
    ]
      .filter(Boolean)
      .join(' · ') || 'maintain cadence'
  } | — |

**Targets: ${salesTarget} sales / $${revTarget} — ACTUAL: ${salesToday} sales / $${revToday.toFixed(2)} verified. GAP: ${Math.max(0, salesTarget - salesToday)} sale(s) / $${Math.max(0, revTarget - revToday).toFixed(2)}.**

*Revenue truth: only explorer-verified (C3) USDT counts. Received $${revToday.toFixed(2)} · invoiced-open $${invoicedOpen.toFixed(2)} · pending $${pendingPayVal.toFixed(2)}.*
`;
  return {
    day,
    markdown: md,
    data: {
      day,
      taskScore,
      tasks,
      targets,
      metrics: {
        leadsTotal: totalLeads,
        newLeads,
        openQuotes,
        pendingPayments: pendingPay,
        pendingApprovals: pendingApproval,
        providerVerifiedOutreach: sent3,
        ownerMarkedOutreach: sent2,
        replies,
        delivered,
        confirmedSalesToday: salesToday,
        verifiedRevenueUsdt: revToday,
      },
    },
  };
}
