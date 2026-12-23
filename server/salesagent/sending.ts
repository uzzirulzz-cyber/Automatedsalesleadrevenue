// server/salesagent/sending.ts — approved outreach dispatch and mark-sent
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { dayOf, log, num, nowIso, scalar } from './queue.ts';
import { LEVEL } from './scoring.ts';

export async function sendApproved(env: Env) {
  const res = { sent: 0, failed: 0, manual_pending: 0, reason: '' };
  const cap = num(env.DAILY_OUTREACH_CAP, 40);
  const sentToday = await scalar(
    env,
    "SELECT COUNT(*) n FROM outreach WHERE status='sent' AND substr(sent_at,1,10)=?",
    dayOf(),
  );
  const rows = await env.DB.prepare(
    `SELECT o.*, l.email, l.do_not_contact FROM outreach o JOIN leads l ON l.id=o.lead_id WHERE o.status='approved' ORDER BY o.approved_at LIMIT ?`,
  )
    .bind(Math.max(0, cap - sentToday))
    .all<any>();
  if (env.SENDER_CHANNEL !== 'resend' || !env.RESEND_API_KEY || !env.SENDER_FROM) {
    res.manual_pending = rows.results.length;
    res.reason =
      'no sender channel configured — owner sends approved drafts manually then POST /api/outreach/:id/mark-sent';
    return res;
  }
  for (const o of rows.results) {
    if (o.do_not_contact || !o.email) {
      await env.DB.prepare("UPDATE outreach SET status='failed', error=? WHERE id=?")
        .bind(o.do_not_contact ? 'do_not_contact' : 'no email on lead', o.id)
        .run();
      res.failed++;
      continue;
    }
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.SENDER_FROM, to: [o.email], subject: o.subject, text: o.body }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || !j.id) throw new Error(`provider ${r.status}: ${JSON.stringify(j).slice(0, 200)}`);
      await markSent(env, o.id, LEVEL.VERIFIED, j.id);
      res.sent++;
    } catch (e: any) {
      await env.DB.prepare("UPDATE outreach SET status='failed', error=? WHERE id=?")
        .bind(String(e.message || e), o.id)
        .run();
      res.failed++;
    }
  }
  return res;
}

export async function markSent(env: Env, outreachId: string, level: number, ref: string | null) {
  const o = await env.DB.prepare('SELECT * FROM outreach WHERE id=?').bind(outreachId).first<any>();
  if (!o) return false;
  const t = nowIso();
  await env.DB.prepare(
    "UPDATE outreach SET status='sent', sent_at=?, confirm_level=?, provider_ref=? WHERE id=?",
  )
    .bind(t, level, ref, outreachId)
    .run();
  if (o.kind === 'first')
    await env.DB.prepare(
      "UPDATE leads SET stage='Contacted', last_contacted=? WHERE id=? AND stage IN ('Researched','Qualified','Priority','New prospect')",
    )
      .bind(t, o.lead_id)
      .run();
  else await env.DB.prepare('UPDATE leads SET last_contacted=? WHERE id=?').bind(t, o.lead_id).run();
  await log(env, 'outreach_sent', outreachId, level, { lead: o.lead_id, kind: o.kind, provider_ref: ref });
  return true;
}
