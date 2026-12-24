// server/tenant/identity.ts — organizations, users, role membership, invitations and
// machine principals. All tenant isolation starts here: a request is only ever given
// the organization rows its principal is a member of.

import crypto from 'node:crypto';
import type { RelationalDb } from '../db/relational.ts';
import { can, type Role, isRole, ROLES } from './roles.ts';
import { recordAudit } from './audit.ts';

export interface OrgRecord {
  id: string;
  name: string;
  slug: string;
  base_currency: string;
  status: string;
  created_at: string;
}

export interface UserRecord {
  id: string;
  email: string;
  display_name: string | null;
  status: string;
  created_at: string;
}

export interface MemberRow extends UserRecord {
  role: Role;
  member_updated_at: string;
}

export interface InvitationRow {
  id: string;
  org_id: string;
  email: string;
  role: Role;
  invited_by: string;
  created_at: string;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
}

function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function hash(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export async function createOrg(
  db: RelationalDb,
  input: { name: string; slug?: string; baseCurrency?: string },
): Promise<OrgRecord> {
  const name = input.name.trim().slice(0, 120);
  if (!name) throw new Error('Organization name is required.');
  const slug = (input.slug?.trim().toLowerCase() || name.toLowerCase().replace(/[^a-z0-9]+/g, '-')).replace(
    /^-|-$/g,
    '',
  );
  const org: OrgRecord = {
    id: id('org'),
    name,
    slug: slug.slice(0, 60),
    base_currency: (input.baseCurrency || 'USD').toUpperCase(),
    status: 'active',
    created_at: new Date().toISOString(),
  };
  await db
    .prepare('INSERT INTO orgs (id, name, slug, base_currency, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(org.id, org.name, org.slug, org.base_currency, org.status, org.created_at)
    .run();
  return org;
}

export async function getOrg(db: RelationalDb, idOrSlug: string): Promise<OrgRecord | null> {
  const { results } = await db
    .prepare('SELECT * FROM orgs WHERE id = ? OR slug = ?')
    .bind(idOrSlug, idOrSlug)
    .all<OrgRecord>();
  return results[0] ?? null;
}

export async function ensureUser(
  db: RelationalDb,
  input: { email: string; displayName?: string },
): Promise<UserRecord> {
  const email = normalizeEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('A valid email address is required.');
  const existing = (await db.prepare('SELECT * FROM users WHERE email = ?').bind(email).all<UserRecord>())
    .results[0];
  if (existing) {
    if (input.displayName && existing.display_name !== input.displayName) {
      await db
        .prepare('UPDATE users SET display_name = ? WHERE id = ?')
        .bind(input.displayName.slice(0, 120), existing.id)
        .run();
      existing.display_name = input.displayName.slice(0, 120);
    }
    return existing;
  }
  const user: UserRecord = {
    id: id('usr'),
    email,
    display_name: input.displayName?.slice(0, 120) ?? null,
    status: 'active',
    created_at: new Date().toISOString(),
  };
  await db
    .prepare('INSERT INTO users (id, email, display_name, status, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(user.id, user.email, user.display_name, user.status, user.created_at)
    .run();
  return user;
}

export async function addMember(
  db: RelationalDb,
  orgId: string,
  userId: string,
  role: Role,
  actor?: { id?: string | null; role?: Role | null },
): Promise<void> {
  if (!isRole(role)) throw new Error(`Unknown role "${String(role)}".`);
  const ts = new Date().toISOString();
  const existing = await db
    .prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
    .bind(orgId, userId)
    .first<{ role: Role }>();
  if (existing) {
    await db
      .prepare('UPDATE org_members SET role = ?, updated_at = ? WHERE org_id = ? AND user_id = ?')
      .bind(role, ts, orgId, userId)
      .run();
  } else {
    await db
      .prepare(
        'INSERT INTO org_members (org_id, user_id, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(orgId, userId, role, ts, ts)
      .run();
  }
  await recordAudit(db, {
    orgId,
    actorId: actor?.id ?? null,
    actorRole: actor?.role ?? null,
    action: existing ? 'member.role.changed' : 'member.added',
    targetType: 'member',
    targetId: userId,
    outcome: 'success',
    detail: { role, previousRole: existing?.role ?? null },
  });
}

export async function listMembers(db: RelationalDb, orgId: string): Promise<MemberRow[]> {
  const { results } = await db
    .prepare(
      `SELECT u.*, m.role, m.updated_at AS member_updated_at
       FROM org_members m JOIN users u ON u.id = m.user_id
       WHERE m.org_id = ? ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.email`,
    )
    .bind(orgId)
    .all<MemberRow>();
  return results;
}

export async function getMembershipRole(
  db: RelationalDb,
  orgId: string,
  userId: string,
): Promise<Role | null> {
  const row = await db
    .prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
    .bind(orgId, userId)
    .first<{ role: Role }>();
  return row?.role ?? null;
}

async function countOwners(db: RelationalDb, orgId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'owner'`)
    .bind(orgId)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function setMemberRole(
  db: RelationalDb,
  orgId: string,
  userId: string,
  role: Role,
  actor: { id: string; role: Role },
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isRole(role)) return { ok: false, error: `Unknown role "${String(role)}".` };
  const current = await getMembershipRole(db, orgId, userId);
  if (!current) return { ok: false, error: 'Member not found in this organization.' };
  if (current === 'owner' && role !== 'owner' && (await countOwners(db, orgId)) < 2) {
    return { ok: false, error: 'Refusing to demote the last owner of the organization.' };
  }
  await addMember(db, orgId, userId, role, actor);
  return { ok: true };
}

export async function removeMember(
  db: RelationalDb,
  orgId: string,
  userId: string,
  actor: { id: string; role: Role },
): Promise<{ ok: true } | { ok: false; error: string }> {
  const current = await getMembershipRole(db, orgId, userId);
  if (!current) return { ok: false, error: 'Member not found in this organization.' };
  if (current === 'owner' && (await countOwners(db, orgId)) < 2) {
    return { ok: false, error: 'Refusing to remove the last owner of the organization.' };
  }
  await db.prepare('DELETE FROM org_members WHERE org_id = ? AND user_id = ?').bind(orgId, userId).run();
  await recordAudit(db, {
    orgId,
    actorId: actor.id,
    actorRole: actor.role,
    action: 'member.removed',
    targetType: 'member',
    targetId: userId,
    outcome: 'success',
    detail: { role: current },
  });
  return { ok: true };
}

export async function listOrgsForUser(
  db: RelationalDb,
  userId: string,
): Promise<Array<OrgRecord & { role: Role }>> {
  const { results } = await db
    .prepare(
      'SELECT o.*, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.created_at',
    )
    .bind(userId)
    .all<OrgRecord & { role: Role }>();
  return results;
}

export interface InvitationResult {
  invitation: InvitationRow;
  token: string;
}

export async function createInvitation(
  db: RelationalDb,
  input: {
    orgId: string;
    email: string;
    role: Role;
    invitedBy: string;
    invitedByRole?: Role;
    ttlDays?: number;
  },
): Promise<InvitationResult> {
  const email = normalizeEmail(input.email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    throw new Error('Invitation needs a valid email address.');
  if (!isRole(input.role)) throw new Error(`Unknown role "${String(input.role)}".`);
  if (input.role === 'owner') throw new Error('Ownership is transferred directly, not by invitation.');
  const existing = (
    await db
      .prepare('SELECT * FROM org_invitations WHERE org_id = ? AND email = ?')
      .bind(input.orgId, email)
      .all<InvitationRow>()
  ).results[0];
  if (
    existing &&
    !existing.accepted_at &&
    !existing.revoked_at &&
    existing.expires_at > new Date().toISOString()
  ) {
    return { invitation: existing, token: '' };
  }
  const token = crypto.randomBytes(24).toString('base64url');
  const invitation: InvitationRow = {
    id: id('inv'),
    org_id: input.orgId,
    email,
    role: input.role,
    invited_by: input.invitedBy,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + (input.ttlDays ?? 7) * 86_400_000).toISOString(),
    accepted_at: null,
    revoked_at: null,
  };
  await db
    .prepare(
      `INSERT INTO org_invitations (id, org_id, email, role, token_hash, invited_by, created_at, expires_at, accepted_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
       ON CONFLICT (org_id, email) DO UPDATE SET
         role = excluded.role, token_hash = excluded.token_hash, invited_by = excluded.invited_by,
         created_at = excluded.created_at, expires_at = excluded.expires_at, accepted_at = NULL, revoked_at = NULL`,
    )
    .bind(
      invitation.id,
      invitation.org_id,
      invitation.email,
      invitation.role,
      hash(token),
      invitation.invited_by,
      invitation.created_at,
      invitation.expires_at,
    )
    .run();
  await recordAudit(db, {
    orgId: input.orgId,
    actorId: input.invitedBy,
    actorRole: input.invitedByRole ?? null,
    action: 'invitation.created',
    targetType: 'invitation',
    targetId: invitation.id,
    outcome: 'success',
    detail: { role: invitation.role },
  });
  return { invitation, token };
}

export async function listInvitations(db: RelationalDb, orgId: string): Promise<InvitationRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM org_invitations WHERE org_id = ? ORDER BY created_at DESC LIMIT 200')
    .bind(orgId)
    .all<InvitationRow>();
  return results;
}

export async function revokeInvitation(
  db: RelationalDb,
  orgId: string,
  invitationId: string,
  actor: { id: string; role: Role },
): Promise<boolean> {
  const row = (
    await db
      .prepare('SELECT * FROM org_invitations WHERE org_id = ? AND id = ?')
      .bind(orgId, invitationId)
      .all<InvitationRow>()
  ).results[0];
  if (!row) return false;
  await db
    .prepare('UPDATE org_invitations SET revoked_at = ? WHERE org_id = ? AND id = ?')
    .bind(new Date().toISOString(), orgId, invitationId)
    .run();
  await recordAudit(db, {
    orgId,
    actorId: actor.id,
    actorRole: actor.role,
    action: 'invitation.revoked',
    targetType: 'invitation',
    targetId: invitationId,
    outcome: 'success',
  });
  return true;
}

export interface AcceptResult {
  ok: boolean;
  error?: string;
  orgId?: string;
  userId?: string;
  role?: Role;
}

export async function acceptInvitation(
  db: RelationalDb,
  token: string,
  profile?: { email?: string; displayName?: string },
): Promise<AcceptResult> {
  const row = (
    await db
      .prepare('SELECT * FROM org_invitations WHERE token_hash = ?')
      .bind(hash(String(token || '')))
      .all<InvitationRow & { token_hash: string }>()
  ).results[0];
  if (!row) return { ok: false, error: 'Invitation token is not valid.' };
  if (row.revoked_at) return { ok: false, error: 'Invitation was revoked.' };
  if (row.accepted_at) return { ok: false, error: 'Invitation was already accepted.' };
  if (row.expires_at <= new Date().toISOString()) return { ok: false, error: 'Invitation has expired.' };
  const email = normalizeEmail(profile?.email) || row.email;
  if (email !== row.email) return { ok: false, error: `This invitation was issued to a different address.` };

  const user = await ensureUser(db, { email, displayName: profile?.displayName });
  await addMember(db, row.org_id, user.id, row.role, { id: user.id, role: row.role });
  await db
    .prepare('UPDATE org_invitations SET accepted_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.id)
    .run();
  await recordAudit(db, {
    orgId: row.org_id,
    actorId: user.id,
    actorRole: row.role,
    action: 'invitation.accepted',
    targetType: 'invitation',
    targetId: row.id,
    outcome: 'success',
    detail: { role: row.role },
  });
  return { ok: true, orgId: row.org_id, userId: user.id, role: row.role };
}

export async function createPrincipal(
  db: RelationalDb,
  input: { userId: string; label?: string; token?: string; expiresAt?: string | null },
): Promise<{ principalId: string; token: string }> {
  const token = input.token ?? `pbadm_${crypto.randomBytes(32).toString('hex')}`;
  const principalId = id('prn');
  await db
    .prepare(
      `INSERT INTO auth_principals (id, user_id, label, credential_hash, created_at, expires_at, last_used_at, revoked_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`,
    )
    .bind(
      principalId,
      input.userId,
      input.label?.slice(0, 120) ?? null,
      hash(token),
      new Date().toISOString(),
      input.expiresAt ?? null,
    )
    .run();
  return { principalId, token };
}

export interface PrincipalMatch {
  userId: string;
  principalId: string;
}

export async function findPrincipal(db: RelationalDb, token: string): Promise<PrincipalMatch | null> {
  const row = (
    await db
      .prepare('SELECT * FROM auth_principals WHERE credential_hash = ?')
      .bind(hash(String(token || '')))
      .all<{ user_id: string; id: string; expires_at: string | null; revoked_at: string | null }>()
  ).results[0];
  if (!row || row.revoked_at) return null;
  if (row.expires_at && row.expires_at <= new Date().toISOString()) return null;
  await db
    .prepare('UPDATE auth_principals SET last_used_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.id)
    .run();
  return { userId: row.user_id, principalId: row.id };
}

export async function revokePrincipal(
  db: RelationalDb,
  orgId: string,
  principalId: string,
  actor: { id: string; role: Role },
): Promise<boolean> {
  const row = (
    await db
      .prepare(
        'SELECT p.id FROM auth_principals p JOIN org_members m ON m.user_id = p.user_id WHERE p.id = ? AND m.org_id = ?',
      )
      .bind(principalId, orgId)
      .all<{ id: string }>()
  ).results[0];
  if (!row) return false;
  await db
    .prepare('UPDATE auth_principals SET revoked_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), principalId)
    .run();
  await recordAudit(db, {
    orgId,
    actorId: actor.id,
    actorRole: actor.role,
    action: 'principal.revoked',
    targetType: 'principal',
    targetId: principalId,
    outcome: 'success',
  });
  return true;
}

export interface BootstrapResult {
  orgId: string;
  ownerId: string;
  createdOrg: boolean;
  defaultOrgSlug: string;
}

/**
 * Idempotent foundation setup: one default organization plus an owner user, so the
 * existing single-workspace deployment keeps working while per-tenant storage exists.
 * The legacy workspace document is adopted as the default organization's state.
 */
export async function bootstrapTenantFoundation(
  db: RelationalDb,
  options: {
    orgSlug?: string;
    orgName?: string;
    ownerEmail?: string;
    adminToken?: string;
    initialStateJson?: string;
  } = {},
): Promise<BootstrapResult> {
  const slug = options.orgSlug || 'default';
  const existing = await getOrg(db, slug);
  const ownerEmail = normalizeEmail(options.ownerEmail) || 'owner@playbeat.local';

  if (existing) {
    const owner = (
      await db
        .prepare(
          'SELECT u.* FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ? AND m.role = ? LIMIT 1',
        )
        .bind(existing.id, 'owner')
        .all<UserRecord>()
    ).results[0];
    const ownerId =
      owner?.id ?? (await ensureUser(db, { email: ownerEmail, displayName: 'Workspace Owner' })).id;
    if (!owner) await addMember(db, existing.id, ownerId, 'owner');
    if (options.adminToken) await ensureAdminPrincipal(db, ownerId, options.adminToken);
    return { orgId: existing.id, ownerId, createdOrg: false, defaultOrgSlug: slug };
  }

  const org = await createOrg(db, { name: options.orgName || 'PlayBeat Workspace', slug });
  const owner = await ensureUser(db, { email: ownerEmail, displayName: 'Workspace Owner' });
  await addMember(db, org.id, owner.id, 'owner');
  if (options.adminToken) await ensureAdminPrincipal(db, owner.id, options.adminToken);
  await recordAudit(db, {
    orgId: org.id,
    actorId: owner.id,
    actorRole: 'owner',
    action: 'org.created',
    targetType: 'org',
    targetId: org.id,
    outcome: 'success',
  });
  return { orgId: org.id, ownerId: owner.id, createdOrg: true, defaultOrgSlug: slug };
}

async function ensureAdminPrincipal(db: RelationalDb, userId: string, token: string): Promise<void> {
  const existing = await findPrincipal(db, token);
  if (existing) return;
  await createPrincipal(db, { userId, label: 'legacy ADMIN_TOKEN bearer', token });
}

export function permissionFor(role: Role | null, permission: Parameters<typeof can>[1]): boolean {
  return can(role, permission);
}

export const ALL_ROLES = ROLES;
