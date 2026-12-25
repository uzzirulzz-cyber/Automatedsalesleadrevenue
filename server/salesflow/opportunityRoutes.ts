import type { Express } from 'express';
import type { RouteContext } from '../routes/context.ts';
import { createSalesFlowRunner, flowBody } from './routeExecution.ts';
import { parseOpportunity } from './opportunityRules.ts';
import {
  intakeOpportunity,
  interactiveOwner,
  opportunityBoard,
  ownerTransition,
  reviseOpportunity,
  runOpportunityCycle,
} from './opportunityStore.ts';

export function registerOpportunityRoutes(app: Express, ctx: RouteContext) {
  const run = createSalesFlowRunner(ctx);
  app.get('/api/flow/opportunities', async (req, res) =>
    run(req, res, 'leads.read', async (state, { db, principal }) => ({
      body: {
        board: await opportunityBoard(db, principal.orgId, state),
        ownerCanRecord: interactiveOwner(principal),
      },
    })),
  );
  app.post('/api/flow/opportunities/import', async (req, res) =>
    run(
      req,
      res,
      'leads.create',
      async (_state, { db, principal }) => {
        const raw = flowBody(req),
          rows = raw.items;
        if (!Array.isArray(rows) || rows.length < 1 || rows.length > 50)
          return { status: 400, body: { error: 'Provide 1–50 real buyer listings.' } };
        if (raw.dryRun !== true && raw.confirmation !== 'IMPORT_VERIFIED_SOURCE_LISTINGS')
          return {
            status: 400,
            body: { error: 'Explicit import confirmation required; dry-run is available.' },
          };
        let items;
        try {
          items = rows.map(parseOpportunity);
        } catch (err) {
          return { status: 400, body: { error: (err as Error).message } };
        }
        // Validate the entire request first; no partial writes due to malformed items.
        const existing = (
          await db
            .prepare('SELECT platform,listing_id,canonical_url FROM crm_opportunities WHERE org_id=?')
            .bind(principal.orgId)
            .all<{ platform: string; listing_id: string; canonical_url: string }>()
        ).results;
        const keys = new Set(existing.map((r) => r.platform + '\u0000' + r.listing_id)),
          urls = new Set(existing.map((r) => r.canonical_url));
        const unique = items.filter((i) => {
          const key = i.platform + '\u0000' + i.listingId;
          if (keys.has(key) || urls.has(i.url)) return false;
          keys.add(key);
          urls.add(i.url);
          return true;
        });
        if (raw.dryRun === true)
          return {
            body: {
              provided: items.length,
              newCandidates: unique.length,
              duplicates: items.length - unique.length,
              dryRun: true,
            },
          };
        let inserted = 0;
        for (const item of unique) {
          const result = await intakeOpportunity(db, principal.orgId, item);
          if (!result.duplicate) inserted++;
        }
        return {
          body: { provided: items.length, inserted, duplicates: items.length - inserted, dryRun: false },
        };
      },
      { audit: { action: 'opportunity.import_checked', targetType: 'crm_opportunities' } },
    ),
  );
  app.patch('/api/flow/opportunities/:id/evidence', async (req, res) =>
    run(
      req,
      res,
      'leads.score',
      async (_state, { db, principal }) => {
        const body = flowBody(req);
        try {
          const item = parseOpportunity(body.item);
          if (!Number.isInteger(body.version))
            return { status: 400, body: { error: 'Current version required.' } };
          const ok = await reviseOpportunity(
            db,
            principal.orgId,
            String(req.params.id),
            Number(body.version),
            item,
          );
          return ok
            ? { body: { ok: true } }
            : {
                status: 409,
                body: { error: 'Stale version, changed source identity or locked human evidence.' },
              };
        } catch (err) {
          return { status: 400, body: { error: (err as Error).message } };
        }
      },
      { audit: { action: 'opportunity.evidence_revised', targetType: 'crm_opportunity' } },
    ),
  );
  app.post('/api/flow/opportunities/screen', async (req, res) =>
    run(
      req,
      res,
      'leads.score',
      async (_state, { db, principal }) => {
        const raw = flowBody(req),
          concurrency = Number(raw.concurrency ?? 10),
          perLane = Number(raw.perLane ?? 5);
        if (
          !Number.isInteger(concurrency) ||
          concurrency < 1 ||
          concurrency > 10 ||
          !Number.isInteger(perLane) ||
          perLane < 1 ||
          perLane > 10
        )
          return { status: 400, body: { error: 'Concurrency and per-lane batch must each be 1–10.' } };
        return { body: { lanes: await runOpportunityCycle(db, principal.orgId, concurrency, perLane) } };
      },
      { audit: { action: 'opportunity.screen_cycle', targetType: 'crm_opportunities' } },
    ),
  );
  app.post('/api/flow/opportunities/:id/owner-record', async (req, res) =>
    run(
      req,
      res,
      'deals.terms.approve',
      async (state, { db, principal }) => {
        const result = await ownerTransition(
          db,
          principal.orgId,
          principal,
          state,
          String(req.params.id),
          flowBody(req),
        );
        return { status: result.status, body: result };
      },
      { audit: { action: 'opportunity.owner_record', targetType: 'crm_opportunity' } },
    ),
  );
}
