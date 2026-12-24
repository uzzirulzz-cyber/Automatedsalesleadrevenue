// server/salesflow/routes.ts — tenant-scoped operator API for the lead-to-revenue
// workflow. Mounted under /api/flow/* (not /api/sales/*, which is exempt from operator
// auth because it carries its own Bearer check).
//
// Every route resolves an authenticated principal, derives the organization from that
// principal's membership (never from client input alone), checks one RBAC permission,
// loads only that organization's state document, and records authorization-relevant
// actions in the audit trail.

import type { Express, Request, Response } from 'express';
import type { EcosystemState } from '../../src/types.ts';
import { getRelationalDb, type RelationalDb } from '../db/relational.ts';
import { buildReport } from '../salesagent/report.ts';
import type { RouteContext } from '../routes/context.ts';
import { recordAudit } from '../tenant/audit.ts';
import { requirePermission, resolvePrincipal, type RequestPrincipal } from '../tenant/context.ts';
import type { Permission } from '../tenant/roles.ts';
import { loadTenantState, saveTenantState } from '../tenant/store.ts';
import {
  recordAdSpend,
  recordAdsenseEarning,
  recordFunnelEvent,
  sanitizeFunnelPayload,
} from './analytics.ts';
import { autoAssign, describeAssignmentRules } from './assignment.ts';
import { seedDemoPipeline } from './demo.ts';
import { captureLead, importLeads, recordOptOut } from './intake.ts';
import { findDeal, findLead, findQuote } from './lookup.ts';
import { dealNetCollected, recordPayment, recordRefund } from './payments.ts';
import { approveQuote, createQuote, expireDueQuotes, reviseQuote, sendQuote } from './quotes.ts';
import { revenueSummary } from './revenue.ts';
import { scoreLeadRules, stageForScore } from './scoring.ts';
import { bindCheckout, handlePolarWebhook } from './webhooks.ts';
import { dayOf, flow, normalizeCurrency } from './state.ts';
import {
  approveOutreachDraft,
  assignDeal,
  buildRepQueue,
  changeDealStage,
  changeDealTerms,
  createOutreachDraft,
  markOutreachSent,
  rejectOutreachDraft,
  setNextAction,
  upsertRep,
} from './workflow.ts';

interface RunResult {
  status?: number;
  body: unknown;
}

const actorOf = (body: unknown): string => {
  const value = (body as Record<string, unknown> | undefined)?.actor;
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 60) : 'PlayBeat Admin';
};

/** Maps a workflow error onto 403 (approval/consent gate), 404 (missing row) or 400. */
export function errorStatus(error: string): number {
  if (error.includes('requires operator approval') || error.includes('approvalRef')) return 403;
  if (error.includes('not found')) return 404;
  if (
    error.includes('opted out') ||
    error.includes('requires recorded consent') ||
    error.includes('marked sent') ||
    error.includes('Operator approval is required') ||
    error.includes('can be sent')
  ) {
    return 403;
  }
  return 400;
}

function origin(value: unknown): 'estimate' | 'api' | 'manual' {
  return value === 'api' || value === 'estimate' ? (value as 'api' | 'manual') : 'manual';
}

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

