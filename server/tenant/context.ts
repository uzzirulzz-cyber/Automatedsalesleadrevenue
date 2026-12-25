// server/tenant/context.ts — turns an incoming request into an authenticated
// principal scoped to exactly one organization, and enforces the RBAC matrix.
//
// The organization is NEVER taken from the client unless the client already proved
// membership of it: a header can select among the caller's own orgs, it cannot
// invent one.

import { getSessionEntry, SESSION_COOKIE_NAME } from '../oauthHelpers.ts';
import { ACCESS_COOKIE, equalStrings, sign } from '../worker/auth.ts';
import { operatorAuthEnabled } from '../operatorAuth.ts';
import type { RelationalDb } from '../db/relational.ts';
import { recordAudit, recordAuditSafe as auditSafely } from './audit.ts';
import {
  addMember,
  ensureUser,
  findPrincipal,
  getMembershipRole,
  getOrg,
  listOrgsForUser,
} from './identity.ts';
import { capabilities, type Permission, type Role, ROLE_PERMISSIONS } from './roles.ts';

export interface RequestPrincipal {
  userId: string;
  email: string;
  displayName: string | null;
  orgId: string;
  orgName: string;
  orgSlug: string;
  role: Role;
  via: 'bearer' | 'oauth-session' | 'workspace-session' | 'dev-fallback';
  availableOrgs: Array<{ orgId: string; slug: string; name: string; role: Role }>;
  permissions: Permission[];
}

export type PrincipalResolution =
  | { ok: true; principal: RequestPrincipal }
  | {
      ok: false;
      status: number;
      code: string;
      error: string;
      availableOrgs?: Array<{ orgId: string; slug: string; name: string; role: Role }>;
    };

interface RequestLike {
  headers: Record<string, string | string[] | undefined> | { get?(name: string): string | null };
  cookies?: Record<string, string | undefined>;
  query?: Record<string, unknown>;
  method?: string;
  path?: string;
  socket?: unknown;
}

