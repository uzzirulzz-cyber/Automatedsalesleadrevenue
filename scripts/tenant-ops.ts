#!/usr/bin/env tsx
// scripts/tenant-ops.ts — operator CLI for the enterprise control plane.
//
//   npx tsx scripts/tenant-ops.ts migrate
//   npx tsx scripts/tenant-ops.ts health [--org default]
//   npx tsx scripts/tenant-ops.ts create-org --name "Acme Ltd" --slug acme --currency USD
//   npx tsx scripts/tenant-ops.ts invite --org acme --email rep@acme.example --role rep
//   npx tsx scripts/tenant-ops.ts principal --org acme --email rep@acme.example --label crm-sync
//   npx tsx scripts/tenant-ops.ts members --org acme
//   npx tsx scripts/tenant-ops.ts audit --org acme --limit 20
//   npx tsx scripts/tenant-ops.ts backup --out backups/tenant-YYYYMMDD.sql
//   npx tsx scripts/tenant-ops.ts restore --in backups/tenant-YYYYMMDD.sql --into /tmp/check.sqlite
//   npx tsx scripts/tenant-ops.ts verify-restore --in backups/tenant-YYYYMMDD.sql
//
// Local/Docker uses the SQLite file at PLAYBEAT_SQLITE_PATH (default:
// <data dir>/playbeat-crm.sqlite). In the Worker the same tables live in D1: apply
// migrations with `wrangler d1 migrations apply <binding> --local|--remote` and use the
// Cloudflare backup mechanism for that binding.

import fs from 'node:fs';
import path from 'node:path';
import {
  applyMigrations,
  dumpDatabase,
  integrityCheck,
  openSqliteDatabase,
  restoreDatabase,
  sqliteDatabasePath,
  tableRowCount,
  closeRelationalDatabases,
} from '../server/db/relational.ts';
import {
  addMember,
  bootstrapTenantFoundation,
  createInvitation,
  createOrg,
  createPrincipal,
  ensureUser,
  getOrg,
  listInvitations,
  listMembers,
} from '../server/tenant/identity.ts';
import { listAudit } from '../server/tenant/audit.ts';
import { integrationHealth } from '../server/tenant/health.ts';
import { ensureTenantState } from '../server/tenant/store.ts';
import type { Role } from '../server/tenant/roles.ts';
import type { RelationalDb } from '../server/db/relational.ts';

interface Args {
  command: string;
  flags: Record<string, string>;
}

function parseArgs(argv: string[]): Args {
  const [command = 'help', ...rest] = argv;
  const flags: Record<string, string> = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = rest[index + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        index += 1;
      } else {
        flags[key] = 'true';
      }
    }
  }
  return { command, flags };
}

function requireFlag(flags: Record<string, string>, name: string): string {
  const value = flags[name];
  if (!value) {
    console.error(`Missing required flag --${name}`);
    process.exit(2);
  }
  return value;
}

