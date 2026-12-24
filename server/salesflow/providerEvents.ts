// Persistence of inbound provider-event deliveries, independent of the HTTP transport.
import type { RelationalDb } from '../db/relational.ts';

export interface LedgerResult {
  disposition: 'new' | 'duplicate' | 'out_of_order';
  attempts: number;
  eventId: number;
}

function fingerprint(body: Record<string, unknown>): string {
  const stable = JSON.stringify(
    Object.keys(body)
      .sort()
      .map((key) => `${key}=${String(body[key])}`),
  );
  let hash = 5381;
  for (let index = 0; index < stable.length; index += 1)
    hash = ((hash << 5) + hash + stable.charCodeAt(index)) | 0;
  return `fnv1a-${(hash >>> 0).toString(16)}`;
}

/**
 * Records an inbound provider delivery. The unique key is (org, provider, external id):
 * a replay bumps the attempt counter instead of creating a second revenue row, and an
 * event whose occurred_at is older than the stored one is flagged out_of_order so the
 * caller can skip the business mutation.
 */
export async function recordProviderEvent(
  db: RelationalDb,
  orgId: string,
  raw: unknown,
  eventType: string,
): Promise<LedgerResult> {
  const body = (raw || {}) as Record<string, unknown>;
  const provider = String(body.provider || 'manual')
    .toLowerCase()
    .slice(0, 40);
  const externalId = String(body.externalId || body.idempotencyKey || `adhoc-${Date.now()}`).slice(0, 120);
  const occurredAt = String(body.receivedAt || body.refundedAt || new Date().toISOString());
  const receivedAt = new Date().toISOString();

  const existing = await db
    .prepare(
      'SELECT id, occurred_at, attempt FROM provider_events WHERE org_id = ? AND provider = ? AND external_id = ?',
    )
    .bind(orgId, provider, externalId)
    .first<{ id: number; occurred_at: string; attempt: number }>();

  if (existing) {
    await db
      .prepare('UPDATE provider_events SET attempt = attempt + 1, received_at = ? WHERE id = ?')
      .bind(receivedAt, existing.id)
      .run();
    return {
      disposition: occurredAt < existing.occurred_at ? 'out_of_order' : 'duplicate',
      attempts: Number(existing.attempt) + 1,
      eventId: Number(existing.id),
    };
  }

  const inserted = await db
    .prepare(
      `INSERT INTO provider_events
        (org_id, provider, event_type, external_id, occurred_at, received_at, attempt, status, outcome, payload_hash)
       VALUES (?, ?, ?, ?, ?, ?, 1, 'received', NULL, ?)`,
    )
    .bind(orgId, provider, eventType, externalId, occurredAt, receivedAt, fingerprint(body))
    .run();
  return { disposition: 'new', attempts: 1, eventId: Number(inserted.meta.last_row_id) };
}

export async function markProviderEvent(
  db: RelationalDb,
  ledger: LedgerResult,
  status: 'processed' | 'duplicate' | 'out_of_order' | 'failed',
  error: string | null,
): Promise<void> {
  await db
    .prepare('UPDATE provider_events SET status = ?, outcome = ?, error = ? WHERE id = ?')
    .bind(status, status, error ? error.slice(0, 300) : null, ledger.eventId)
    .run();
}
