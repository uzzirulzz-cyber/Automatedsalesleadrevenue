// tests/salesagent/queue.test.ts — queue view + morning/evening outreach cycle tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  createLead,
  scoreLead,
  seedLeadRow,
  setupSalesAgentGlobalFetch,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- queue + outreach lifecycle -----------------------------------------
  it('queue view joins outreach drafts with lead business/score', async () => {
    const { app } = await freshApp();
    const leadId = await createLead(app);
    await scoreLead(app, leadId);
    await request(app).post('/api/sales/cycle/morning').set(auth);
    const res = await request(app).get('/api/sales/queue').set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({
      lead_id: leadId,
      status: 'draft',
      business: 'Acme Corp',
      score: 65,
      observation_verified: 0,
    });
  });

  it('morning cycle drafts first-touch outreach from the qualified queue', async () => {
    const { app, db } = await freshApp();
    const leadId = await createLead(app);
    await scoreLead(app, leadId);
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.site).toBe(200);
    expect(res.body.queue).toMatchObject({ drafted: 1, skipped: [] });
    const draft = [...db.outreach.values()].find((o) => o.lead_id === leadId)!;
    expect(draft).toMatchObject({ kind: 'first', channel: 'email', status: 'draft' });
    expect(draft.subject).toContain('Acme Corp');
    expect(draft.body).toContain('Hello Sara,');
    expect(draft.body).toContain('reply STOP');
  });

  it('morning cycle skips qualified leads with bad sku or too-short observations', async () => {
    const { app, db } = await freshApp({ SENDER_NAME: 'Custom Sender', SENDER_ADDRESS: undefined });
    // lead whose primary_sku is not in the catalog (impossible via API; seeded directly)
    seedLeadRow(db, 'PB-L-badsku', { business: 'BadSku Co', primary_sku: 'PB-DOES-NOT-EXIST' });
    // qualified lead with a too-short observation
    seedLeadRow(db, 'PB-L-shortobs', { business: 'ShortObs Co', observation: 'too short' });
    // lead without a decision_name drafts as "there" + custom sender block
    seedLeadRow(db, 'PB-L-noname', { business: 'NoName Co', decision_name: null });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.queue.drafted).toBe(1);
    expect(res.body.queue.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lead: 'PB-L-badsku', reason: expect.stringContaining('not in catalog') }),
        expect.objectContaining({
          lead: 'PB-L-shortobs',
          reason: 'lead has no verified specific observation (playbook rule 1)',
        }),
      ]),
    );
    const draft = [...db.outreach.values()].find((o) => o.lead_id === 'PB-L-noname')!;
    expect(draft.body).toContain('Hello there,');
    expect(draft.body).toContain('Custom Sender, PlayBeat Digital');
    expect(draft.body).toContain("If this isn't relevant, reply STOP");
  });

  it('morning cycle respects the daily outreach cap minus drafts already created today', async () => {
    const { app, db } = await freshApp({ DAILY_OUTREACH_CAP: '2', DAILY_OUTREACH_CAP_BOGUS: undefined });
    seedLeadRow(db, 'PB-L-a');
    seedLeadRow(db, 'PB-L-b');
    seedLeadRow(db, 'PB-L-c');
    // one draft already exists today -> cap 2 - 1 = room for a single new draft
    db.outreach.set('OUT-seed', {
      id: 'OUT-seed',
      lead_id: 'PB-L-a',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'draft',
      confirm_level: 0,
      provider_ref: null,
      error: null,
      created_at: new Date().toISOString(),
      approved_at: null,
      sent_at: null,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.queue.drafted).toBe(1);
  });

  it('morning cycle drafts follow-up 1 for leads first-contacted 5 days ago', async () => {
    const { app, db } = await freshApp();
    const fiveDaysAgo = new Date(Date.now() - 5 * 86400000).toISOString();
    seedLeadRow(db, 'PB-L-fu', { stage: 'Contacted' });
    db.outreach.set('OUT-first', {
      id: 'OUT-first',
      lead_id: 'PB-L-fu',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: fiveDaysAgo,
      approved_at: fiveDaysAgo,
      sent_at: fiveDaysAgo,
    });
    // a due follow-up whose lead has a catalog-less sku is silently skipped (draft build error)
    seedLeadRow(db, 'PB-L-fu-bad', { stage: 'Contacted', primary_sku: 'PB-NOT-A-SKU' });
    db.outreach.set('OUT-first-bad', {
      id: 'OUT-first-bad',
      lead_id: 'PB-L-fu-bad',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: fiveDaysAgo,
      approved_at: fiveDaysAgo,
      sent_at: fiveDaysAgo,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    const fu1 = [...db.outreach.values()].find((o) => o.kind === 'fu1')!;
    expect(fu1).toBeTruthy();
    expect(fu1.status).toBe('draft');
    expect(fu1.subject).toContain('Re: Seeded Co');

    // a Contacted lead with no first-touch send is ignored
    seedLeadRow(db, 'PB-L-nofirst', { stage: 'Contacted' });
    const again = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(again.body.queue.drafted).toBe(0);
  });

  it('morning cycle drafts follow-up 2 only after fu1 exists and 10 days elapsed', async () => {
    const { app, db } = await freshApp();
    const twelveDaysAgo = new Date(Date.now() - 12 * 86400000).toISOString();
    seedLeadRow(db, 'PB-L-fu2', { stage: 'Contacted' });
    db.outreach.set('OUT-first2', {
      id: 'OUT-first2',
      lead_id: 'PB-L-fu2',
      kind: 'first',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: twelveDaysAgo,
      approved_at: twelveDaysAgo,
      sent_at: twelveDaysAgo,
    });
    db.outreach.set('OUT-fu1', {
      id: 'OUT-fu1',
      lead_id: 'PB-L-fu2',
      kind: 'fu1',
      channel: 'email',
      subject: 's',
      body: 'b',
      status: 'sent',
      confirm_level: 3,
      provider_ref: 'ref',
      error: null,
      created_at: twelveDaysAgo,
      approved_at: twelveDaysAgo,
      sent_at: twelveDaysAgo,
    });
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    const fu2 = [...db.outreach.values()].find((o) => o.kind === 'fu2')!;
    expect(fu2).toBeTruthy();
    expect(fu2.status).toBe('draft');
    expect([...db.outreach.values()].filter((o) => o.kind === 'fu2')).toHaveLength(1);
  });
});