function headerValue(req: RequestLike, name: string): string {
  const headers = req.headers as Record<string, string | string[] | undefined>;
  const raw = headers?.[name.toLowerCase()] ?? headers?.[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * The PIN/dev paths act as the workspace owner: resolve that owner from the default
 * organization instead of inventing an identity with no membership.
 */
async function resolveWorkspaceOwnerUserId(db: RelationalDb, defaultOrgSlug: string): Promise<string> {
  const existing = await db
    .prepare(
      `SELECT u.id FROM org_members m
       JOIN orgs o ON o.id = m.org_id
       JOIN users u ON u.id = m.user_id
       WHERE o.slug = ? AND m.role = 'owner' ORDER BY m.created_at LIMIT 1`,
    )
    .bind(defaultOrgSlug)
    .first<{ id: string }>();
  if (existing) return existing.id;

  const org = await getOrg(db, defaultOrgSlug);
  const user = await ensureUser(db, {
    email: `workspace-owner@${defaultOrgSlug}.local`,
    displayName: 'Workspace Owner',
  });
  if (org) await addMember(db, org.id, user.id, 'owner');
  return user.id;
}
async function hasWorkspaceSession(cookieHeader: string, pin: string): Promise<boolean> {
  const cookie = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ACCESS_COOKIE}=`));
  if (!cookie) return false;
  const [expires, providedSignature, ...rest] = cookie.slice(ACCESS_COOKIE.length + 1).split('.');
  if (!expires || !providedSignature || rest.length > 0) return false;
  if (!Number.isFinite(Number(expires)) || Number(expires) <= Math.floor(Date.now() / 1000)) return false;
  return equalStrings(providedSignature, await sign(expires, pin));
}
function cookieValue(
  req: RequestLike & { cookies?: Record<string, string | undefined> },
  name: string,
): string {
  const fromParser = req.cookies?.[name];
  if (typeof fromParser === 'string') return fromParser;
  const header = headerValue(req, 'cookie');
  const match = new RegExp(`(?:^|; )${name}=([^;]*)`).exec(header);
  return match ? decodeURIComponent(match[1]) : '';
}

/**
 * Resolves identity from (in order) a bearer principal, an OAuth session cookie, a
 * Worker workspace-session cookie, or the documented local-dev fallback.
 */
async function resolvePrincipalInner(
  db: RelationalDb,
  req: RequestLike,
  options: { env?: Record<string, unknown>; defaultOrgSlug?: string } = {},
): Promise<PrincipalResolution> {
  const defaultOrgSlug = options.defaultOrgSlug || 'default';
  let userId = '';
  let via: RequestPrincipal['via'] = 'bearer';
  const workerMode =
    options.env?.CLOUDFLARE_WORKER === 'true' || process.env.CLOUDFLARE_WORKER === 'true';

  const authorization = headerValue(req, 'authorization');
  const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (bearer) {
    const matched = await findPrincipal(db, bearer);
    if (!matched)
      return {
        ok: false,
        status: 401,
        code: 'unauthorized',
        error: 'Bearer credential is not a recognized principal.',
      };
    userId = matched.userId;
    via = 'bearer';
  }

  if (!userId) {
    const session = getSessionEntry(cookieValue(req, SESSION_COOKIE_NAME));
    const email = session?.user?.email?.trim();
    if (email) {
      const user = await ensureUser(db, { email, displayName: session?.user?.name || undefined });
      userId = user.id;
      via = 'oauth-session';
    }
  }

  // The Worker PIN layer authenticates the whole workspace; its sessions act as the
  // default organization's owner, matching the access the PIN already grants.
  if (!userId) {
    // The outer Worker gate signs with PLAYBEAT_PIN; validate that exact credential here.
    // SITE_PIN remains a local/Node compatibility option and must not authenticate a Worker.
    const pin = workerMode
      ? typeof options.env?.PLAYBEAT_PIN === 'string'
        ? options.env.PLAYBEAT_PIN
        : process.env.PLAYBEAT_PIN
      : typeof options.env?.SITE_PIN === 'string'
        ? options.env.SITE_PIN
        : process.env.SITE_PIN;
    if (pin && (await hasWorkspaceSession(headerValue(req, 'cookie'), pin))) {
      userId = await resolveWorkspaceOwnerUserId(db, defaultOrgSlug);
      via = 'workspace-session';
    }
  }

  if (!userId) {
    // Local development only. Under enforcement (production, OPERATOR_AUTH_MODE=required)
    // there is no fallback and the request is rejected below.
    if (!workerMode && !operatorAuthEnabled()) {
      userId = await resolveWorkspaceOwnerUserId(db, defaultOrgSlug);
      via = 'dev-fallback';
    } else {
      return {
        ok: false,
        status: 401,
        code: 'unauthorized',
        error: 'Authentication required for tenant-scoped endpoints.',
      };
    }
  }

  const memberships = await listOrgsForUser(db, userId);
  if (!memberships.length) {
    return {
      ok: false,
      status: 403,
      code: 'no_membership',
      error: 'This identity is not a member of any organization.',
    };
  }

  const requested = headerValue(req, 'x-playbeat-org') || String(req.query?.orgId || '').trim();
  let chosen = memberships[0];
  if (requested) {
    const match = memberships.find((org) => org.id === requested || org.slug === requested);
    if (!match) {
      await recordAudit(db, {
        orgId: null,
        actorId: userId,
        action: 'tenant.denied',
        targetType: 'org',
        targetId: requested,
        outcome: 'denied',
        detail: { reason: 'not_a_member' },
      });
      return {
        ok: false,
        status: 403,
        code: 'tenant_denied',
        error: 'That organization is not available to this identity.',
        availableOrgs: memberships.map((row) => ({
          orgId: row.id,
          slug: row.slug,
          name: row.name,
          role: row.role,
        })),
      };
    }
    chosen = match;
  } else if (memberships.length > 1) {
    const fallback = memberships.find((org) => org.slug === defaultOrgSlug);
    chosen = fallback ?? memberships[0];
  }

  const org = await getOrg(db, chosen.id);
  const role = await getMembershipRole(db, chosen.id, userId);
  if (!org || !role)
    return { ok: false, status: 403, code: 'no_membership', error: 'Membership is no longer valid.' };

  const user = await db
    .prepare('SELECT * FROM users WHERE id = ?')
    .bind(userId)
    .first<{ email: string; display_name: string | null }>();
  return {
    ok: true,
    principal: {
      userId,
      email: user?.email || '',
      displayName: user?.display_name ?? null,
      orgId: org.id,
      orgName: org.name,
      orgSlug: org.slug,
      role,
      via,
      availableOrgs: memberships.map((row) => ({
        orgId: row.id,
        slug: row.slug,
        name: row.name,
        role: row.role,
      })),
      permissions: capabilities(role),
    } satisfies RequestPrincipal,
  };
}

export interface GuardFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
}

export type GuardResult = { ok: true } | GuardFailure;

/** RBAC + audit: a denied attempt is recorded, never silently swallowed. */
export async function requirePermission(
  db: RelationalDb,
  principal: RequestPrincipal | null,
  permission: Permission,
  meta: { action?: string; targetType?: string; targetId?: string | number | null } = {},
): Promise<GuardResult> {
  if (!principal) return { ok: false, status: 401, code: 'unauthorized', error: 'Authentication required.' };
  if (!ROLE_PERMISSIONS[principal.role]?.has(permission)) {
    await auditSafely(db, {
      orgId: principal.orgId,
      actorId: principal.userId,
      actorRole: principal.role,
      action: meta.action || `permission.denied.${permission}`,
      targetType: meta.targetType ?? permission,
      targetId: meta.targetId ?? null,
      outcome: 'denied',
      detail: { role: principal.role, permission },
    });
    return {
      ok: false,
      status: 403,
      code: 'forbidden',
      error: `Role "${principal.role}" is not allowed to "${permission}".`,
    };
  }
  return { ok: true };
}

/** Cross-tenant lookup guard: a row from another org is treated as absent (404). */
export async function denyCrossTenant(
  db: RelationalDb,
  principal: RequestPrincipal,
  resourceOrgId: string | null | undefined,
  meta: { targetType: string; targetId: string | number },
): Promise<GuardResult> {
  if (!resourceOrgId || resourceOrgId !== principal.orgId) {
    await auditSafely(db, {
      orgId: principal.orgId,
      actorId: principal.userId,
      actorRole: principal.role,
      action: 'tenant.denied',
      targetType: meta.targetType,
      targetId: meta.targetId,
      outcome: 'denied',
      detail: { reason: 'foreign_org' },
    });
    return {
      ok: false,
      status: 404,
      code: 'not_found',
      error: `${meta.targetType} ${meta.targetId} not found.`,
    };
  }
  return { ok: true };
}

/**
 * Public entry point. A missing or un-migrated control plane answers as an actionable
 * 503 instead of bubbling a raw SQLite/D1 error out of every tenant route.
 */
export async function resolvePrincipal(
  db: RelationalDb,
  req: RequestLike,
  options: { env?: Record<string, unknown>; defaultOrgSlug?: string } = {},
): Promise<PrincipalResolution> {
  try {
    return await resolvePrincipalInner(db, req, options);
  } catch (error) {
    const message = (error as Error)?.message || 'unknown control plane error';
    const missing = /no such table/i.test(message);
    return {
      ok: false,
      status: 503,
      code: 'control_plane_unavailable',
      error: missing
        ? 'Tenant control plane tables are missing. Locally run "npx tsx scripts/tenant-ops.ts migrate"; for the Worker run "wrangler d1 migrations apply DB --remote".'
        : `Tenant control plane query failed: ${message.slice(0, 180)}`,
    };
  }
}