async function resolveOrg(db: RelationalDb, slugOrId: string): Promise<string> {
  const org = await getOrg(db, slugOrId);
  if (!org) {
    console.error(`Organization "${slugOrId}" not found. Run migrate + create-org first.`);
    process.exit(2);
  }
  return org.id;
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const target = flags.into || sqliteDatabasePath();
  const db = openSqliteDatabase(target);

  switch (command) {
    case 'migrate': {
      const result = await applyMigrations(db);
      const boot = await bootstrapTenantFoundation(db, {
        ownerEmail: flags.email || process.env.OWNER_EMAIL,
        adminToken: process.env.ADMIN_TOKEN ? String(process.env.ADMIN_TOKEN) : undefined,
      });
      await ensureTenantState(db, boot.orgId);
      console.log(
        JSON.stringify(
          {
            database: target,
            migrationsApplied: result.applied,
            migrationsSkipped: result.skipped.length,
            defaultOrgId: boot.orgId,
            defaultOrgCreated: boot.createdOrg,
          },
          null,
          2,
        ),
      );
      break;
    }
    case 'health': {
      const orgId = await resolveOrg(db, flags.org || 'default');
      console.log(
        JSON.stringify(await integrationHealth(db, orgId, process.env as Record<string, unknown>), null, 2),
      );
      break;
    }
    case 'create-org': {
      const org = await createOrg(db, {
        name: requireFlag(flags, 'name'),
        slug: flags.slug,
        baseCurrency: flags.currency,
      });
      await ensureTenantState(db, org.id);
      console.log(JSON.stringify({ org }, null, 2));
      break;
    }
    case 'members': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      console.log(JSON.stringify({ members: await listMembers(db, orgId) }, null, 2));
      break;
    }
    case 'invite': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      const inviter = await ensureUser(db, {
        email: requireFlag(flags, 'from'),
        displayName: 'Operator CLI',
      });
      const { invitation, token } = await createInvitation(db, {
        orgId,
        email: requireFlag(flags, 'email'),
        role: (flags.role || 'rep') as Role,
        invitedBy: inviter.id,
        invitedByRole: 'admin',
        ttlDays: Number(flags.ttlDays) || 7,
      });
      console.log(
        JSON.stringify(
          {
            invitation,
            token,
            accept: `POST /api/tenant/invitations/accept {"token":"${token}","email":"${invitation.email}"}`,
          },
          null,
          2,
        ),
      );
      break;
    }
    case 'invitations': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      console.log(JSON.stringify({ invitations: await listInvitations(db, orgId) }, null, 2));
      break;
    }
    case 'add-member': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      const user = await ensureUser(db, { email: requireFlag(flags, 'email') });
      await addMember(db, orgId, user.id, (flags.role || 'viewer') as Role, { id: user.id, role: 'admin' });
      console.log(
        JSON.stringify({ ok: true, orgId, userId: user.id, role: flags.role || 'viewer' }, null, 2),
      );
      break;
    }
    case 'principal': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      const user = await ensureUser(db, { email: requireFlag(flags, 'email') });
      await addMember(db, orgId, user.id, (flags.role || 'rep') as Role, { id: user.id, role: 'admin' });
      const created = await createPrincipal(db, {
        userId: user.id,
        label: flags.label || 'operator',
        token: flags.token,
      });
      console.log(
        JSON.stringify(
          {
            principalId: created.principalId,
            token: created.token,
            note: 'Store this token as a secret. Only its hash is persisted. Use it as: Authorization: Bearer <token>',
          },
          null,
          2,
        ),
      );
      break;
    }
    case 'audit': {
      const orgId = await resolveOrg(db, requireFlag(flags, 'org'));
      const events = await listAudit(db, orgId, {
        limit: Number(flags.limit) || 50,
        action: flags.action,
        from: flags.from,
      });
      console.log(JSON.stringify({ count: events.length, events }, null, 2));
      break;
    }
    case 'backup': {
      const out = requireFlag(flags, 'out');
      fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
      fs.writeFileSync(out, await dumpDatabase(db), 'utf8');
      console.log(
        JSON.stringify(
          { backup: out, bytes: fs.statSync(out).size, integrity: await integrityCheck(db) },
          null,
          2,
        ),
      );
      break;
    }
    case 'restore': {
      const input = requireFlag(flags, 'in');
      const into = requireFlag(flags, 'into');
      const targetDb = openSqliteDatabase(into);
      await restoreDatabase(targetDb, fs.readFileSync(input, 'utf8'));
      console.log(
        JSON.stringify(
          {
            restoredInto: into,
            integrity: await integrityCheck(targetDb),
            orgs: await tableRowCount(targetDb, 'orgs'),
            members: await tableRowCount(targetDb, 'org_members'),
            auditEvents: await tableRowCount(targetDb, 'audit_events'),
          },
          null,
          2,
        ),
      );
      break;
    }
    case 'verify-restore': {
      const input = requireFlag(flags, 'in');
      const staging = path.join(process.env.TEMP || '/tmp', `playbeat-verify-${Date.now()}.sqlite`);
      const dump = fs.readFileSync(input, 'utf8');
      const targetDb = openSqliteDatabase(staging);
      await restoreDatabase(targetDb, dump);
      const integrity = await integrityCheck(targetDb);
      const sourceCounts = {
        orgs: await tableRowCount(db, 'orgs'),
        members: await tableRowCount(db, 'org_members'),
        tenantStates: await tableRowCount(db, 'tenant_states'),
      };
      const restoredCounts = {
        orgs: await tableRowCount(targetDb, 'orgs'),
        members: await tableRowCount(targetDb, 'org_members'),
        tenantStates: await tableRowCount(targetDb, 'tenant_states'),
      };
      console.log(
        JSON.stringify(
          {
            integrity,
            sourceCounts,
            restoredCounts,
            matches: JSON.stringify(sourceCounts) === JSON.stringify(restoredCounts),
            stagingDatabase: staging,
          },
          null,
          2,
        ),
      );
      break;
    }
    default:
      console.log(
        [
          'Usage: npx tsx scripts/tenant-ops.ts <command> [flags]',
          'Commands: migrate | health | create-org | members | invite | invitations | add-member | principal | audit | backup | restore | verify-restore',
          'Run with --help on any unknown command; see the header comment in this file for the full examples.',
        ].join('\n'),
      );
  }

  closeRelationalDatabases();
}

main().catch((error) => {
  console.error(`tenant-ops failed: ${(error as Error).message}`);
  process.exit(1);
});
