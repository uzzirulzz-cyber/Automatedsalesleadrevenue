// server/tenant/roles.ts — the RBAC matrix. Every tenant-scoped route checks a
// permission from this table server-side; the UI only mirrors it for display.

export const ROLES = ['owner', 'admin', 'manager', 'rep', 'finance', 'viewer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'org.read',
  'org.update',
  'members.read',
  'members.invite',
  'members.role.set',
  'members.remove',
  'invitations.read',
  'invitations.revoke',
  'audit.read',
  'export.read',
  'leads.read',
  'leads.create',
  'leads.import',
  'leads.score',
  'leads.assign',
  'leads.optout',
  'deals.read',
  'deals.update',
  'deals.terms.approve',
  'quotes.read',
  'quotes.create',
  'quotes.approve',
  'quotes.send',
  'outreach.read',
  'outreach.create',
  'outreach.approve',
  'outreach.send',
  'checkout.create',
  'payments.read',
  'payments.record',
  'payments.refund',
  'revenue.read',
  'ads.read',
  'ads.update',
  'ads.record',
  'integrations.read',
  'demo.seed',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const READ_ALL: Permission[] = [
  'org.read',
  'members.read',
  'invitations.read',
  'export.read',
  'leads.read',
  'deals.read',
  'quotes.read',
  'outreach.read',
  'payments.read',
  'revenue.read',
  'ads.read',
  'integrations.read',
];

const SALES: Permission[] = [
  'leads.create',
  'leads.import',
  'leads.score',
  'leads.optout',
  'deals.update',
  'quotes.create',
  'quotes.send',
  'outreach.create',
  'checkout.create',
  'demo.seed',
];

const MANAGE: Permission[] = [
  'leads.assign',
  'quotes.approve',
  'outreach.approve',
  'deals.terms.approve',
  'payments.record',
  'payments.refund',
  'ads.update',
  'ads.record',
];

export const ROLE_PERMISSIONS: Record<Role, ReadonlySet<Permission>> = {
  owner: new Set<Permission>([...PERMISSIONS]),
  admin: new Set<Permission>([...PERMISSIONS.filter((permission) => permission !== 'org.update')]),
  manager: new Set<Permission>([...READ_ALL, 'audit.read', ...SALES, ...MANAGE]),
  rep: new Set<Permission>([...READ_ALL, ...SALES]),
  finance: new Set<Permission>([
    ...READ_ALL.filter((p) => p !== 'invitations.read'),
    'payments.record',
    'payments.refund',
    'checkout.create',
    'ads.record',
  ]),
  viewer: new Set<Permission>([...READ_ALL]),
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as readonly string[]).includes(value);
}

export function can(role: Role | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].has(permission);
}

/** Human-readable capability list, surfaced by GET /api/tenant/me for the UI. */
export function capabilities(role: Role): Permission[] {
  return PERMISSIONS.filter((permission) => ROLE_PERMISSIONS[role].has(permission));
}
