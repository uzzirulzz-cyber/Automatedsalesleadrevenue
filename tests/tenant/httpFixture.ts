import request from 'supertest';
import { getExpressApp } from '../../server.ts';
import { getRelationalDb } from '../../server/db/relational.ts';
import { addMember, createOrg, createPrincipal, ensureUser, getOrg } from '../../server/tenant/identity.ts';
import { ensureTenantState } from '../../server/tenant/store.ts';
import { randomUUID } from 'node:crypto';
export const leadPayload = (email: string, overrides: Record<string, unknown> = {}) => ({
  name: 'Rina Putra',
  company: 'Acme Freight',
  email,
  phone: '+6281234567890',
  country: 'Indonesia',
  industry: 'Logistics',
  website: 'acmefreight.example.test',
  notes: 'Fleet of 40 vehicles, asked for a dispatch rebuild after the webinar.',
  source: 'webinar',
  utm: { source: 'webinar', medium: 'email', campaign: 'q1-dispatch' },
  consent: { status: 'granted', at: '2026-02-01T00:00:00.000Z', evidence: 'form-checkbox' },
  dealValue: 4000,
  currency: 'USD',
  ...overrides,
});

export async function setupTenantHttp() {
  const app = await getExpressApp();
  const db = getRelationalDb(null);

  const defaultOrg = await getOrg(db, 'default');
  const alphaOrgId = defaultOrg!.id;

  const beta = await createOrg(db, { name: 'Beta Industries', slug: 'beta', baseCurrency: 'EUR' });
  const betaOrgId = beta.id;
  await ensureTenantState(db, alphaOrgId);
  await ensureTenantState(db, betaOrgId);

  const tokens: Record<string, string> = {};
  const people: Array<[string, string, string, string]> = [
    ['alphaAdmin', 'admin@a.example', 'admin', 'default'],
    ['alphaManager', 'manager@a.example', 'manager', 'default'],
    ['alphaRep', 'rep@a.example', 'rep', 'default'],
    ['alphaFinance', 'finance@a.example', 'finance', 'default'],
    ['alphaViewer', 'viewer@a.example', 'viewer', 'default'],
    ['betaAdmin', 'admin@b.example', 'admin', 'beta'],
  ];
  for (const [key, email, role, orgSlug] of people) {
    const user = await ensureUser(db, { email });
    const org = orgSlug === 'beta' ? betaOrgId : alphaOrgId;
    await addMember(db, org, user.id, role as never);
    const token = randomUUID();
    await createPrincipal(db, { userId: user.id, label: key, token });
    tokens[key] = token;
  }
  function bearer(token: string, orgSlug?: string) {
    const verb =
      (method: 'get' | 'post' | 'patch' | 'delete') =>
      (path: string): request.Test => {
        const agent = request(app) as unknown as Record<string, (p: string) => request.Test>;
        const test = agent[method](path).set('Authorization', `Bearer ${token}`);
        if (orgSlug) test.set('X-Playbeat-Org', orgSlug);
        return test;
      };
    return { get: verb('get'), post: verb('post'), patch: verb('patch'), delete: verb('delete') };
  }

  return { app, db, alphaOrgId, betaOrgId, tokens, bearer };
}
