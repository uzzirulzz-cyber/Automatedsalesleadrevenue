// server/tenant/audit.ts — durable audit trail for authorization-relevant actions.

import type { RelationalDb } from '../db/relational.ts';
import type { Role } from './roles.ts';

export interface AuditInput {
  orgId?: string | null;
  actorId?: string | null;
  actorRole?: Role | null;
  action: string;
  targetType?: string;
  targetId?: string | number | null;
  outcome: 'success' | 'denied' | 'failed';
  detail?: Record<string, unknown> | string;
}

/** Detail values are stringified without credential material; ids and counts only. */
function serializeDetail(detail: AuditInput['detail']): string | null {
  if (detail === undefined || detail === null) return null;
  if (typeof detail === 'string') return detail.slice(0, 500);
  const SAFE_KEYS =
    /^(org|actor|role|user|member|invitation|export|rows|count|record|deal|quote|payment|lead|job|target|reason|outcome|action|path|status|attempts|permission|currency|amount|id)$/i;
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(detail)) {
    if (!SAFE_KEYS.test(key)) continue;
    if (typeof value === 'object' && value !== null) continue;
    filtered[key] = value;
  }
  return JSON.stringify(Object.keys(filtered).length ? filtered : { keys: Object.keys(detail).length });
}

export async function recordAudit(db: RelationalDb, input: AuditInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO audit_events (org_id, actor_id, actor_role, action, target_type, target_id, outcome, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.orgId ?? null,
      input.actorId ?? null,
      input.actorRole ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId === undefined || input.targetId === null ? null : String(input.targetId),
      input.outcome,
      serializeDetail(input.detail),
      new Date().toISOString(),
    )
    .run();
}

export interface AuditRow {
  id: number;
  org_id: string | null;
  actor_id: string | null;
  actor_role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  outcome: string;
  detail: string | null;
  created_at: string;
}

export async function listAudit(
  db: RelationalDb,
  orgId: string,
  options: { limit?: number; action?: string; from?: string } = {},
): Promise<AuditRow[]> {
  const limit = Math.max(1, Math.min(500, options.limit ?? 100));
  const params: unknown[] = [orgId];
  let sql = 'SELECT * FROM audit_events WHERE org_id = ?';
  if (options.action) {
    sql += ' AND action = ?';
    params.push(options.action);
  }
  if (options.from) {
    sql += ' AND created_at >= ?';
    params.push(options.from);
  }
  sql += ' ORDER BY id DESC LIMIT ?';
  params.push(limit);
  const { results } = await db
    .prepare(sql)
    .bind(...params)
    .all<AuditRow>();
  return results;
}

/**
 * Audit is best-effort only in one situation: when the control-plane tables themselves are
 * absent, the authorization decision must still be returned instead of a raw SQL error.
 */
export async function recordAuditSafe(db: RelationalDb, input: AuditInput): Promise<void> {
  try {
    await recordAudit(db, input);
  } catch (error) {
    if (!/no such table/i.test((error as Error).message)) throw error;
  }
}
