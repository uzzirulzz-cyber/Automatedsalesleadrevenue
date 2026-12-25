// tests/tenant/foundation.test.ts — control plane: roles, invitations, audit,
// migration safety for existing records, and backup/restore verification.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyMigrations,
  dumpDatabase,
  integrityCheck,
  openSqliteDatabase,
  restoreDatabase,
  tableRowCount,
  closeRelationalDatabases,
} from '../../server/db/relational.ts';
import { listAudit, recordAudit } from '../../server/tenant/audit.ts';
import { denyCrossTenant, requirePermission, resolvePrincipal } from '../../server/tenant/context.ts';
import {
  acceptInvitation,
  addMember,
  bootstrapTenantFoundation,
  createInvitation,
  createOrg,
  createPrincipal,
  ensureUser,
  findPrincipal,
  getMembershipRole,
  listInvitations,
  listMembers,
  listOrgsForUser,
  removeMember,
  revokeInvitation,
  setMemberRole,
} from '../../server/tenant/identity.ts';
import {
  ensureTenantState,
  loadTenantState,
  loadTenantStateSnapshot,
  saveTenantState,
  saveTenantStateIfVersion,
  tenantStateMeta,
} from '../../server/tenant/store.ts';
import { can, capabilities, ROLE_PERMISSIONS } from '../../server/tenant/roles.ts';
import { createDefaultState } from '../../server/db.ts';
import { ACCESS_COOKIE, createSession } from '../../server/worker/auth.ts';

function tempPath(name: string): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'playbeat-tenant-')), name);
}

async function migrated(label: string) {
  const file = tempPath(`${label}.sqlite`);
  const db = openSqliteDatabase(file);
  const result = await applyMigrations(db);
  return { db, file, result };
}

afterEach(() => {
  closeRelationalDatabases();
});

describe('relational bootstrap and migration safety', () => {
  it('applies the control plane on a fresh database and is idempotent', async () => {
    const { db, result } = await migrated('fresh');

    expect(result.applied.length).toBeGreaterThanOrEqual(4);
    expect(result.applied.some((name) => name.includes('enterprise_control_plane'))).toBe(true);

    const again = await applyMigrations(db);
    expect(again.applied).toEqual([]);
    expect(again.skipped.length).toBe(result.applied.length);
  });

  it('preserves pre-existing rows when the enterprise migration is applied', async () => {
    const file = tempPath('legacy.sqlite');
    const db = openSqliteDatabase(file);
    // Simulate a database that already carries production workspace data.
    await db.exec(
      `CREATE TABLE ecosystem_state (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)`,
    );
    const raw = (db as unknown as { db: { exec(sql: string): void } }).db;
    raw.exec(
      `INSERT INTO ecosystem_state (key, value, updated_at) VALUES ('default', '{"leads":[1,2,3]}', '2026-01-01T00:00:00.000Z')`,
    );

    await applyMigrations(db);

    expect(await tableRowCount(db, 'ecosystem_state')).toBe(1);
    const row = await db
      .prepare('SELECT value FROM ecosystem_state WHERE key = ?')
      .bind('default')
      .first<{ value: string }>();
    expect(row?.value).toBe('{"leads":[1,2,3]}');
    expect(await tableRowCount(db, 'orgs')).toBe(0);
  });

  it('rolls back a failing migration instead of half-applying it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playbeat-migrations-'));
    fs.writeFileSync(path.join(dir, '0001_good.sql'), 'CREATE TABLE good_t (a TEXT);');
    fs.writeFileSync(
      path.join(dir, '0002_bad.sql'),
      'CREATE TABLE ok_t (a TEXT); INSERT INTO nope (a) VALUES (1);',
    );
    const db = openSqliteDatabase(tempPath('rollback.sqlite'));

    await expect(applyMigrations(db, dir)).rejects.toThrow(/0002_bad\.sql/);

    expect(await tableRowCount(db, 'good_t')).toBe(0);
    expect(await db.prepare(`SELECT name FROM sqlite_master WHERE name = 'ok_t'`).all()).toEqual({
      results: [],
    });
    const recorded = (await db.prepare('SELECT name FROM schema_migrations').all()).results.map((row) =>
      String(row.name),
    );
    expect(recorded).toEqual(['0001_good.sql']);
  });
});

