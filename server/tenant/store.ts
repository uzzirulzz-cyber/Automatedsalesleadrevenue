// server/tenant/store.ts — tenant-scoped application state access.
//
// Every read and write is keyed by org_id in the WHERE clause, so a request cannot
// reach another organization's rows even if a route forgets to check membership.

import { createDefaultState, isEcosystemState } from '../db.ts';
import type { EcosystemState } from '../../src/types.ts';
import type { RelationalDb } from '../db/relational.ts';

export interface TenantStateRow {
  org_id: string;
  state_json: string;
  version: number;
  updated_at: string;
}

export async function tenantStateExists(db: RelationalDb, orgId: string): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS found FROM tenant_states WHERE org_id = ?')
    .bind(orgId)
    .first<{ found: number }>();
  return Boolean(row);
}

/** Creates the tenant document if absent, optionally adopting a legacy workspace document. */
export async function ensureTenantState(
  db: RelationalDb,
  orgId: string,
  seedJson?: string,
): Promise<{ created: boolean; version: number }> {
  const existing = await db
    .prepare('SELECT version FROM tenant_states WHERE org_id = ?')
    .bind(orgId)
    .first<{ version: number }>();
  if (existing) return { created: false, version: Number(existing.version) };

  let payload: EcosystemState = createDefaultState();
  if (seedJson) {
    try {
      const parsed: unknown = JSON.parse(seedJson);
      if (isEcosystemState(parsed)) payload = parsed;
    } catch {
      // A corrupt legacy document must not block tenant creation; start clean instead.
    }
  }
  const ts = new Date().toISOString();
  const insert = await db
    .prepare(
      'INSERT INTO tenant_states (org_id, state_json, version, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT(org_id) DO NOTHING',
    )
    .bind(orgId, JSON.stringify(payload), ts)
    .run();
  if (insert.meta.changes === 1) return { created: true, version: 1 };
  // Another request initialized this workspace after the first read.
  const current = await tenantStateMeta(db, orgId);
  if (!current) throw new Error('Tenant state could not be initialized.');
  return { created: false, version: current.version };
}

export async function loadTenantStateSnapshot(
  db: RelationalDb,
  orgId: string,
): Promise<{ state: EcosystemState; version: number }> {
  let row = await db
    .prepare('SELECT state_json, version FROM tenant_states WHERE org_id = ?')
    .bind(orgId)
    .first<TenantStateRow>();
  if (!row) {
    await ensureTenantState(db, orgId);
    row = await db
      .prepare('SELECT state_json, version FROM tenant_states WHERE org_id = ?')
      .bind(orgId)
      .first<TenantStateRow>();
    if (!row) throw new Error('Tenant state could not be loaded.');
  }
  const parsed: unknown = JSON.parse(row.state_json);
  if (!isEcosystemState(parsed)) {
    throw new Error(`Stored state for organization ${orgId} does not match the workspace structure.`);
  }
  return { state: parsed, version: Number(row.version) };
}

export async function loadTenantState(db: RelationalDb, orgId: string): Promise<EcosystemState> {
  return (await loadTenantStateSnapshot(db, orgId)).state;
}

/** Optimistic write for reconciliation; never overwrite a newer tenant state. */
export async function saveTenantStateIfVersion(
  db: RelationalDb,
  orgId: string,
  state: EcosystemState,
  version: number,
): Promise<boolean> {
  if (!isEcosystemState(state)) throw new Error('Refusing to persist a malformed workspace state document.');
  const result = await db
    .prepare(
      'UPDATE tenant_states SET state_json = ?, version = version + 1, updated_at = ? WHERE org_id = ? AND version = ?',
    )
    .bind(JSON.stringify(state), new Date().toISOString(), orgId, version)
    .run();
  return result.success && result.meta.changes === 1;
}

export async function saveTenantState(
  db: RelationalDb,
  orgId: string,
  state: EcosystemState,
): Promise<number> {
  if (!isEcosystemState(state)) throw new Error('Refusing to persist a malformed workspace state document.');
  const current = await db
    .prepare('SELECT version FROM tenant_states WHERE org_id = ?')
    .bind(orgId)
    .first<{ version: number }>();
  const version = Number(current?.version ?? 0) + 1;
  const ts = new Date().toISOString();
  if (current) {
    await db
      .prepare('UPDATE tenant_states SET state_json = ?, version = ?, updated_at = ? WHERE org_id = ?')
      .bind(JSON.stringify(state), version, ts, orgId)
      .run();
    return version;
  }
  await db
    .prepare('INSERT INTO tenant_states (org_id, state_json, version, updated_at) VALUES (?, ?, ?, ?)')
    .bind(orgId, JSON.stringify(state), version, ts)
    .run();
  return version;
}

export async function tenantStateMeta(
  db: RelationalDb,
  orgId: string,
): Promise<{ version: number; updatedAt: string } | null> {
  const row = await db
    .prepare('SELECT version, updated_at FROM tenant_states WHERE org_id = ?')
    .bind(orgId)
    .first<{ version: number; updated_at: string }>();
  return row ? { version: Number(row.version), updatedAt: row.updated_at } : null;
}
