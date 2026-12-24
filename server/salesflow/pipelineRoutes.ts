import type { Express } from 'express';
import { recordAudit } from '../tenant/audit.ts';
import { autoAssign, describeAssignmentRules } from './assignment.ts';
import { captureLead, importLeads, recordOptOut } from './intake.ts';
import { findDeal, findLead } from './lookup.ts';
import { dealNetCollected } from './payments.ts';
import { actorOf, bodyOf, errorStatus, idOf } from './routeHelpers.ts';
import type { FlowRouteRunner } from './routeRunner.ts';
import { scoreLeadRules, stageForScore } from './scoring.ts';
import { flow } from './state.ts';
import {
  assignDeal,
  buildRepQueue,
  changeDealStage,
  changeDealTerms,
  setNextAction,
  upsertRep,
} from './workflow.ts';

export function registerPipelineRoutes(app: Express, run: FlowRouteRunner): void {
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

  app.get('/api/flow/assignment/rules', async (req, res) =>
    run(req, res, 'leads.read', (state) => ({ body: describeAssignmentRules(state) })),
  );
}
