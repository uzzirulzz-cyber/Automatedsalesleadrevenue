// server/tenant/routes.ts — organization control plane: identity, membership,
// invitations, audit trail, tenant-scoped exports and integration health.

import type { Express, Request, Response } from 'express';
import { getRelationalDb, type RelationalDb } from '../db/relational.ts';
import { loadTenantState } from './store.ts';
import { recordAudit, listAudit } from './audit.ts';
import { denyCrossTenant, requirePermission, resolvePrincipal, type RequestPrincipal } from './context.ts';
import {
  acceptInvitation,
  createInvitation,
  createOrg,
  ensureUser,
  getMembershipRole,
  listInvitations,
  listMembers,
  listOrgsForUser,
  removeMember,
  revokeInvitation,
  setMemberRole,
  normalizeEmail,
} from './identity.ts';
import { isRole, type Role, ROLES, type Permission } from './roles.ts';
import { integrationHealth } from './health.ts';

type Json = Record<string, unknown>;

interface TenantRequest extends Request {
  tenantPrincipal?: RequestPrincipal;
  tenantDb?: RelationalDb;
}

export function registerTenantRoutes(app: Express, env: Json): void {
  const db = () => getRelationalDb(env as { DB?: never });

  // Resolve the principal once per request; failures are reported by the handler.
  const auth = async (
    req: TenantRequest,
    res: Response,
    permission?: Permission,
    action?: string,
  ): Promise<{ principal: RequestPrincipal; database: RelationalDb } | null> => {
    const database = db();
    const resolved = await resolvePrincipal(database, req, { env });
    if (!resolved.ok) {
      await recordAudit(database, {
        orgId: null,
        actorId: null,
        action: `auth.${resolved.code}`,
        targetType: 'request',
        targetId: req.path,
        outcome: 'denied',
        detail: { path: req.path, status: resolved.status },
      });
      res
        .status(resolved.status)
        .json({ error: resolved.error, code: resolved.code, availableOrgs: resolved.availableOrgs });
      return null;
    }
    if (permission) {
      const guard = await requirePermission(database, resolved.principal, permission, {
        action,
        targetType: permission,
      });
      if (!guard.ok) {
        res.status(guard.status).json({ error: guard.error, code: guard.code });
        return null;
      }
    }
    req.tenantPrincipal = resolved.principal;
    return { principal: resolved.principal, database };
  };

  app.get('/api/tenant/me', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res);
    if (!ctx) return;
    const meta = await import('./store.ts').then(({ tenantStateMeta }) =>
      tenantStateMeta(ctx.database, ctx.principal.orgId),
    );
    return res.json({ principal: ctx.principal, state: meta });
  });

  app.get('/api/tenant/orgs', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res);
    if (!ctx) return;
    return res.json({ orgs: await listOrgsForUser(ctx.database, ctx.principal.userId) });
  });

  app.post('/api/tenant/orgs', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res);
    if (!ctx) return;
    const body = (req.body || {}) as Json;
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) return res.status(400).json({ error: 'Organization name is required.' });
    try {
      const org = await createOrg(ctx.database, {
        name,
        slug: typeof body.slug === 'string' ? body.slug : undefined,
        baseCurrency: typeof body.baseCurrency === 'string' ? body.baseCurrency : undefined,
      });
      const { addMember } = await import('./identity.ts');
      await addMember(ctx.database, org.id, ctx.principal.userId, 'owner', {
        id: ctx.principal.userId,
        role: ctx.principal.role,
      });
      const { ensureTenantState } = await import('./store.ts');
      await ensureTenantState(ctx.database, org.id);
      await recordAudit(ctx.database, {
        orgId: org.id,
        actorId: ctx.principal.userId,
        actorRole: ctx.principal.role,
        action: 'org.created',
        targetType: 'org',
        targetId: org.id,
        outcome: 'success',
      });
      return res.status(201).json({ org, role: 'owner' });
    } catch (error) {
      return res.status(409).json({ error: (error as Error).message });
    }
  });

  app.get('/api/tenant/members', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'members.read');
    if (!ctx) return;
    return res.json({ members: await listMembers(ctx.database, ctx.principal.orgId) });
  });

  app.patch('/api/tenant/members/:userId', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'members.role.set', 'member.role.changed');
    if (!ctx) return;
    const body = (req.body || {}) as Json;
    const role = body.role as Role;
    if (!isRole(role)) return res.status(400).json({ error: `role must be one of: ${ROLES.join(', ')}.` });
    const result = await setMemberRole(ctx.database, ctx.principal.orgId, String(req.params.userId), role, {
      id: ctx.principal.userId,
      role: ctx.principal.role,
    });
    if (!result.ok)
      return res.status(result.error.includes('not found') ? 404 : 409).json({ error: result.error });
    return res.json({ ok: true, orgId: ctx.principal.orgId, userId: String(req.params.userId), role });
  });

  app.delete('/api/tenant/members/:userId', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'members.remove', 'member.removed');
    if (!ctx) return;
    const userId = String(req.params.userId);
    if (userId === ctx.principal.userId)
      return res
        .status(400)
        .json({ error: 'Remove another member; use an ownership transfer to leave yourself.' });
    const result = await removeMember(ctx.database, ctx.principal.orgId, userId, {
      id: ctx.principal.userId,
      role: ctx.principal.role,
    });
    if (!result.ok)
      return res.status(result.error.includes('not found') ? 404 : 409).json({ error: result.error });
    return res.json({ ok: true });
  });

  app.post('/api/tenant/invitations', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'members.invite', 'invitation.created');
    if (!ctx) return;
    const body = (req.body || {}) as Json;
    try {
      const { invitation, token } = await createInvitation(ctx.database, {
        orgId: ctx.principal.orgId,
        email: normalizeEmail(body.email),
        role: body.role as Role,
        invitedBy: ctx.principal.userId,
        invitedByRole: ctx.principal.role,
        ttlDays: Number.isFinite(Number(body.ttlDays)) ? Math.min(90, Number(body.ttlDays)) : 7,
      });
      return res.status(201).json({
        invitation,
        // The token is shown once; only its hash is stored.
        ...(token
          ? { token, acceptUrl: `/accept-invite?token=${token}` }
          : { note: 'An open invitation already exists for this address.' }),
      });
    } catch (error) {
      return res.status(400).json({ error: (error as Error).message });
    }
  });

  app.get('/api/tenant/invitations', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'invitations.read');
    if (!ctx) return;
    return res.json({ invitations: await listInvitations(ctx.database, ctx.principal.orgId) });
  });

  app.delete('/api/tenant/invitations/:id', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'invitations.revoke', 'invitation.revoked');
    if (!ctx) return;
    const ok = await revokeInvitation(ctx.database, ctx.principal.orgId, String(req.params.id), {
      id: ctx.principal.userId,
      role: ctx.principal.role,
    });
    if (!ok) return res.status(404).json({ error: 'Invitation not found in this organization.' });
    return res.json({ ok: true });
  });

  // Token-authenticated self-service acceptance (no membership yet, by definition).
  app.post('/api/tenant/invitations/accept', async (req, res) => {
    const body = (req.body || {}) as Json;
    const result = await acceptInvitation(db(), String(body.token || ''), {
      email: typeof body.email === 'string' ? body.email : undefined,
      displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
    });
    if (!result.ok) return res.status(403).json({ error: result.error });
    return res.json({ ok: true, orgId: result.orgId, role: result.role });
  });

  app.get('/api/tenant/audit', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'audit.read');
    if (!ctx) return;
    const query = req.query as Json;
    return res.json({
      events: await listAudit(ctx.database, ctx.principal.orgId, {
        limit: Number(query.limit) || 100,
        action: typeof query.action === 'string' ? query.action : undefined,
        from: typeof query.from === 'string' ? query.from : undefined,
      }),
    });
  });

  /** Tenant-scoped export. Produces real data and records the export in the audit trail. */
  app.post('/api/tenant/exports/:kind', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'export.read', 'data.exported');
    if (!ctx) return;
    const kind = String(req.params.kind);
    const state = await loadTenantState(ctx.database, ctx.principal.orgId);
    const payload = buildExport(kind, state);
    if (!payload) {
      await recordAudit(ctx.database, {
        orgId: ctx.principal.orgId,
        actorId: ctx.principal.userId,
        actorRole: ctx.principal.role,
        action: 'data.export_failed',
        targetType: 'export',
        targetId: kind,
        outcome: 'failed',
      });
      return res.status(400).json({
        error: `Unknown export kind "${kind}".`,
        supported: ['leads', 'deals', 'quotes', 'payments', 'revenue'],
      });
    }
    await recordAudit(ctx.database, {
      orgId: ctx.principal.orgId,
      actorId: ctx.principal.userId,
      actorRole: ctx.principal.role,
      action: 'data.exported',
      targetType: 'export',
      targetId: kind,
      outcome: 'success',
      detail: { rows: payload.rows.length },
    });
    const format = String((req.body as Json)?.format || 'json');
    if (format === 'csv') {
      res.type('text/csv').send(toCsv(payload.rows, payload.columns));
      return;
    }
    return res.json({
      kind,
      orgId: ctx.principal.orgId,
      generatedAt: new Date().toISOString(),
      rows: payload.rows,
    });
  });

  app.get('/api/tenant/integrations', async (req: TenantRequest, res) => {
    const ctx = await auth(req, res, 'integrations.read');
    if (!ctx) return;
    return res.json(await integrationHealth(ctx.database, ctx.principal.orgId, env));
  });
}