export function registerSalesFlowRoutes(app: Express, ctx: RouteContext): void {
  const db = () => getRelationalDb(ctx.salesEnv);

  /** Auth → RBAC → tenant state load → handler → state save → audit. */
  const run = async (
    req: Request,
    res: Response,
    permission: Permission | null,
    handler: (
      state: EcosystemState,
      helpers: { db: RelationalDb; principal: RequestPrincipal },
    ) => RunResult | Promise<RunResult>,
    options: {
      write?: boolean;
      audit?: { action: string; targetType?: string; targetId?: string | number | null };
    } = {},
  ): Promise<unknown> => {
    const database = db();
    const resolved = await resolvePrincipal(database, req, { env: ctx.salesEnv });
    if (!resolved.ok) return res.status(resolved.status).json({ error: resolved.error, code: resolved.code });
    const principal = resolved.principal;

    if (permission) {
      const guard = await requirePermission(database, principal, permission, {
        action: options.audit?.action,
        targetType: options.audit?.targetType ?? permission,
        targetId: options.audit?.targetId ?? null,
      });
      if (!guard.ok) return res.status(guard.status).json({ error: guard.error, code: guard.code });
    }

    const state = await loadTenantState(database, principal.orgId);
    let result: RunResult;
    try {
      result = await handler(state, { db: database, principal });
    } catch (error) {
      await recordAudit(database, {
        orgId: principal.orgId,
        actorId: principal.userId,
        actorRole: principal.role,
        action: options.audit?.action ?? 'flow.request_failed',
        targetType: options.audit?.targetType ?? 'flow',
        targetId: options.audit?.targetId ?? null,
        outcome: 'failed',
      });
      return res.status(500).json({ error: (error as Error).message });
    }

    if (options.write) await saveTenantState(database, principal.orgId, state);
    if (options.audit) {
      await recordAudit(database, {
        orgId: principal.orgId,
        actorId: principal.userId,
        actorRole: principal.role,
        action: options.audit.action,
        targetType: options.audit.targetType,
        targetId: options.audit.targetId ?? null,
        outcome: 'success',
      });
    }
    return res.status(result.status ?? 200).json(result.body);
  };

  const idOf = (value: unknown): number => Number(value);
  const bodyOf = (req: Request): Record<string, unknown> => (req.body || {}) as Record<string, unknown>;

  // ---- Rep queue dashboard ---------------------------------------------------
  app.get('/api/flow/queue', async (req, res) =>
    run(req, res, 'leads.read', (state) => {
      const repId = typeof req.query.repId === 'string' && req.query.repId ? req.query.repId : undefined;
      const horizon = Number(req.query.horizonDays);
      return {
        body: {
          queue: buildRepQueue(state, {
            repId,
            horizonDays: Number.isFinite(horizon) && horizon > 0 ? Math.min(90, horizon) : undefined,
          }),
          reps: flow(state).reps,
        },
      };
    }),
  );

  app.get('/api/flow/reps', async (req, res) =>
    run(req, res, 'leads.read', (state) => ({ body: { reps: flow(state).reps } })),
  );

  app.post('/api/flow/reps', async (req, res) =>
    run(
      req,
      res,
      'leads.assign',
      (state) => {
        const result = upsertRep(state, req.body, actorOf(req.body));
        if (!result.ok) return { status: 400, body: { error: result.error } };
        return { status: 201, body: { rep: result.value } };
      },
      { write: true, audit: { action: 'rep.updated', targetType: 'rep' } },
    ),
  );

  // ---- Lead intake ------------------------------------------------------------
  app.post('/api/flow/leads/capture', async (req, res) =>
    run(
      req,
      res,
      'leads.create',
      async (state, helpers) => {
        const result = captureLead(state, req.body, actorOf(req.body));
        if (!result.ok) return { status: 400, body: { error: result.error } };
        await recordAudit(helpers.db, {
          orgId: helpers.principal.orgId,
          actorId: helpers.principal.userId,
          actorRole: helpers.principal.role,
          action: result.outcome === 'created' ? 'lead.captured' : 'lead.deduplicated',
          targetType: 'lead',
          targetId: result.lead.id,
          outcome: 'success',
          detail: { record: result.outcome },
        });
        return {
          status: result.outcome === 'created' ? 201 : 200,
          body: {
            outcome: result.outcome,
            leadId: result.lead.id,
            dealId: result.deal.id,
            firstTouchPreserved: result.firstTouchPreserved,
            score: { total: result.score.total, tier: result.score.tier, method: result.score.method },
            signals: result.score.signals,
            warnings: result.warnings,
          },
        };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/leads/import', async (req, res) =>
    run(
      req,
      res,
      'leads.import',
      (state) => {
        const body = bodyOf(req);
        if (!Array.isArray(body.items) || !body.items.length) {
          return { status: 400, body: { error: 'items must be a non-empty array.' } };
        }
        if (body.items.length > 500)
          return { status: 400, body: { error: 'Imports are capped at 500 rows per request.' } };
        return {
          body: importLeads(
            state,
            body.items,
            {
              requireConsent: Boolean(body.requireConsent),
              source: typeof body.source === 'string' ? body.source.slice(0, 60) : undefined,
              demo: Boolean(body.demo),
            },
            actorOf(body),
          ),
        };
      },
      { write: true, audit: { action: 'lead.imported', targetType: 'lead' } },
    ),
  );

  app.post('/api/flow/leads/:id/score', async (req, res) =>
    run(
      req,
      res,
      'leads.score',
      (state) => {
        const lead = findLead(state, idOf(req.params.id));
        if (!lead) return { status: 404, body: { error: 'Lead not found.' } };
        const score = scoreLeadRules(lead);
        lead.score = score.total;
        lead.scoreSignals = score.signals;
        lead.scoreTier = score.tier;
        lead.scoreMethod = score.method;
        if (req.query.applyStage === 'true') lead.stage = stageForScore(score.total);
        return { body: score };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/leads/:id/opt-out', async (req, res) =>
    run(
      req,
      res,
      'leads.optout',
      (state) => {
        const body = bodyOf(req);
        const result = recordOptOut(state, idOf(req.params.id), String(body.reason || ''), actorOf(body));
        if (!result.ok) return { status: 404, body: { error: result.error } };
        return { body: { ok: true, leadId: idOf(req.params.id), optOut: true } };
      },
      { write: true, audit: { action: 'lead.opt_out', targetType: 'lead', targetId: String(req.params.id) } },
    ),
  );

  // ---- Deals -------------------------------------------------------------------
  app.get('/api/flow/deals/:id', async (req, res) =>
    run(req, res, 'deals.read', (state) => {
      const deal = findDeal(state, idOf(req.params.id));
      if (!deal) return { status: 404, body: { error: 'Deal not found.' } };
      const store = flow(state);
      return {
        body: {
          deal,
          lead: findLead(state, deal.leadId),
          quotes: store.flowQuotes.filter((quote) => quote.dealId === deal.id),
          payments: store.flowPayments.filter((payment) => payment.dealId === deal.id),
          refunds: store.flowRefunds.filter((refund) => refund.dealId === deal.id),
          netCollected: dealNetCollected(state, deal.id),
          drafts: store.outreachDrafts.filter(
            (draft) => draft.dealId === deal.id || draft.leadId === deal.leadId,
          ),
        },
      };
    }),
  );

  app.post('/api/flow/deals/:id/assign', async (req, res) =>
    run(
      req,
      res,
      'leads.assign',
      (state) => {
        const body = bodyOf(req);
        const repId = typeof body.repId === 'string' ? body.repId.trim() : '';
        if (body.auto === true) {
          const auto = autoAssign(state, idOf(req.params.id), actorOf(body));
          if (!auto.ok) return { status: errorStatus(auto.error), body: { error: auto.error } };
          return {
            body: { deal: auto.deal, mode: 'auto', rep: auto.rep, load: auto.load, reason: auto.reason },
          };
        }
        if (!repId) return { status: 400, body: { error: 'repId is required (or send auto:true).' } };
        const result = assignDeal(state, idOf(req.params.id), repId, actorOf(body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { deal: result.value, mode: 'manual' } };
      },
      {
        write: true,
        audit: { action: 'deal.assigned', targetType: 'deal', targetId: String(req.params.id) },
      },
    ),
  );

  app.post('/api/flow/deals/:id/next-action', async (req, res) =>
    run(
      req,
      res,
      'deals.update',
      (state) => {
        const result = setNextAction(state, idOf(req.params.id), req.body, actorOf(req.body));
        if (!result.ok) return { status: 400, body: { error: result.error } };
        return { body: { deal: result.value } };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/deals/:id/stage', async (req, res) =>
    run(
      req,
      res,
      'deals.update',
      (state) => {
        const result = changeDealStage(state, idOf(req.params.id), req.body, actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { deal: result.value } };
      },
      {
        write: true,
        audit: { action: 'deal.stage_changed', targetType: 'deal', targetId: String(req.params.id) },
      },
    ),
  );

  app.patch('/api/flow/deals/:id/terms', async (req, res) =>
    run(
      req,
      res,
      'deals.terms.approve',
      (state) => {
        const result = changeDealTerms(state, idOf(req.params.id), req.body, actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { deal: result.value } };
      },
      {
        write: true,
        audit: { action: 'deal.terms_approved', targetType: 'deal', targetId: String(req.params.id) },
      },
    ),
  );

  // ---- Quotes -------------------------------------------------------------------
  app.post('/api/flow/quotes', async (req, res) =>
    run(
      req,
      res,
      'quotes.create',
      (state) => {
        const result = createQuote(state, req.body, actorOf(req.body));
        if (!result.ok) return { status: 400, body: { error: result.error } };
        return { status: 201, body: { quote: result.quote } };
      },
      { write: true, audit: { action: 'quote.created', targetType: 'quote' } },
    ),
  );

  app.post('/api/flow/quotes/:id/approve', async (req, res) =>
    run(
      req,
      res,
      'quotes.approve',
      (state) => {
        const result = approveQuote(state, idOf(req.params.id), req.body);
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { quote: result.quote } };
      },
      {
        write: true,
        audit: { action: 'quote.approved', targetType: 'quote', targetId: String(req.params.id) },
      },
    ),
  );

  app.post('/api/flow/quotes/:id/send', async (req, res) =>
    run(
      req,
      res,
      'quotes.send',
      (state) => {
        const result = sendQuote(state, idOf(req.params.id), actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { quote: result.quote } };
      },
      { write: true, audit: { action: 'quote.sent', targetType: 'quote', targetId: String(req.params.id) } },
    ),
  );

  app.patch('/api/flow/quotes/:id', async (req, res) =>
    run(
      req,
      res,
      'quotes.create',
      (state) => {
        const result = reviseQuote(state, idOf(req.params.id), req.body, actorOf(req.body));
        if (!result.ok) return { status: 400, body: { error: result.error } };
        return { body: { quote: result.quote } };
      },
      {
        write: true,
        audit: { action: 'quote.revised', targetType: 'quote', targetId: String(req.params.id) },
      },
    ),
  );

  app.post('/api/flow/quotes/expire-check', async (req, res) =>
    run(req, res, 'quotes.create', (state) => ({ body: { expired: expireDueQuotes(state) } }), {
      write: true,
    }),
  );

  // ---- Outreach drafts -----------------------------------------------------------
  app.get('/api/flow/outreach/drafts', async (req, res) =>
    run(req, res, 'outreach.read', (state) => ({ body: { drafts: flow(state).outreachDrafts } })),
  );

  app.post('/api/flow/outreach/drafts', async (req, res) =>
    run(
      req,
      res,
      'outreach.create',
      (state) => {
        const result = createOutreachDraft(state, req.body, ctx.salesEnv, actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { status: 201, body: { draft: result.value.draft, warning: result.value.warning } };
      },
      { write: true, audit: { action: 'outreach.draft_created', targetType: 'outreach_draft' } },
    ),
  );

  app.post('/api/flow/outreach/drafts/:id/approve', async (req, res) =>
    run(
      req,
      res,
      'outreach.approve',
      (state) => {
        const result = approveOutreachDraft(state, idOf(req.params.id), req.body, actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return { body: { draft: result.value } };
      },
      {
        write: true,
        audit: { action: 'outreach.approved', targetType: 'outreach_draft', targetId: String(req.params.id) },
      },
    ),
  );

  app.post('/api/flow/outreach/drafts/:id/reject', async (req, res) =>
    run(
      req,
      res,
      'outreach.approve',
      (state) => {
        const result = rejectOutreachDraft(state, idOf(req.params.id), actorOf(req.body));
        if (!result.ok) return { status: 404, body: { error: result.error } };
        return { body: { draft: result.value } };
      },
      {
        write: true,
        audit: { action: 'outreach.rejected', targetType: 'outreach_draft', targetId: String(req.params.id) },
      },
    ),
  );

  app.post('/api/flow/outreach/drafts/:id/mark-sent', async (req, res) =>
    run(
      req,
      res,
      'outreach.send',
      (state) => {
        const result = markOutreachSent(state, idOf(req.params.id), actorOf(req.body));
        if (!result.ok) return { status: errorStatus(result.error), body: { error: result.error } };
        return {
          body: {
            draft: result.value,
            note: 'Recorded only. Live sending stays behind the approved /api/sales outreach rails.',
          },
        };
      },
      {
        write: true,
        audit: {
          action: 'outreach.marked_sent',
          targetType: 'outreach_draft',
          targetId: String(req.params.id),
        },
      },
    ),
  );

  // ---- Checkout, payments, refunds ------------------------------------------------
  app.post('/api/flow/checkout', async (req, res) =>
    run(
      req,
      res,
      'checkout.create',
      async (state, helpers) => {
        const body = bodyOf(req);
        const quote = findQuote(state, idOf(body.quoteId));
        if (!quote) return { status: 404, body: { error: 'Quote not found.' } };
        if (quote.status !== 'sent' && quote.status !== 'approved') {
          return {
            status: 409,
            body: { error: `Quote is ${quote.status}; it must be approved and sent before checkout.` },
          };
        }
        const deal = findDeal(state, quote.dealId);
        recordFunnelEvent(state, {
          event: 'checkout_started',
          source: deal?.source,
          campaign: deal?.utm?.campaign,
          currency: quote.currency,
          value: quote.total,
          demo: Boolean(body.demo) || quote.demo,
        });
        // Binding the reference to this organization is what lets a later provider
        // webhook attribute a payment without the payload naming a tenant.
        await bindCheckout(helpers.db, {
          provider: 'polar',
          reference: quote.reference,
          orgId: helpers.principal.orgId,
          dealId: quote.dealId,
          quoteId: quote.id,
          amount: quote.total,
          currency: quote.currency,
        });
        return {
          status: 201,
          body: {
            checkoutId: `CH-${quote.reference}`,
            reference: quote.reference,
            amount: quote.total,
            currency: quote.currency,
            status: 'created',
            live: false,
            note: 'No live payment session was created: real checkout stays disabled until payments are explicitly approved.',
          },
        };
      },
      { write: true, audit: { action: 'checkout.started', targetType: 'checkout' } },
    ),
  );

  // Provider deliveries authenticate with an HMAC over the raw body, so this route is
  // exempt from operator auth (server/operatorAuth.ts). It never trusts a client-supplied
  // organization: the tenant comes from the checkout binding recorded above.
  app.post('/api/flow/webhooks/polar', async (req, res) => {
    const outcome = await handlePolarWebhook(db(), ctx.salesEnv as Record<string, string | undefined>, {
      body: req.body,
      rawBody: (req as Request & { rawBody?: string }).rawBody ?? null,
      signature: typeof req.headers['webhook-secret'] === 'string' ? req.headers['webhook-secret'] : null,
    });
    return res.status(outcome.status).json(outcome.body);
  });

  app.get('/api/flow/assignment/rules', async (req, res) =>
    run(req, res, 'leads.read', (state) => ({ body: describeAssignmentRules(state) })),
  );

  app.post('/api/flow/payments', async (req, res) =>
    run(
      req,
      res,
      'payments.record',
      async (state, helpers) => {
        const ledger = await recordProviderEvent(helpers.db, helpers.principal.orgId, req.body, 'payment');
        const result = recordPayment(state, req.body, actorOf(req.body));
        if (!result.ok) {
          await markProviderEvent(helpers.db, ledger, 'failed', result.error);
          return { status: errorStatus(result.error), body: { error: result.error } };
        }
        const disposition =
          result.outcome === 'duplicate'
            ? 'duplicate'
            : ledger.disposition === 'out_of_order'
              ? 'out_of_order'
              : 'processed';
        await markProviderEvent(helpers.db, ledger, disposition, null);
        await recordAudit(helpers.db, {
          orgId: helpers.principal.orgId,
          actorId: helpers.principal.userId,
          actorRole: helpers.principal.role,
          action: result.outcome === 'recorded' ? 'payment.recorded' : 'payment.replayed',
          targetType: 'payment',
          targetId: result.payment.id,
          outcome: 'success',
          detail: { currency: result.payment.currency, amount: result.payment.amount },
        });
        return {
          status: result.outcome === 'recorded' ? 201 : 200,
          body: {
            outcome: result.outcome,
            counted: result.outcome === 'recorded' && ledger.disposition !== 'out_of_order',
            delivery: ledger,
            payment: result.payment,
            dealId: result.deal.id,
            netCollected: dealNetCollected(state, result.deal.id),
            ...(result.outcome === 'duplicate'
              ? { note: 'Replayed delivery: existing payment acknowledged, revenue unchanged.' }
              : {}),
          },
        };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/payments/:id/refund', async (req, res) =>
    run(
      req,
      res,
      'payments.refund',
      async (state, helpers) => {
        const body = { paymentId: idOf(req.params.id), ...bodyOf(req) };
        const ledger = await recordProviderEvent(helpers.db, helpers.principal.orgId, body, 'refund');
        const result = recordRefund(state, body, actorOf(req.body));
        if (!result.ok) {
          await markProviderEvent(helpers.db, ledger, 'failed', result.error);
          return { status: errorStatus(result.error), body: { error: result.error } };
        }
        await markProviderEvent(
          helpers.db,
          ledger,
          result.outcome === 'duplicate' ? 'duplicate' : 'processed',
          null,
        );
        await recordAudit(helpers.db, {
          orgId: helpers.principal.orgId,
          actorId: helpers.principal.userId,
          actorRole: helpers.principal.role,
          action: result.outcome === 'recorded' ? 'payment.refunded' : 'payment.refund_replayed',
          targetType: 'refund',
          targetId: result.refund.id,
          outcome: 'success',
          detail: { currency: result.refund.currency, amount: result.refund.amount },
        });
        return {
          body: {
            outcome: result.outcome,
            counted: result.outcome === 'recorded',
            delivery: ledger,
            refund: result.refund,
            payment: result.payment,
            netCollected: dealNetCollected(state, result.payment.dealId),
          },
        };
      },
      { write: true },
    ),
  );

  // ---- Revenue reporting -----------------------------------------------------------
  app.get('/api/flow/revenue', async (req, res) =>
    run(req, res, 'revenue.read', (state) => {
      const text = (key: string) =>
        typeof req.query[key] === 'string' && req.query[key] ? String(req.query[key]) : undefined;
      return {
        body: revenueSummary(state, {
          from: text('from'),
          to: text('to'),
          source: text('source'),
          repId: text('repId'),
          // Production metrics exclude synthetic activity unless it is explicitly requested.
          includeDemo: text('includeDemo') === 'true',
        }),
      };
    }),
  );

  // ---- Aggregate funnel analytics -------------------------------------------------
  app.post('/api/flow/analytics/events', async (req, res) =>
    run(
      req,
      res,
      null,
      (state) => {
        const sanitized = sanitizeFunnelPayload(req.body);
        if (!sanitized.ok)
          return { status: 400, body: { error: sanitized.error, droppedKeys: sanitized.dropped } };
        const stored = recordFunnelEvent(state, sanitized.data);
        return {
          status: 201,
          body: { eventId: stored.id, event: stored.event, droppedKeys: sanitized.dropped },
        };
      },
      { write: true },
    ),
  );

  // ---- Ad revenue: publisher earnings and paid spend stay separate -----------------
  app.get('/api/flow/ad-revenue', async (req, res) =>
    run(req, res, 'ads.read', (state) => {
      const store = flow(state);
      return {
        body: {
          config: store.flowAdConfig,
          adsenseEarnings: store.adsenseEarnings,
          adSpend: store.adSpend,
          note: 'AdSense publisher earnings and Google Ads spend are stored and reported separately.',
        },
      };
    }),
  );

  app.patch('/api/flow/ad-revenue/config', async (req, res) =>
    run(
      req,
      res,
      'ads.update',
      (state) => {
        const body = bodyOf(req);
        const config = flow(state).flowAdConfig;
        const adsense = (body.adsense || {}) as Record<string, unknown>;
        const googleAds = (body.googleAds || {}) as Record<string, unknown>;
        const placement = (body.placement || {}) as Record<string, unknown>;
        const origins = ['none', 'estimate', 'api', 'manual'];

        if (typeof adsense.publisherId === 'string')
          config.adsense.publisherId = adsense.publisherId.trim().slice(0, 60);
        if (typeof adsense.siteId === 'string') config.adsense.siteId = adsense.siteId.trim().slice(0, 60);
        if (typeof adsense.earningsSource === 'string' && origins.includes(adsense.earningsSource)) {
          config.adsense.earningsSource = adsense.earningsSource as typeof config.adsense.earningsSource;
        }
        if (Number.isFinite(Number(adsense.reportDelayDays))) {
          config.adsense.reportDelayDays = Math.max(
            0,
            Math.min(90, Math.round(Number(adsense.reportDelayDays))),
          );
        }
        if (typeof googleAds.customerId === 'string')
          config.googleAds.customerId = googleAds.customerId.trim().slice(0, 60);
        if (googleAds.hasPaidCampaigns !== undefined)
          config.googleAds.hasPaidCampaigns = Boolean(googleAds.hasPaidCampaigns);
        if (typeof googleAds.spendSource === 'string' && origins.includes(googleAds.spendSource)) {
          config.googleAds.spendSource = googleAds.spendSource as typeof config.googleAds.spendSource;
        }
        if (Number.isFinite(Number(googleAds.reportDelayDays))) {
          config.googleAds.reportDelayDays = Math.max(
            0,
            Math.min(90, Math.round(Number(googleAds.reportDelayDays))),
          );
        }
        if (Array.isArray(placement.publicPageAllowlist)) {
          config.placement.publicPageAllowlist = placement.publicPageAllowlist
            .filter((path): path is string => typeof path === 'string' && path.startsWith('/'))
            .map((path) => path.slice(0, 120))
            .slice(0, 40);
        }
        // Ads stay off: turning on live ad delivery is a separate, explicitly approved step.
        config.adsense.enabled = false;
        config.googleAds.enabled = false;
        config.adsense.status =
          config.adsense.publisherId || config.adsense.siteId ? 'connected' : 'disconnected';
        config.googleAds.status = config.googleAds.customerId ? 'connected' : 'disconnected';
        return {
          body: {
            config,
            adsDisabled: true,
            note: 'Ad slots remain disabled: activating live ads needs explicit approval.',
          },
        };
      },
      { write: true, audit: { action: 'ads.config_updated', targetType: 'ads_config' } },
    ),
  );

  app.post('/api/flow/ad-revenue/adsense', async (req, res) =>
    run(
      req,
      res,
      'ads.record',
      (state) => {
        const body = bodyOf(req);
        const day = typeof body.day === 'string' ? body.day.slice(0, 10) : '';
        const revenue = Number(body.revenue);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
          return { status: 400, body: { error: 'day must be YYYY-MM-DD.' } };
        if (!Number.isFinite(revenue) || revenue < 0 || revenue > 1e9) {
          return { status: 400, body: { error: 'revenue must be a non-negative number.' } };
        }
        const { snapshot, replaced } = recordAdsenseEarning(state, {
          day,
          revenue,
          currency: normalizeCurrency(body.currency),
          impressions: body.impressions === undefined ? undefined : Number(body.impressions),
          clicks: body.clicks === undefined ? undefined : Number(body.clicks),
          source: origin(body.source),
          demo: Boolean(body.demo),
        });
        return { status: replaced ? 200 : 201, body: { snapshot, replaced } };
      },
      { write: true },
    ),
  );

  app.post('/api/flow/ad-revenue/spend', async (req, res) =>
    run(
      req,
      res,
      'ads.record',
      (state) => {
        const body = bodyOf(req);
        const day = typeof body.day === 'string' ? body.day.slice(0, 10) : '';
        const spend = Number(body.spend);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day))
          return { status: 400, body: { error: 'day must be YYYY-MM-DD.' } };
        if (!Number.isFinite(spend) || spend < 0 || spend > 1e9) {
          return { status: 400, body: { error: 'spend must be a non-negative number.' } };
        }
        const { snapshot, replaced } = recordAdSpend(state, {
          day,
          spend,
          currency: normalizeCurrency(body.currency),
          campaign: typeof body.campaign === 'string' ? body.campaign : undefined,
          source: origin(body.source),
          demo: Boolean(body.demo),
        });
        return { status: replaced ? 200 : 201, body: { snapshot, replaced } };
      },
      { write: true },
    ),
  );

  // ---- Existing sales-agent reuse --------------------------------------------------
  app.get('/api/flow/agent-report', async (req, res) =>
    run(req, res, 'revenue.read', async () => {
      const env = ctx.salesEnv;
      if (!env?.DB) {
        return {
          body: {
            status: 'unavailable',
            reason: 'The AI sales-agent rail runs on D1 bindings; this runtime has no D1 attached.',
            fallback: 'Use GET /api/flow/revenue for CRM-side reporting.',
          },
        };
      }
      const date = typeof req.query.date === 'string' ? req.query.date : undefined;
      const report = await buildReport(env, date || dayOf());
      return { body: { status: 'ok', markdown: report.markdown, data: report.data } };
    }),
  );

  // ---- Synthetic demo data ----------------------------------------------------------
  app.post('/api/flow/demo/seed', async (req, res) =>
    run(
      req,
      res,
      'demo.seed',
      (state) => {
        const body = bodyOf(req);
        const seeded = seedDemoPipeline(state, {
          reps: Number(body.reps) || 2,
          leadsPerRep: Number(body.leadsPerRep) || 3,
          includePayment: body.includePayment !== false,
        });
        return {
          body: {
            ...seeded,
            note: 'Seeded rows are labelled demo:true and are excluded from production metrics unless includeDemo=true.',
          },
        };
      },
      { write: true, audit: { action: 'demo.seeded', targetType: 'tenant_state' } },
    ),
  );
}
