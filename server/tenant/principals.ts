import { issueAdminBearer } from '../auth/bearer.ts';
import type { RelationalDb } from '../db/relational.ts';
import { type Role } from './roles.ts';
import { recordAudit } from './audit.ts';

import { id, hash } from './identityKeys.ts';
export async function createPrincipal(
  db: RelationalDb,
  input: { userId: string; label?: string; token?: string; expiresAt?: string | null },
): Promise<{ principalId: string; token: string }> {
  if (input.token !== undefined && !input.token.trim()) throw new Error('Empty principal credential.');
  const token = input.token ?? issueAdminBearer();
  const principalId = id('prn');
  await db
    .prepare(
      `INSERT INTO auth_principals (id, user_id, label, credential_hash, created_at, expires_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .bind(
      principalId,
      input.userId,
      input.label?.slice(0, 120) ?? null,
      hash(token),
      new Date().toISOString(),
      input.expiresAt ?? null,
    )
    .run();
  return { principalId, token };
}

export interface PrincipalMatch {
  userId: string;
  principalId: string;
}

export async function findPrincipal(db: RelationalDb, bearer: string): Promise<PrincipalMatch | null> {
  if (!bearer?.trim()) return null;
  const row = (
    await db
      .prepare('SELECT * FROM auth_principals WHERE credential_hash = ?')
      .bind(hash(bearer))
      .all<{ user_id: string; id: string; expires_at: string | null; revoked_at: string | null }>()
  ).results[0];
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= new Date().toISOString()) return null;
  await db
    .prepare('UPDATE auth_principals SET last_used_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.id)
    .run();
  return { userId: row.user_id, principalId: row.id };
}

export async function revokePrincipal(
  db: RelationalDb,
  orgId: string,
  principalId: string,
  actor: { id: string; role: Role },
): Promise<boolean> {
  const row = (
    await db
      .prepare(
        'SELECT p.id FROM auth_principals p JOIN org_members m ON m.user_id = p.user_id WHERE p.id = ? AND m.org_id = ?',
      )
      .bind(principalId, orgId)
      .all<{ id: string }>()
  ).results[0];
  if (!row) return false;
  await db
    .prepare('UPDATE auth_principals SET revoked_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), principalId)
    .run();
  await recordAudit(db, {
    orgId,
    actorId: actor.id,
    actorRole: actor.role,
    action: 'principal.revoked',
    targetType: 'principal',
    targetId: principalId,
    outcome: 'success',
  });
  return true;
}
