// server/db/domain.ts — multi-domain CRM integration (D1-backed domain registry and events)
// Extracted from server/db.ts (Phase 1: module separation)

// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="../cloudflare-runtime.d.ts" />
import crypto from 'node:crypto';
import type {
  CrmDomainIntegration,
  CrmIntegrationEvent,
  CrmIntegrationFailure,
  DomainEventType,
  DomainHealthStatus,
} from '../../src/types.ts';

const DOMAIN_TABLE_SQL = [
  `CREATE TABLE IF NOT EXISTS crm_domain_integrations (
    id TEXT PRIMARY KEY,
    source_id TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    business_identity TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    permitted_event_types TEXT NOT NULL DEFAULT '[]',
    secret_hash TEXT,
    health_status TEXT NOT NULL DEFAULT 'pending',
    last_successful_event TEXT,
    lead_count INTEGER NOT NULL DEFAULT 0,
    customer_count INTEGER NOT NULL DEFAULT 0,
    order_count INTEGER NOT NULL DEFAULT 0,
    attributed_revenue REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_domain_integrations_source ON crm_domain_integrations(source_id)`,
  `CREATE INDEX IF NOT EXISTS idx_domain_integrations_health ON crm_domain_integrations(health_status)`,
  `CREATE TABLE IF NOT EXISTS crm_integration_events (
    id TEXT PRIMARY KEY,
    event_id TEXT UNIQUE NOT NULL,
    event_type TEXT NOT NULL,
    source_domain TEXT NOT NULL,
    source_site TEXT,
    occurred_at TEXT NOT NULL,
    customer_id TEXT,
    lead_id TEXT,
    payload TEXT NOT NULL,
    received_at TEXT NOT NULL,
    processed INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_integration_events_source ON crm_integration_events(source_domain, received_at)`,
  `CREATE INDEX IF NOT EXISTS idx_integration_events_type ON crm_integration_events(event_type)`,
  `CREATE TABLE IF NOT EXISTS crm_integration_failures (
    id TEXT PRIMARY KEY,
    event_id TEXT,
    source_domain TEXT NOT NULL,
    event_type TEXT,
    error TEXT NOT NULL,
    received_at TEXT NOT NULL,
    retried INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_integration_failures_source ON crm_integration_failures(source_domain, received_at)`,
];

export async function initDomainIntegrationTables(db: D1DatabaseLike): Promise<void> {
  for (const sql of DOMAIN_TABLE_SQL) {
    await db.prepare(sql).run();
  }
}