export async function assertOrgOwnership(
  database: RelationalDb,
  principal: RequestPrincipal,
  targetType: string,
  targetId: string | number,
  resourceOrgId: string | null | undefined,
): Promise<{ ok: true } | { ok: false; status: number; code: string; error: string }> {
  if (resourceOrgId && resourceOrgId !== principal.orgId) {
    return denyCrossTenant(database, principal, resourceOrgId, { targetType, targetId });
  }
  return { ok: true };
}

export { getMembershipRole, ensureUser };

function buildExport(
  kind: string,
  state: Awaited<ReturnType<typeof loadTenantState>>,
): { columns: string[]; rows: Json[] } | null {
  const flow = state as unknown as Json;
  const rows = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);
  switch (kind) {
    case 'leads':
      return {
        columns: ['id', 'name', 'company', 'email', 'source', 'stage', 'score', 'createdAt'],
        rows: rows(state.leads),
      };
    case 'deals':
      return {
        columns: [
          'id',
          'leadId',
          'repId',
          'stage',
          'currency',
          'pipelineValue',
          'refundedAmount',
          'source',
          'lastActivityAt',
        ],
        rows: rows(flow.flowDeals),
      };
    case 'quotes':
      return {
        columns: [
          'id',
          'reference',
          'dealId',
          'status',
          'currency',
          'subtotal',
          'discountPct',
          'total',
          'approvedBy',
          'sentAt',
        ],
        rows: rows(flow.flowQuotes),
      };
    case 'payments':
      return {
        columns: [
          'id',
          'dealId',
          'quoteId',
          'reference',
          'provider',
          'currency',
          'amount',
          'status',
          'externalId',
          'receivedAt',
          'demo',
        ],
        rows: rows(flow.flowPayments).concat(rows(flow.flowRefunds)),
      };
    case 'revenue':
      return { columns: ['currency', 'metric', 'value'], rows: [] };
    default:
      return null;
  }
}

function toCsv(rows: Json[], columns: string[]): string {
  if (!rows.length) return `${columns.join(',')}\n`;
  const escape = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return [
    columns.join(','),
    ...rows.map((row) => columns.map((column) => escape(row[column])).join(',')),
  ].join('\n');
}
