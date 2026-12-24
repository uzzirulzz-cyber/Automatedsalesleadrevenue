// tests/salesagent/outreach.test.ts — outreach approve/reject/mark-sent + sendApproved tests.
import { describe, expect, it } from 'vitest';
import {
  freshApp,
  auth,
  createLead,
  scoreLead,
  seedOutreachDraft,
  seedLeadRow,
  remote,
  setupSalesAgentGlobalFetch,
} from './shared/index.ts';
import request from 'supertest';

describe('sales agent routes (fake D1)', () => {
  setupSalesAgentGlobalFetch();

  it('sendApproved with no configured sender channel defers approved drafts to the owner', async () => {
    // main env: SENDER_CHANNEL === 'resend' but RESEND_API_KEY missing
    const { app, db } = await freshApp();
    const draftId = await seedOutreachDraft(app, db);
    await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.send).toMatchObject({ sent: 0, failed: 0, manual_pending: 1 });
    expect(res.body.send.reason).toContain('no sender channel configured');
    expect(db.outreach.get(draftId)!.status).toBe('approved');

    // and with no channel at all
    const { app: app2, db: db2 } = await freshApp({ SENDER_CHANNEL: undefined });
    const draftId2 = await seedOutreachDraft(app2, db2);
    await request(app2).post(`/api/sales/outreach/${draftId2}/approve`).set(auth).send({});
    const res2 = await request(app2).post('/api/sales/cycle/morning').set(auth);
    expect(res2.body.send.manual_pending).toBe(1);
  });

  it('sendApproved sends via Resend and records provider-verified status; flags do-not-contact and email-less leads', async () => {
    const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
    const good = await createLead(
      app,
      {},
      {
        business: 'Good Co',
        observation: 'Good Co has a documented need for a full corporate website rebuild.',
      },
    );
    const dnc = await createLead(
      app,
      {},
      { business: 'Dnc Co', observation: 'Dnc Co has a documented need for a corporate website rebuild.' },
    );
    const noEmail = await createLead(
      app,
      {},
      {
        business: 'NoEmail Co',
        email: undefined,
        observation: 'NoEmail Co has a documented need for a corporate website rebuild.',
      },
    );
    await scoreLead(app, good);
    await scoreLead(app, dnc);
    await scoreLead(app, noEmail);
    await request(app).post('/api/sales/cycle/morning').set(auth); // drafts 3
    const drafts = [...db.outreach.values()];
    expect(drafts).toHaveLength(3);
    for (const d of drafts) await request(app).post(`/api/sales/outreach/${d.id}/approve`).set(auth).send({});
    db.leads.get(dnc)!.do_not_contact = 1; // owner opts out after approval

    const res = await request(app).post('/api/sales/cycle/morning').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.send).toMatchObject({ sent: 1, failed: 2, manual_pending: 0 });
    const goodDraft = drafts.find((d) => d.lead_id === good)!;
    const sentRow = db.outreach.get(goodDraft.id)!;
    expect(sentRow).toMatchObject({ status: 'sent', confirm_level: 3, provider_ref: 're_provider_123' });
    expect(sentRow.sent_at).toBeTruthy();
    expect(db.leads.get(good)!.stage).toBe('Contacted');
    const dncDraft = drafts.find((d) => d.lead_id === dnc)!;
    expect(db.outreach.get(dncDraft.id)).toMatchObject({
      status: 'failed',
      error: 'do_not_contact',
    });
    const noEmailDraft = drafts.find((d) => d.lead_id === noEmail)!;
    expect(db.outreach.get(noEmailDraft.id)).toMatchObject({
      status: 'failed',
      error: 'no email on lead',
    });
  });

  it('sendApproved records provider failures (reject, no-id payload, bad json, network throw)', async () => {
    for (const mode of ['reject', 'noid', 'badjson', 'throw'] as const) {
      const { app, db } = await freshApp({ RESEND_API_KEY: 're_test_key' });
      const draftId = await seedOutreachDraft(app, db);
      await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
      remote.resend = mode;
      const res = await request(app).post('/api/sales/cycle/morning').set(auth);
      expect(res.status).toBe(200);
      expect(res.body.send).toMatchObject({ sent: 0, failed: 1, manual_pending: 0 });
      const row = db.outreach.get(draftId)!;
      expect(row.status).toBe('failed');
      expect(String(row.error)).toMatch(/provider 403|provider 200|resend unreachable/);
      expect(db.leads.get(row.lead_id)!.stage).toBe('Qualified'); // lead untouched on failure
    }
  });

  it('approves drafts (with optional body edit), rejects 404s, and is idempotent on already-approved', async () => {
    const { app, db } = await freshApp();
    const missing = await request(app).post('/api/sales/outreach/nope/approve').set(auth).send({});
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'not found' });

    const draftId = await seedOutreachDraft(app, db);
    const res = await request(app)
      .post(`/api/sales/outreach/${draftId}/approve`)
      .set(auth)
      .send({ body: 'Edited copy' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(db.outreach.get(draftId)).toMatchObject({
      status: 'approved',
      confirm_level: 2,
      body: 'Edited copy',
    });
    expect(db.outreach.get(draftId)!.approved_at).toBeTruthy();
    // second approve is a no-op on status but still ok
    const again = await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    expect(again.status).toBe(200);

    const reject = await request(app).post(`/api/sales/outreach/${draftId}/reject`).set(auth).send({});
    expect(reject.status).toBe(200);
    expect(db.outreach.get(draftId)!.status).toBe('rejected');
  });

  it('mark-sent: 404 unknown, 400 when not approved, and marks approved first-touch as owner-confirmed sent', async () => {
    const { app, db } = await freshApp();
    const missing = await request(app).post('/api/sales/outreach/nope/mark-sent').set(auth).send({});
    expect(missing.status).toBe(404);

    const draftId = await seedOutreachDraft(app, db);
    const tooEarly = await request(app).post(`/api/sales/outreach/${draftId}/mark-sent`).set(auth).send({});
    expect(tooEarly.status).toBe(400);
    expect(tooEarly.body).toEqual({ error: 'only approved drafts can be marked sent' });

    await request(app).post(`/api/sales/outreach/${draftId}/approve`).set(auth).send({});
    const res = await request(app).post(`/api/sales/outreach/${draftId}/mark-sent`).set(auth).send({});
    expect(res.status).toBe(200);
    const leadId = db.outreach.get(draftId)!.lead_id;
    expect(db.outreach.get(draftId)).toMatchObject({ status: 'sent', confirm_level: 2, provider_ref: null });
    expect(db.leads.get(leadId)).toMatchObject({ stage: 'Contacted' });
    expect(db.leads.get(leadId)!.last_contacted).toBeTruthy();
  });

  it('mark-sent on a follow-up only records last_contacted without changing lead stage', async () => {
    const { app, db } = await freshApp();
    seedLeadRow(db, 'PB-L-fu', { stage: 'Qualified' });
    db.outreach.set('OUT-fu1', {
      id: 'OUT-fu1',
      lead_id: 'PB-L-fu',
      kind: 'fu1',
      channel: 'email',
      subject: 'Re:',
      body: 'b',
      status: 'approved',
      confirm_level: 2,
      provider_ref: null,
      error: null,
      created_at: new Date().toISOString(),
      approved_at: new Date().toISOString(),
      sent_at: null,
    });
    const res = await request(app).post('/api/sales/outreach/OUT-fu1/mark-sent').set(auth).send({});
    expect(res.status).toBe(200);
    expect(db.leads.get('PB-L-fu')!.stage).toBe('Qualified');
    expect(db.leads.get('PB-L-fu')!.last_contacted).toBeTruthy();
  });
});