async function seededFoundation() {
  const { db } = await migrated('foundation');
  const boot = await bootstrapTenantFoundation(db, {
    ownerEmail: 'owner@a.example',
    adminToken: 'tok-owner-a',
  });
  const orgB = await createOrg(db, { name: 'Beta Industries', slug: 'beta', baseCurrency: 'EUR' });
  const betaOwner = await ensureUser(db, { email: 'owner@b.example', displayName: 'Beta Owner' });
  await addMember(db, orgB.id, betaOwner.id, 'owner');
  await ensureTenantState(db, orgB.id);
  return { db, boot, orgB, betaOwner };
}

describe('organizations, users and roles', () => {
  it('bootstraps one default organization and adopts its legacy document', async () => {
    const { db, boot } = await seededFoundation();
    const legacy = createDefaultState();
    legacy.leads.push({
      id: 1,
      name: 'Legacy',
      company: 'Legacy Co',
      email: 'legacy@a.example',
      phone: '',
      country: 'ID',
      industry: 'Tech',
      stage: 'New',
      score: 10,
      dealValue: 100,
      enriched: false,
      whatsappVerified: false,
      notes: '',
      followUp: '',
      createdAt: '2026-01-01',
      source: 'import',
    });
    await ensureTenantState(db, boot.orgId, JSON.stringify(legacy));

    const state = await loadTenantState(db, boot.orgId);
    expect(state.leads[0].company).toBe('Legacy Co');
    // Re-running bootstrap must not duplicate the organization.
    const again = await bootstrapTenantFoundation(db, { ownerEmail: 'owner@a.example' });
    expect(again.orgId).toBe(boot.orgId);
    expect(again.createdOrg).toBe(false);
  });

  it('enforces the RBAC matrix per role', async () => {
    expect(can('rep', 'leads.create')).toBe(true);
    expect(can('rep', 'quotes.approve')).toBe(false);
    expect(can('rep', 'payments.record')).toBe(false);
    expect(can('manager', 'quotes.approve')).toBe(true);
    expect(can('finance', 'payments.refund')).toBe(true);
    expect(can('finance', 'members.invite')).toBe(false);
    expect(can('viewer', 'leads.create')).toBe(false);
    expect(can('viewer', 'revenue.read')).toBe(true);
    expect(can('admin', 'members.role.set')).toBe(true);
    expect(can(null, 'org.read')).toBe(false);
    expect(ROLE_PERMISSIONS.owner.has('org.update')).toBe(true);
    expect(ROLE_PERMISSIONS.admin.has('org.update')).toBe(false);
    expect(capabilities('owner').length).toBe(capabilities('admin').length + 1);
  });

  it('records a denial in the audit trail and never mutates state', async () => {
    const { db, boot } = await seededFoundation();
    const viewer = await ensureUser(db, { email: 'watcher@a.example' });
    await addMember(db, boot.orgId, viewer.id, 'viewer');
    const principal = {
      userId: viewer.id,
      email: viewer.email,
      displayName: null,
      orgId: boot.orgId,
      orgName: 'PlayBeat Workspace',
      orgSlug: 'default',
      role: 'viewer' as const,
      via: 'bearer' as const,
      availableOrgs: [],
      permissions: capabilities('viewer'),
    };

    const guard = await requirePermission(db, principal, 'payments.record', { action: 'payment.recorded' });
    expect(guard).toMatchObject({ ok: false, status: 403, code: 'forbidden' });

    const events = await listAudit(db, boot.orgId, { action: 'payment.recorded' });
    expect(events[0]).toMatchObject({ outcome: 'denied', actor_role: 'viewer' });
  });

  it('treats another organization row as absent and audits the attempt', async () => {
    const { db, boot, orgB, betaOwner } = await seededFoundation();
    const principal = {
      userId: betaOwner.id,
      email: betaOwner.email,
      displayName: null,
      orgId: orgB.id,
      orgName: 'Beta Industries',
      orgSlug: 'beta',
      role: 'owner' as const,
      via: 'bearer' as const,
      availableOrgs: [],
      permissions: capabilities('owner'),
    };

    const denied = await denyCrossTenant(db, principal, boot.orgId, { targetType: 'deal', targetId: 7 });
    expect(denied).toMatchObject({ ok: false, status: 404, code: 'not_found' });
    const events = await listAudit(db, orgB.id, { action: 'tenant.denied' });
    expect(events[0].outcome).toBe('denied');
    expect(await denyCrossTenant(db, principal, orgB.id, { targetType: 'deal', targetId: 7 })).toEqual({
      ok: true,
    });
  });

  it('protects the last owner from demotion or removal', async () => {
    const { db, boot } = await seededFoundation();
    const owner = (await listMembers(db, boot.orgId))[0];

    expect(
      await setMemberRole(db, boot.orgId, owner.id, 'admin', { id: owner.id, role: 'owner' }),
    ).toMatchObject({
      ok: false,
    });
    expect(await removeMember(db, boot.orgId, owner.id, { id: owner.id, role: 'owner' })).toMatchObject({
      ok: false,
    });

    const second = await ensureUser(db, { email: 'second-owner@a.example' });
    await addMember(db, boot.orgId, second.id, 'owner');
    expect(await setMemberRole(db, boot.orgId, owner.id, 'admin', { id: second.id, role: 'owner' })).toEqual({
      ok: true,
    });
    expect(await getMembershipRole(db, boot.orgId, owner.id)).toBe('admin');
    expect(
      await setMemberRole(db, boot.orgId, owner.id, 'wizard' as never, { id: second.id, role: 'owner' }),
    ).toMatchObject({
      ok: false,
      error: /Unknown role/,
    });
  });

  it('lists only the organizations a user belongs to', async () => {
    const { db, boot, betaOwner } = await seededFoundation();

    expect((await listOrgsForUser(db, betaOwner.id)).map((org) => org.slug)).toEqual(['beta']);
    expect(
      (await listOrgsForUser(db, (await listMembers(db, boot.orgId))[0].id)).map((org) => org.slug),
    ).toEqual(['default']);
  });

  it('binds bearer principals to users and rejects revoked or expired tokens', async () => {
    const { db, boot } = await seededFoundation();
    const user = await ensureUser(db, { email: 'svc@a.example' });
    await addMember(db, boot.orgId, user.id, 'admin');
    const { token, principalId } = await createPrincipal(db, { userId: user.id, label: 'sync job' });

    expect(await findPrincipal(db, token)).toMatchObject({ userId: user.id });
    expect(await findPrincipal(db, 'garbage')).toBeNull();
    await createPrincipal(db, {
      userId: user.id,
      token: 'tok-expiring',
      expiresAt: '2020-01-01T00:00:00.000Z',
    });
    expect(await findPrincipal(db, 'tok-expiring')).toBeNull();

    const { revokePrincipal } = await import('../../server/tenant/identity.ts');
    expect(await revokePrincipal(db, boot.orgId, principalId, { id: user.id, role: 'admin' })).toBe(true);
    expect(await findPrincipal(db, token)).toBeNull();
    expect(await revokePrincipal(db, boot.orgId, 'prn_unknown', { id: user.id, role: 'admin' })).toBe(false);
  });
});

