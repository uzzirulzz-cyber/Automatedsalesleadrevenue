import type { Request, Response } from 'express';
import type { EcosystemState } from '../../src/types.ts';
import { getRelationalDb, type RelationalDb } from '../db/relational.ts';
import type { RouteContext } from '../routes/context.ts';
import { recordAudit } from '../tenant/audit.ts';
import { requirePermission, resolvePrincipal, type RequestPrincipal } from '../tenant/context.ts';
import type { Permission } from '../tenant/roles.ts';
import {
  loadTenantState,
  loadTenantStateSnapshot,
  saveTenantState,
  saveTenantStateIfVersion,
} from '../tenant/store.ts';

interface RunResult {
  status?: number;
  body: unknown;
}

export function createSalesFlowRunner(ctx: RouteContext) {
  /** Auth → RBAC → tenant state load → handler → state save → audit. */
  return async (
    req: Request,
    res: Response,
    permission: Permission | null,
    handler: (
      state: EcosystemState,
      helpers: { db: RelationalDb; principal: RequestPrincipal },
    ) => RunResult | Promise<RunResult>,
    options: {
      write?: boolean;
      optimisticWrite?: boolean;
      audit?: { action: string; targetType?: string; targetId?: string | number | null };
    } = {},
  ): Promise<unknown> => {
    const database = getRelationalDb(ctx.salesEnv);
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

    const snapshot = options.optimisticWrite
      ? await loadTenantStateSnapshot(database, principal.orgId)
      : null;
    const state = snapshot?.state ?? (await loadTenantState(database, principal.orgId));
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

    const status = result.status ?? 200;
    const succeeded = status >= 200 && status < 300;
    if (options.write && succeeded) {
      if (snapshot) {
        if (!(await saveTenantStateIfVersion(database, principal.orgId, state, snapshot.version))) {
          return res
            .status(409)
            .json({ error: 'Workspace changed during reconciliation. Refresh and retry.' });
        }
      } else {
        await saveTenantState(database, principal.orgId, state);
      }
    }
    if (options.audit) {
      await recordAudit(database, {
        orgId: principal.orgId,
        actorId: principal.userId,
        actorRole: principal.role,
        action: options.audit.action,
        targetType: options.audit.targetType,
        targetId: options.audit.targetId ?? null,
        outcome: succeeded ? 'success' : 'failed',
      });
    }
    return res.status(status).json(result.body);
  };
}

export function flowBody(req: Request): Record<string, unknown> {
  return (req.body || {}) as Record<string, unknown>;
}
