import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RelationalDb } from '../../server/db/relational.ts';
import type { RouteContext } from '../../server/routes/context.ts';
import { recordAudit } from '../../server/tenant/audit.ts';
import { requirePermission, resolvePrincipal, type RequestPrincipal } from '../../server/tenant/context.ts';
import { loadTenantState, saveTenantState } from '../../server/tenant/store.ts';
import { createFlowRouteRunner } from '../../server/salesflow/routeRunner.ts';
import type { EcosystemState } from '../../src/types.ts';

vi.mock('../../server/tenant/audit.ts', () => ({ recordAudit: vi.fn() }));
vi.mock('../../server/tenant/context.ts', () => ({
  resolvePrincipal: vi.fn(),
  requirePermission: vi.fn(),
}));
vi.mock('../../server/tenant/store.ts', () => ({ loadTenantState: vi.fn(), saveTenantState: vi.fn() }));

const db = {} as RelationalDb;
const ctx = { salesEnv: {} } as RouteContext;
const state = {} as EcosystemState;
const principal: RequestPrincipal = {
  userId: 'user-a',
  email: 'owner@example.test',
  displayName: 'Test Owner',
  orgId: 'org-a',
  orgName: 'Organization A',
  orgSlug: 'organization-a',
  role: 'owner',
  via: 'bearer',
  availableOrgs: [],
  permissions: ['leads.read', 'leads.create'],
};
const audit = { action: 'lead.captured', targetType: 'lead', targetId: 12 };

function fixture() {
  const req = { body: { orgId: 'org-b' } } as Request;
  const status = vi.fn();
  const json = vi.fn();
  const res = { status, json } as unknown as Response;
  status.mockReturnValue(res);
  return { req, res, status, json, run: createFlowRouteRunner(ctx, () => db) };
}

describe('shared Salesflow route runner', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(resolvePrincipal).mockResolvedValue({ ok: true, principal });
    vi.mocked(requirePermission).mockResolvedValue({ ok: true });
    vi.mocked(loadTenantState).mockResolvedValue(state);
  });

  it('rejects unauthenticated requests before checking permissions or loading tenant state', async () => {
    vi.mocked(resolvePrincipal).mockResolvedValue({
      ok: false,
      status: 401,
      code: 'unauthorized',
      error: 'Authentication required.',
    });
    const { req, res, status, json, run } = fixture();
    const handler = vi.fn();

    await run(req, res, 'leads.create', handler, { write: true, audit });

    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith({ error: 'Authentication required.', code: 'unauthorized' });
    expect(requirePermission).not.toHaveBeenCalled();
    expect(loadTenantState).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(saveTenantState).not.toHaveBeenCalled();
  });

  it('enforces the route permission before allowing tenant state access', async () => {
    vi.mocked(requirePermission).mockResolvedValue({
      ok: false,
      status: 403,
      code: 'forbidden',
      error: 'Permission denied.',
    });
    const { req, res, status, json, run } = fixture();
    const handler = vi.fn();

    await run(req, res, 'leads.create', handler, { write: true, audit });

    expect(requirePermission).toHaveBeenCalledWith(db, principal, 'leads.create', audit);
    expect(status).toHaveBeenCalledWith(403);
    expect(json).toHaveBeenCalledWith({ error: 'Permission denied.', code: 'forbidden' });
    expect(loadTenantState).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
    expect(saveTenantState).not.toHaveBeenCalled();
  });

  it('uses the authenticated organization for reads, writes and audit, not the request body', async () => {
    const { req, res, status, json, run } = fixture();
    const handler = vi.fn(() => ({ status: 201, body: { id: 12 } }));

    await run(req, res, 'leads.create', handler, { write: true, audit });

    expect(resolvePrincipal).toHaveBeenCalledWith(db, req, { env: ctx.salesEnv });
    expect(loadTenantState).toHaveBeenCalledWith(db, principal.orgId);
    expect(handler).toHaveBeenCalledWith(state, { db, principal });
    expect(saveTenantState).toHaveBeenCalledWith(db, principal.orgId, state);
    expect(recordAudit).toHaveBeenCalledWith(db, {
      ...audit,
      orgId: principal.orgId,
      actorId: principal.userId,
      actorRole: principal.role,
      outcome: 'success',
    });
    const order = [
      vi.mocked(resolvePrincipal).mock.invocationCallOrder[0],
      vi.mocked(requirePermission).mock.invocationCallOrder[0],
      vi.mocked(loadTenantState).mock.invocationCallOrder[0],
      handler.mock.invocationCallOrder[0],
      vi.mocked(saveTenantState).mock.invocationCallOrder[0],
      vi.mocked(recordAudit).mock.invocationCallOrder[0],
    ];
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(status).toHaveBeenCalledWith(201);
    expect(json).toHaveBeenCalledWith({ id: 12 });
  });

  it('still authenticates permission-free endpoints and avoids writes for read-only handlers', async () => {
    const { req, res, status, json, run } = fixture();
    const handler = vi.fn(() => ({ body: { ok: true } }));

    await run(req, res, null, handler);

    expect(resolvePrincipal).toHaveBeenCalledWith(db, req, { env: ctx.salesEnv });
    expect(requirePermission).not.toHaveBeenCalled();
    expect(loadTenantState).toHaveBeenCalledWith(db, principal.orgId);
    expect(handler).toHaveBeenCalledWith(state, { db, principal });
    expect(saveTenantState).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(200);
    expect(json).toHaveBeenCalledWith({ ok: true });
  });

  it('audits thrown handler errors without saving partial tenant state', async () => {
    const { req, res, status, json, run } = fixture();
    const handler = vi.fn(async () => {
      throw new Error('Fixture failure');
    });

    await run(req, res, 'leads.create', handler, { write: true, audit });

    expect(saveTenantState).not.toHaveBeenCalled();
    expect(recordAudit).toHaveBeenCalledWith(db, {
      ...audit,
      orgId: principal.orgId,
      actorId: principal.userId,
      actorRole: principal.role,
      outcome: 'failed',
    });
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ error: 'Fixture failure' });
  });
});