describe('control plane degradation', () => {
  it('answers 503 with a migration hint instead of a raw SQL error when tables are missing', async () => {
    const bare = openSqliteDatabase(tempPath('no-tables.sqlite'));

    const resolution = await resolvePrincipal(bare, {
      headers: { authorization: 'Bearer tok-unknown' },
      query: {},
    });
    expect(resolution).toMatchObject({ ok: false, status: 503, code: 'control_plane_unavailable' });
    if (!resolution.ok) expect(resolution.error).toMatch(/migrations/);
  });

  it('still returns the authorization decision when the audit write cannot happen', async () => {
    const bare = openSqliteDatabase(tempPath('no-audit.sqlite'));
    const principal = {
      userId: 'usr_1',
      email: 'a@b.example',
      displayName: null,
      orgId: 'org_1',
      orgName: 'X',
      orgSlug: 'x',
      role: 'viewer' as const,
      via: 'bearer' as const,
      availableOrgs: [],
      permissions: [],
    };

    expect(await requirePermission(bare, principal, 'payments.record')).toMatchObject({
      ok: false,
      status: 403,
    });
  });
});

describe('invitations', () => {
  it('issues a single-use hashed token, supports expiry and revocation', async () => {
    const { db, boot } = await seededFoundation();
    const admin = (await listMembers(db, boot.orgId))[0];

    await expect(
      createInvitation(db, { orgId: boot.orgId, email: 'nope', role: 'rep', invitedBy: admin.id }),
    ).rejects.toThrow(/valid email/);
    await expect(
      createInvitation(db, { orgId: boot.orgId, email: 'x@y.example', role: 'owner', invitedBy: admin.id }),
    ).rejects.toThrow(/Ownership/);

    const { invitation, token } = await createInvitation(db, {
      orgId: boot.orgId,
      email: 'New.Hire@A.example',
      role: 'rep',
      invitedBy: admin.id,
      invitedByRole: 'owner',
    });
    expect(token).toBeTruthy();
    expect(invitation.email).toBe('new.hire@a.example');
    // The stored value is a hash, never the token.
    const stored = await db
      .prepare('SELECT token_hash FROM org_invitations WHERE id = ?')
      .bind(invitation.id)
      .first<{ token_hash: string }>();
    expect(stored!.token_hash).not.toBe(token);
    expect(stored!.token_hash).toHaveLength(64);
    // Re-inviting the same address returns the live invitation without a new token.
    expect(
      (
        await createInvitation(db, {
          orgId: boot.orgId,
          email: 'new.hire@a.example',
          role: 'rep',
          invitedBy: admin.id,
        })
      ).token,
    ).toBe('');

    expect(await acceptInvitation(db, 'wrong-token')).toMatchObject({ ok: false, error: /not valid/ });
    expect(await acceptInvitation(db, token, { email: 'someone.else@a.example' })).toMatchObject({
      ok: false,
      error: /different address/,
    });

    const accepted = await acceptInvitation(db, token, {
      email: 'new.hire@a.example',
      displayName: 'New Hire',
    });
    expect(accepted).toMatchObject({ ok: true, orgId: boot.orgId, role: 'rep' });
    expect(accepted.ok ? await getMembershipRole(db, boot.orgId, accepted.userId!) : null).toBe('rep');
    expect(await acceptInvitation(db, token)).toMatchObject({ ok: false, error: /already accepted/ });

    const second = await createInvitation(db, {
      orgId: boot.orgId,
      email: 'gone@a.example',
      role: 'viewer',
      invitedBy: admin.id,
    });
    expect(
      await revokeInvitation(db, boot.orgId, second.invitation.id, { id: admin.id, role: 'owner' }),
    ).toBe(true);
    expect(await acceptInvitation(db, second.token)).toMatchObject({ ok: false, error: /revoked/ });
    expect(await revokeInvitation(db, boot.orgId, 'inv_missing', { id: admin.id, role: 'owner' })).toBe(
      false,
    );

    const stale = await createInvitation(db, {
      orgId: boot.orgId,
      email: 'stale@a.example',
      role: 'rep',
      invitedBy: admin.id,
      ttlDays: -1,
    });
    expect(await acceptInvitation(db, stale.token)).toMatchObject({ ok: false, error: /expired/ });

    expect((await listInvitations(db, boot.orgId)).length).toBeGreaterThanOrEqual(3);
    const events = await listAudit(db, boot.orgId, { limit: 100 });
    expect(events.map((event) => event.action)).toEqual(
      expect.arrayContaining([
        'invitation.created',
        'invitation.accepted',
        'invitation.revoked',
        'member.added',
      ]),
    );
  });
});

