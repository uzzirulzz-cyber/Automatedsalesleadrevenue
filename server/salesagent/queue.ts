// server/salesagent/queue.ts — outreach queue building
// Extracted from server/salesagent.ts (Phase 1: module separation)

import type { Env } from './types.ts';
import { buildDraft } from './drafts.ts';
import { LEVEL } from './scoring.ts';

export const num = (v: string | undefined, d: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && v !== undefined && v !== '' ? n : d;
};

export const dayOf = (d = new Date()): string => d.toISOString().slice(0, 10);

export const nowIso = (): string => new Date().toISOString();

export const uid = (p: string): string => `${p}-${crypto.randomUUID().slice(0, 8)}`;

export async function buildQueue(env: Env) {
  const cap = num(env.DAILY_OUTREACH_CAP, 40);
  const day = dayOf();
  const already = await scalar(env, 'SELECT COUNT(*) n FROM outreach WHERE substr(created_at,1,10)=?', day);
  let room = Math.max(0, cap - already);
  const out = { drafted: 0, skipped: [] as any[] };
  const leads = await env.DB.prepare(
    `SELECT * FROM leads WHERE score>=60 AND do_not_contact=0 AND stage IN ('Qualified','Priority','Researched')
     AND id NOT IN (SELECT lead_id FROM outreach WHERE kind='first') ORDER BY score DESC LIMIT ?`,
  )
    .bind(room)
    .all<any>();
  for (const l of leads.results) {
    if (room <= 0) break;
    const d: any = buildDraft(env, l, 'first');
    if (d.error) {
      out.skipped.push({ lead: l.id, reason: d.error });
      continue;
    }
    await env.DB.prepare(
      'INSERT INTO outreach (id,lead_id,kind,channel,subject,body,status,created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
      .bind(uid('OUT'), l.id, 'first', l.email ? 'email' : 'manual', d.subject, d.body, 'draft', nowIso())
      .run();
    out.drafted++;
    room--;
  }
  // follow-ups: day 4 (fu1) and day 10 (fu2) after first send
  const due = await env.DB.prepare(
    `SELECT l.*, (SELECT MIN(sent_at) FROM outreach o WHERE o.lead_id=l.id AND o.kind='first' AND o.status='sent') first_sent,
            (SELECT COUNT(*) FROM outreach o WHERE o.lead_id=l.id AND o.kind='fu1') has_fu1,
            (SELECT COUNT(*) FROM outreach o WHERE o.lead_id=l.id AND o.kind='fu2') has_fu2
     FROM leads l WHERE l.stage='Contacted' AND l.do_not_contact=0 AND l.last_replied IS NULL`,
  ).all<any>();
  for (const l of due.results) {
    if (!l.first_sent) continue;
    const age = (Date.now() - new Date(l.first_sent).getTime()) / 86400000;
    const kind = !l.has_fu1 && age >= 4 ? 'fu1' : l.has_fu1 && !l.has_fu2 && age >= 10 ? 'fu2' : null;
    if (!kind) continue;
    const d: any = buildDraft(env, l, kind as any);
    if (d.error) continue;
    await env.DB.prepare(
      'INSERT INTO outreach (id,lead_id,kind,channel,subject,body,status,created_at) VALUES (?,?,?,?,?,?,?,?)',
    )
      .bind(uid('OUT'), l.id, kind, l.email ? 'email' : 'manual', d.subject, d.body, 'draft', nowIso())
      .run();
    out.drafted++;
  }
  await log(env, 'queue_built', null, LEVEL.LOGGED, out);
  return out;
}

export async function log(env: Env, type: string, ref: string | null, level: number, detail: unknown) {
  await env.DB.prepare('INSERT INTO events (ts,day,type,ref,confirm_level,detail) VALUES (?,?,?,?,?,?)')
    .bind(nowIso(), dayOf(), type, ref, level, typeof detail === 'string' ? detail : JSON.stringify(detail))
    .run();
}

export async function scalar(env: Env, sql: string, ...b: any[]): Promise<number> {
  const r = await env.DB.prepare(sql)
    .bind(...b)
    .first<{ n: number }>();
  return Number(r?.n ?? 0);
}
