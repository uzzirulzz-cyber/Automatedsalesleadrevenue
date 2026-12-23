import type { Express } from 'express';
import type {
  CrmDomainIntegration,
  DomainEventType,
  DomainHealthStatus,
} from '../../src/types.ts';
import {
  parseDomainEventIngest,
  parseDomainIntegrationInput,
} from '../requestValidation.ts';
import {
  createDomainIntegration,
  deleteDomainIntegration,
  getDomainEvents,
  getDomainIntegrations,
  getDomainIntegration,
  ingestDomainEvent,
  initDomainIntegrationTables,
  recordDomainFailure,
  updateDomainIntegration,
  verifyDomainSecret,
} from '../db.ts';
import type { RouteContext } from './context.ts';

const DOMAIN_EVENT_INGEST_LIMIT = 60; // max events per domain per window
const RATE_WINDOW_MS = 60 * 1000;

// In-memory per-domain sliding-window rate counter. Each Cloudflare isolate
// tracks its own window; this is a best-effort first line of defence, not the
// sole source of truth for idempotency (that is the unique event_id constraint).
const rateWindow = new Map<string, { count: number; resetAt: number }>();

function rateAllowed(sourceId: string): boolean {
  const now = Date.now();
  const entry = rateWindow.get(sourceId);
  if (!entry || now > entry.resetAt) {
    rateWindow.set(sourceId, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= DOMAIN_EVENT_INGEST_LIMIT) return false;
  entry.count += 1;
  return true;
}

function isoNow(): string {
  return new Date().toISOString();
}

export function registerDomainRoutes(app: Express, ctx: RouteContext): void {
  const salesEnv: any = ctx.salesEnv;

  // ---- Admin: domain registry (reuses the Worker PIN/session gate in worker.ts) ----

  app.get('/api/domains', async (_req, res) => {
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      const domains = await getDomainIntegrations(db);
      return res.json({ domains });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to list domains.' });
    }
  });

  app.post('/api/domains', async (req, res) => {
    const parsed = parseDomainIntegrationInput(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      await initDomainIntegrationTables(db);
      const existing = await getDomainIntegration(db, parsed.value.source_id);
      if (existing) {
        return res.status(409).json({ error: 'Domain source_id already registered.' });
      }
      const created = await createDomainIntegration(db, parsed.value);
      return res.status(201).json({ domain: created });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to create domain.' });
    }
  });

  app.patch('/api/domains/:id', async (req, res) => {
    const id = req.params.id;
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'Domain id is required.' });
    }
    const parsed = parseDomainIntegrationInput(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      await initDomainIntegrationTables(db);
      const updated = await updateDomainIntegration(db, id, parsed.value);
      if (!updated) {
        return res.status(404).json({ error: 'Domain not found.' });
      }
      return res.json({ domain: updated });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to update domain.' });
    }
  });

  app.delete('/api/domains/:id', async (req, res) => {
    const id = req.params.id;
    if (!id || typeof id !== 'string') {
      return res.status(400).json({ error: 'Domain id is required.' });
    }
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      const deleted = await deleteDomainIntegration(db, id);
      if (!deleted) return res.status(404).json({ error: 'Domain not found.' });
      return res.json({ ok: true });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to delete domain.' });
    }
  });

  // ---- Domain-authenticated CRM event ingestion -------------------------------

  app.post('/api/domains/:sourceId/events', async (req, res) => {
    const sourceId = req.params.sourceId;
    if (!sourceId || typeof sourceId !== 'string') {
      return res.status(400).json({ error: 'sourceId is required.' });
    }

    // Never trust a client-supplied domain header as proof of identity.
    const providedSource = req.headers['x-domain-source'];
    if (typeof providedSource !== 'string' || providedSource !== sourceId) {
      return res.status(401).json({ error: 'Domain source mismatch.' });
    }

    const authorization = req.headers['authorization'] || '';
    const bearer = authorization.startsWith('Bearer ')
      ? authorization.slice(7).trim()
      : '';
    if (!bearer) {
      return res.status(401).json({ error: 'Domain bearer secret required.' });
    }

    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }

    try {
      await initDomainIntegrationTables(db);

      const domain = await verifyDomainSecret(db, sourceId, bearer);
      if (!domain) {
        // Fail closed: unknown, inactive, or misconfigured domain.
        await recordDomainFailure(db, {
          source_domain: sourceId,
          error: 'Authentication failed: unknown, inactive, or misconfigured domain.',
        });
        return res.status(401).json({ error: 'Domain authentication failed.' });
      }

      if (!rateAllowed(sourceId)) {
        await recordDomainFailure(db, {
          source_domain: sourceId,
          error: 'Rate limit exceeded for domain.',
        });
        return res.status(429).json({ error: 'Rate limit exceeded.' });
      }

      const parsed = parseDomainEventIngest(req.body);
      if (!parsed.ok) {
        await recordDomainFailure(db, {
          source_domain: sourceId,
          error: `Invalid event payload: ${parsed.error}`,
        });
        return res.status(400).json({ error: parsed.error });
      }

      const value = parsed.value;
      if (value.source_domain !== sourceId) {
        await recordDomainFailure(db, {
          source_domain: sourceId,
          error: 'Request body source_domain does not match path sourceId.',
        });
        return res.status(400).json({ error: 'source_domain mismatch.' });
      }

      if (!domain.permitted_event_types.includes(value.event_type)) {
        await recordDomainFailure(db, {
          source_domain: sourceId,
          event_type: value.event_type,
          error: `Event type not permitted for domain: ${value.event_type}`,
        });
        return res.status(403).json({ error: 'Event type not permitted for domain.' });
      }

      const now = new Date().toISOString();
      const { inserted, event } = await ingestDomainEvent(db, {
        event_id: value.event_id,
        event_type: value.event_type,
        source_domain: value.source_domain,
        source_site: value.source_site,
        occurred_at: value.occurred_at || now,
        customer_id: value.customer_id,
        lead_id: value.lead_id,
        payload: value.payload || {},
        received_at: now,
      });

      // Attribution roll-up: count business events per domain.
      const isBusinessEvent =
        value.event_type === 'lead.created' ||
        value.event_type === 'customer.registered' ||
        value.event_type === 'order.created' ||
        value.event_type === 'payment.completed';
      if (inserted && isBusinessEvent) {
        await updateDomainIntegration(db, domain.id, {
          lead_count: value.event_type === 'lead.created' ? domain.lead_count + 1 : domain.lead_count,
          customer_count:
            value.event_type === 'customer.registered'
              ? domain.customer_count + 1
              : domain.customer_count,
          order_count: value.event_type === 'order.created' ? domain.order_count + 1 : domain.order_count,
          attributed_revenue:
            value.event_type === 'payment.completed'
              ? Number((domain.attributed_revenue + Number(value.payload?.amount || 0)).toFixed(2))
              : domain.attributed_revenue,
          last_successful_event: isoNow(),
          health_status: 'connected' as DomainHealthStatus,
        });
      }

      return res.status(inserted ? 201 : 200).json({
        inserted,
        event_id: event.event_id,
        source_domain: event.source_domain,
        received_at: event.received_at,
      });
    } catch (error: any) {
      await recordDomainFailure(db, {
        source_domain: sourceId,
        error: error?.message || 'Unexpected error while ingesting domain event.',
      });
      return res.status(500).json({ error: 'Failed to ingest domain event.' });
    }
  });

  app.get('/api/domains/:sourceId/events', async (req, res) => {
    const sourceId = req.params.sourceId;
    if (!sourceId || typeof sourceId !== 'string') {
      return res.status(400).json({ error: 'sourceId is required.' });
    }
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      await initDomainIntegrationTables(db);
      const events = await getDomainEvents(db, sourceId);
      return res.json({ events });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to list domain events.' });
    }
  });

  app.get('/api/domains/health', async (_req, res) => {
    const db = await resolveDb(salesEnv);
    if (!db) {
      return res.status(503).json({ error: 'Domain registry database unavailable.' });
    }
    try {
      await initDomainIntegrationTables(db);
      const domains = await getDomainIntegrations(db);
      const summaries: Array<{
        source_id: string;
        name: string;
        active: boolean;
        health_status: DomainHealthStatus;
        last_successful_event?: string;
        lead_count: number;
        customer_count: number;
        order_count: number;
        attributed_revenue: number;
      }> = domains.map((d) => ({
        source_id: d.source_id,
        name: d.name,
        active: d.active,
        health_status: d.health_status,
        last_successful_event: d.last_successful_event,
        lead_count: d.lead_count,
        customer_count: d.customer_count,
        order_count: d.order_count,
        attributed_revenue: d.attributed_revenue,
      }));
      return res.json({ domains: summaries });
    } catch (error: any) {
      return res.status(500).json({ error: error?.message || 'Failed to load domain health.' });
    }
  });
}

async function resolveDb(salesEnv: any) {
  if (salesEnv?.DB) return salesEnv.DB;
  // Outside the Worker runtime there is no D1 binding; domain tables live in D1 only.
  return null;
}