describe('Worker tenant principal authentication', () => {
  it('validates the exact Worker PIN session and rejects legacy PIN or missing cookies', async () => {
    const { db, boot } = await seededFoundation();
    const env = {
      CLOUDFLARE_WORKER: 'true',
      PLAYBEAT_PIN: 'worker-pin-test-fixture',
      SITE_PIN: 'legacy-another-pin-test-fixture',
    };
    const valid = await createSession(env.PLAYBEAT_PIN);
    const result = await resolvePrincipal(
      db,
      { headers: { cookie: `${ACCESS_COOKIE}=${valid}` } },
      { env },
    );
    expect(result).toMatchObject({
      ok: true,
      principal: { orgId: boot.orgId, role: 'owner', via: 'workspace-session' },
    });

    const legacy = await createSession(env.SITE_PIN);
    for (const cookie of [`${ACCESS_COOKIE}=${legacy}`, '', `${ACCESS_COOKIE}=invalid`]) {
      const denied = await resolvePrincipal(db, { headers: { cookie } }, { env });
      expect(denied).toMatchObject({ ok: false, status: 401, code: 'unauthorized' });
    }
  });
});

describe('tenant state isolation and backup/restore', () => {
  it('keeps two organization documents independent', async () => {
    const { db, boot, orgB } = await seededFoundation();
    await ensureTenantState(db, boot.orgId);

    const alpha = await loadTenantState(db, boot.orgId);
    alpha.leads.push({
      ...createDefaultState().leads[0]!,
      id: 9001,
      company: 'Alpha Only',
      email: 'a@a.example',
    } as never);
    await saveTenantState(db, boot.orgId, alpha);

    const beta = await loadTenantState(db, orgB.id);
    expect(beta.leads.find((lead) => lead.company === 'Alpha Only')).toBeUndefined();

    const meta = await tenantStateMeta(db, boot.orgId);
    expect(meta!.version).toBe(2);
    expect((await tenantStateMeta(db, orgB.id))!.version).toBe(1);
    await expect(saveTenantState(db, boot.orgId, { nonsense: true } as never)).rejects.toThrow(/malformed/);
  });

  it('rejects a stale reconciliation version instead of losing a concurrent tenant update', async () => {
    const { db, boot } = await seededFoundation();
    const first = await loadTenantStateSnapshot(db, boot.orgId);
    const second = await loadTenantStateSnapshot(db, boot.orgId);
    first.state.settings.organization = 'First update';
    second.state.settings.organization = 'Stale update';
    expect(await saveTenantStateIfVersion(db, boot.orgId, first.state, first.version)).toBe(true);
    expect(await saveTenantStateIfVersion(db, boot.orgId, second.state, second.version)).toBe(false);
    expect((await loadTenantState(db, boot.orgId)).settings.organization).toBe('First update');
  });

  it('backs up and restores a tenant database with integrity intact', async () => {
    const { db, boot, orgB } = await seededFoundation();
    await ensureTenantState(db, boot.orgId);
    await recordAudit(db, {
      orgId: boot.orgId,
      action: 'payment.recorded',
      outcome: 'success',
      targetType: 'payment',
      targetId: 1,
    });
    const dump = await dumpDatabase(db);
    const dumpFile = tempPath('backup.sql');
    fs.writeFileSync(dumpFile, dump, 'utf8');

    // The dump is self-contained: it restores into an empty database file.
    const restored = openSqliteDatabase(tempPath('restored.sqlite'));
    await restoreDatabase(restored, fs.readFileSync(dumpFile, 'utf8'));

    expect(await integrityCheck(restored)).toBe('ok');
    expect(await tableRowCount(restored, 'orgs')).toBe(2);
    expect(await tableRowCount(restored, 'audit_events')).toBe(await tableRowCount(db, 'audit_events'));
    const restoredOrgs = (await restored.prepare('SELECT slug FROM orgs ORDER BY slug').all()).results.map(
      (row) => String(row.slug),
    );
    expect(restoredOrgs).toEqual(['beta', 'default']);
    const state = await loadTenantState(restored, orgB.id);
    expect(Array.isArray(state.leads)).toBe(true);
    await expect(dumpDatabase({ dialect: 'd1' } as never)).rejects.toThrow(/SQLite/);
  });
});
