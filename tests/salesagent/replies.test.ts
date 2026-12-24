// tests/salesagent/replies.test.ts — reply logging + mark-handled tests.
import { describe, expect, it } from 'vitest';
import { freshApp, auth, createLead, setupSalesAgentGlobalFetch } from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  // ---- replies -------------------------------------------------------------
  it('logs replies: interested moves the lead, opt-out archives it, missing lead_id is 400', async () => {
    const { app, db } = await freshApp();
    const bad = await request(app).post('/api/sales/replies').set(auth).send({ summary: 'no lead' });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ error: 'lead_id required' });

    const leadId = await createLead(app);
    const ok = await request(app)
      .post('/api/sales/replies')
      .set(auth)
      .send({ lead_id: leadId, summary: 'send details', interest: 'interested' });
    expect(ok.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ stage: 'Interested' });
    expect(db.leads.get(leadId)!.last_replied).toBeTruthy();
    const reply = [...db.replies.values()].find((r) => r.lead_id === leadId)!;
    expect(reply).toMatchObject({ summary: 'send details', interest: 'interested', handled: 0 });

    // opt-out interest: archives lead + rejects pending outreach
    db.outreach.set('OUT-2', {
      id: 'OUT-2',
      lead_id: leadId,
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
    const out = await request(app)
      .post('/api/sales/replies')
      .set(auth)
      .send({ lead_id: leadId, interest: 'opt_out' });
    expect(out.status).toBe(200);
    expect(db.leads.get(leadId)).toMatchObject({ do_not_contact: 1, stage: 'Archive' });
    expect(db.outreach.get('OUT-2')!.status).toBe('rejected');

    const handled = await request(app).post(`/api/sales/replies/${reply.id}/handled`).set(auth).send({});
    expect(handled.status).toBe(200);
    expect(db.replies.get(reply.id)!.handled).toBe(1);
  });
});
