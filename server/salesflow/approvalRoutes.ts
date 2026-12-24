import type { Express } from 'express';
import type { RouteContext } from '../routes/context.ts';
import { createSalesFlowRunner } from './routeExecution.ts';
import { approveQuote, createQuote, expireDueQuotes, reviseQuote, sendQuote } from './quotes.ts';
import { flow } from './state.ts';
import {
  approveOutreachDraft,
  createOutreachDraft,
  markOutreachSent,
  rejectOutreachDraft,
} from './workflow.ts';
import { actorOf, errorStatus, idOf } from './routeHelpers.ts';
export function registerApprovalRoutes(app: Express, ctx: RouteContext) {
  const run = createSalesFlowRunner(ctx);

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
}