function domainRowToIntegration(row: Record<string, unknown>): CrmDomainIntegration {
  return {
    id: String(row.id),
    source_id: String(row.source_id),
    name: String(row.name),
    business_identity: row.business_identity ? String(row.business_identity) : undefined,
    active: Boolean(row.active),
    permitted_event_types: (() => {
      try {
        const parsed = JSON.parse(String(row.permitted_event_types || '[]'));
        return Array.isArray(parsed) ? (parsed as DomainEventType[]) : [];
      } catch {
        return [];
      }
    })(),
    secret_hash: row.secret_hash ? String(row.secret_hash) : undefined,
    health_status: (row.health_status as DomainHealthStatus) || 'pending',
    last_successful_event: row.last_successful_event ? String(row.last_successful_event) : undefined,
    lead_count: Number(row.lead_count || 0),
    customer_count: Number(row.customer_count || 0),
    order_count: Number(row.order_count || 0),
    attributed_revenue: Number(row.attributed_revenue || 0),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

export async function getDomainIntegrations(db: D1DatabaseLike): Promise<CrmDomainIntegration[]> {
  const { results } = await db
    .prepare('SELECT * FROM crm_domain_integrations ORDER BY name ASC')
    .all<Record<string, unknown>>();
  return (results || []).map(domainRowToIntegration);
}

export async function getDomainIntegration(
  db: D1DatabaseLike,
  sourceId: string,
): Promise<CrmDomainIntegration | null> {
  const row = await db
    .prepare('SELECT * FROM crm_domain_integrations WHERE source_id = ?')
    .bind(sourceId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return domainRowToIntegration(row);
}

export async function createDomainIntegration(
  db: D1DatabaseLike,
  input: {
    source_id: string;
    name: string;
    business_identity?: string;
    active?: boolean;
    permitted_event_types?: DomainEventType[];
    secret?: string;
  },
): Promise<CrmDomainIntegration> {
  const now = new Date().toISOString();
  const id = `DOM-${crypto.randomUUID().slice(0, 8)}`;
  const secretHash = input.secret
    ? crypto.createHash('sha256').update(input.secret).digest('hex')
    : undefined;

  await db
    .prepare(
      `INSERT INTO crm_domain_integrations
        (id, source_id, name, business_identity, active, permitted_event_types,
         secret_hash, health_status, last_successful_event, lead_count,
         customer_count, order_count, attributed_revenue, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      id,
      input.source_id,
      input.name,
      input.business_identity ?? null,
      (input.active ?? true) ? 1 : 0,
      JSON.stringify(input.permitted_event_types ?? []),
      secretHash ?? null,
      'pending',
      null,
      0,
      0,
      0,
      0,
      now,
      now,
    )
    .run();

  const created = await getDomainIntegration(db, input.source_id);
  if (!created) throw new Error('Failed to create domain integration.');
  return created;
}

export async function updateDomainIntegration(
  db: D1DatabaseLike,
  id: string,
  patch: {
    name?: string;
    business_identity?: string;
    active?: boolean;
    permitted_event_types?: DomainEventType[];
    secret?: string;
    health_status?: DomainHealthStatus;
    last_successful_event?: string;
    lead_count?: number;
    customer_count?: number;
    order_count?: number;
    attributed_revenue?: number;
  },
): Promise<CrmDomainIntegration | null> {
  const now = new Date().toISOString();
  const updates: string[] = [];
  const values: unknown[] = [];

  if (patch.name !== undefined) {
    updates.push('name = ?');
    values.push(patch.name);
  }
  if (patch.business_identity !== undefined) {
    updates.push('business_identity = ?');
    values.push(patch.business_identity);
  }
  if (patch.active !== undefined) {
    updates.push('active = ?');
    values.push(patch.active ? 1 : 0);
  }
  if (patch.permitted_event_types !== undefined) {
    updates.push('permitted_event_types = ?');
    values.push(JSON.stringify(patch.permitted_event_types));
  }
  if (patch.secret !== undefined) {
    updates.push('secret_hash = ?');
    values.push(crypto.createHash('sha256').update(patch.secret).digest('hex'));
  }
  if (patch.health_status !== undefined) {
    updates.push('health_status = ?');
    values.push(patch.health_status);
  }
  if (patch.last_successful_event !== undefined) {
    updates.push('last_successful_event = ?');
    values.push(patch.last_successful_event);
  }
  if (patch.lead_count !== undefined) {
    updates.push('lead_count = ?');
    values.push(patch.lead_count);
  }
  if (patch.customer_count !== undefined) {
    updates.push('customer_count = ?');
    values.push(patch.customer_count);
  }
  if (patch.order_count !== undefined) {
    updates.push('order_count = ?');
    values.push(patch.order_count);
  }
  if (patch.attributed_revenue !== undefined) {
    updates.push('attributed_revenue = ?');
    values.push(patch.attributed_revenue);
  }

  if (updates.length === 0) {
    const row = await db
      .prepare('SELECT * FROM crm_domain_integrations WHERE id = ?')
      .bind(id)
      .first<Record<string, unknown>>();
    if (!row) return null;
    return domainRowToIntegration(row);
  }

  updates.push('updated_at = ?');
  values.push(now, id);

  await db
    .prepare(`UPDATE crm_domain_integrations SET ${updates.join(', ')} WHERE id = ?`)
    .bind(...values)
    .run();

  const row = await db
    .prepare('SELECT * FROM crm_domain_integrations WHERE id = ?')
    .bind(id)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return domainRowToIntegration(row);
}

export async function deleteDomainIntegration(db: D1DatabaseLike, id: string): Promise<boolean> {
  const result = await db.prepare('DELETE FROM crm_domain_integrations WHERE id = ?').bind(id).run();
  return Boolean(result.success);
}

export async function verifyDomainSecret(
  db: D1DatabaseLike,
  sourceId: string,
  secret: string,
): Promise<CrmDomainIntegration | null> {
  const domain = await getDomainIntegration(db, sourceId);
  if (!domain || !domain.active || !domain.secret_hash) return null;
  const provided = crypto.createHash('sha256').update(secret).digest('hex');
  // Timing-safe comparison to avoid leaking the stored hash.
  const a = Buffer.from(provided, 'hex');
  const b = Buffer.from(domain.secret_hash, 'hex');
  if (a.length !== b.length) return null;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= a[i] ^ b[i];
  }
  return difference === 0 ? domain : null;
}

export async function ingestDomainEvent(
  db: D1DatabaseLike,
  event: Omit<CrmIntegrationEvent, 'id' | 'processed'>,
): Promise<{ inserted: boolean; event: CrmIntegrationEvent }> {
  const now = new Date().toISOString();
  const id = `EVT-${crypto.randomUUID().slice(0, 12)}`;

  const existing = await db
    .prepare('SELECT * FROM crm_integration_events WHERE event_id = ?')
    .bind(event.event_id)
    .first<Record<string, unknown>>();
  if (existing) {
    return {
      inserted: false,
      event: {
        id: String(existing.id),
        event_id: String(existing.event_id),
        event_type: String(existing.event_type) as DomainEventType,
        source_domain: String(existing.source_domain),
        source_site: existing.source_site ? String(existing.source_site) : undefined,
        occurred_at: String(existing.occurred_at),
        customer_id: existing.customer_id ? String(existing.customer_id) : undefined,
        lead_id: existing.lead_id ? String(existing.lead_id) : undefined,
        payload: (() => {
          try {
            return JSON.parse(String(existing.payload || '{}'));
          } catch {
            return {};
          }
        })(),
        received_at: String(existing.received_at),
        processed: Boolean(existing.processed),
      },
    };
  }

  await db
    .prepare(
      `INSERT INTO crm_integration_events
        (id, event_id, event_type, source_domain, source_site, occurred_at,
         customer_id, lead_id, payload, received_at, processed)
       VALUES (?,?,?,?,?,?,?,?,?,?,0)`,
    )
    .bind(
      id,
      event.event_id,
      event.event_type,
      event.source_domain,
      event.source_site ?? null,
      event.occurred_at,
      event.customer_id ?? null,
      event.lead_id ?? null,
      JSON.stringify(event.payload ?? {}),
      now,
    )
    .run();

  return {
    inserted: true,
    event: {
      id,
      event_id: event.event_id,
      event_type: event.event_type,
      source_domain: event.source_domain,
      source_site: event.source_site,
      occurred_at: event.occurred_at,
      customer_id: event.customer_id,
      lead_id: event.lead_id,
      payload: event.payload ?? {},
      received_at: now,
      processed: false,
    },
  };
}

export async function getDomainEvents(
  db: D1DatabaseLike,
  sourceId: string,
  limit = 100,
): Promise<CrmIntegrationEvent[]> {
  const { results } = await db
    .prepare('SELECT * FROM crm_integration_events WHERE source_domain = ? ORDER BY received_at DESC LIMIT ?')
    .bind(sourceId, limit)
    .all<Record<string, unknown>>();
  return (results || []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    event_id: String(row.event_id),
    event_type: String(row.event_type) as DomainEventType,
    source_domain: String(row.source_domain),
    source_site: row.source_site ? String(row.source_site) : undefined,
    occurred_at: String(row.occurred_at),
    customer_id: row.customer_id ? String(row.customer_id) : undefined,
    lead_id: row.lead_id ? String(row.lead_id) : undefined,
    payload: (() => {
      try {
        return JSON.parse(String(row.payload || '{}'));
      } catch {
        return {};
      }
    })(),
    received_at: String(row.received_at),
    processed: Boolean(row.processed),
  }));
}

export async function recordDomainFailure(
  db: D1DatabaseLike,
  input: {
    event_id?: string;
    source_domain: string;
    event_type?: DomainEventType;
    error: string;
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO crm_integration_failures
        (id, event_id, source_domain, event_type, error, received_at, retried)
       VALUES (?,?,?,?,?,?,0)`,
    )
    .bind(
      `FLR-${crypto.randomUUID().slice(0, 8)}`,
      input.event_id ?? null,
      input.source_domain,
      input.event_type ?? null,
      input.error,
      new Date().toISOString(),
    )
    .run();
}

export async function getDomainIntegrationFailures(
  db: D1DatabaseLike,
  sourceId: string,
  limit = 50,
): Promise<CrmIntegrationFailure[]> {
  const { results } = await db
    .prepare(
      'SELECT * FROM crm_integration_failures WHERE source_domain = ? ORDER BY received_at DESC LIMIT ?',
    )
    .bind(sourceId, limit)
    .all<Record<string, unknown>>();
  return (results || []).map((row: Record<string, unknown>) => ({
    id: String(row.id),
    event_id: row.event_id ? String(row.event_id) : undefined,
    source_domain: String(row.source_domain),
    event_type: row.event_type ? (String(row.event_type) as DomainEventType) : undefined,
    error: String(row.error),
    received_at: String(row.received_at),
    retried: Number(row.retried || 0),
  }));
}

export async function getWorkerDomainDb(): Promise<D1DatabaseLike | null> {
  if (process.env.CLOUDFLARE_WORKER !== 'true') return null;
  const { env } = await import('cloudflare:workers');
  return env.DB;
}
