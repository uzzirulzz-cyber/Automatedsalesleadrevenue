// tests/salesflow/workflow.test.ts — rep ownership, queues, approvals and outreach drafts.
import { describe, expect, it } from 'vitest';
import {
  assignDeal,
  approveOutreachDraft,
  buildRepQueue,
  changeDealStage,
  changeDealTerms,
  createOutreachDraft,
  markOutreachSent,
  recordPayment,
  rejectOutreachDraft,
  setNextAction,
  upsertRep,
} from '../../server/salesflow/index.ts';
import { freshState, seedLead, seedRep, sentQuote } from './helpers.ts';

describe('salesflow reps and ownership', () => {
  it('creates, updates and deactivates reps', () => {
    const state = freshState();

    expect(upsertRep(state, { name: '  ' }, 'Ops')).toEqual({ ok: false, error: 'Rep name is required.' });
    expect(upsertRep(state, 'nope', 'Ops').ok).toBe(false);

    const created = upsertRep(state, { id: 'rep-a', name: 'Andi', region: 'ID' }, 'Ops');
    expect(created.ok && created.value.demo).toBe(false);
    const updated = upsertRep(state, { id: 'rep-a', name: 'Andi W.', active: false }, 'Ops');
    expect(updated.ok && updated.value.name).toBe('Andi W.');
    expect(updated.ok && updated.value.active).toBe(false);
    expect(state.reps).toHaveLength(1);
    expect(upsertRep(state, {}, 'Ops').ok).toBe(false);
  });

  it('assigns only active reps and seeds a follow-up action', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Assign Co' });
    const rep = seedRep(state);

    expect(assignDeal(state, deal.id, 'nope', 'Ops')).toEqual({ ok: false, error: 'Rep nope not found.' });
    expect(assignDeal(state, 999, rep.id, 'Ops')).toEqual({ ok: false, error: 'Deal not found.' });
    upsertRep(state, { id: 'rep-off', name: 'Resting', active: false }, 'Ops');
    expect(assignDeal(state, deal.id, 'rep-off', 'Ops').ok).toBe(false);

    const result = assignDeal(state, deal.id, rep.id, 'Ops');
    expect(result.ok).toBe(true);
    expect(deal.repId).toBe(rep.id);
    expect(state.leads[0].repId).toBe(rep.id);
    expect(deal.nextAction?.text).toMatch(/first touch/i);
    expect(deal.activities.at(-1)?.kind).toBe('assigned');
  });

  it('validates next actions', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Action Co' });

    expect(setNextAction(state, deal.id, {}, 'Ops')).toEqual({
      ok: false,
      error: 'nextAction.text is required.',
    });
    expect(setNextAction(state, 7, { text: 'x' }, 'Ops')).toEqual({ ok: false, error: 'Deal not found.' });
    const ok = setNextAction(
      state,
      deal.id,
      { text: 'Send case study', dueAt: '2026-05-05T00:00:00.000Z' },
      'Ops',
    );
    expect(ok.ok && deal.nextAction).toEqual({ text: 'Send case study', dueAt: '2026-05-05' });
  });
});

describe('salesflow deal stages and terms', () => {
  it('gates closing-won behind an approval reference', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Stage Co' });

    expect(changeDealStage(state, deal.id, { stage: 'moonwalk' }, 'Ops').ok).toBe(false);
    expect(changeDealStage(state, 42, { stage: 'qualified' }, 'Ops')).toEqual({
      ok: false,
      error: 'Deal not found.',
    });
    expect(changeDealStage(state, deal.id, { stage: 'closed_won' }, 'Ops').ok).toBe(false);

    const won = changeDealStage(state, deal.id, { stage: 'closed_won', approvalRef: 'OWNER-9' }, 'Owner');
    expect(won.ok && deal.stage).toBe('closed_won');
    expect(state.leads[0].stage).toBe('Won');
    expect(deal.termsApproval?.approvalRef).toBe('OWNER-9');

    const lost = changeDealStage(state, deal.id, { stage: 'closed_lost', reason: 'budget frozen' }, 'Owner');
    expect(lost.ok && deal.lostReason).toBe('budget frozen');
    expect(state.leads[0].stage).toBe('Lost');
  });

  it('requires approval for term edits and locks currency once revenue exists', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Terms Co' });

    expect(changeDealTerms(state, deal.id, { pipelineValue: 9000 }, 'Rep')).toEqual({
      ok: false,
      error: 'Changing deal terms requires operator approval (approvalRef).',
    });
    expect(changeDealTerms(state, deal.id, { pipelineValue: -5, approvalRef: 'A1' }, 'Owner').ok).toBe(false);
    const changed = changeDealTerms(
      state,
      deal.id,
      { pipelineValue: 9000, currency: 'SGD', approvalRef: 'A1', note: 'scope up' },
      'Owner',
    );
    expect(changed.ok && deal.pipelineValue).toBe(9000);
    expect(changed.ok && deal.currency).toBe('SGD');

    recordPayment(
      state,
      { dealId: deal.id, amount: 9000, currency: 'SGD', provider: 'manual', externalId: 't-1' },
      'Ops',
    );
    expect(changeDealTerms(state, deal.id, { currency: 'USD', approvalRef: 'A2' }, 'Owner').ok).toBe(false);
    expect(changeDealTerms(state, deal.id, { pipelineValue: 1, approvalRef: 'A2' }, 'Owner').ok).toBe(false);
  });

  it('lets currency default when absent and rejects absurd values', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Currency Free' });
    expect(changeDealTerms(state, deal.id, { pipelineValue: 1e15, approvalRef: 'A3' }, 'Owner').ok).toBe(
      false,
    );
    expect(changeDealTerms(state, deal.id, { note: 'no value change', approvalRef: 'A3' }, 'Owner').ok).toBe(
      true,
    );
  });
});

describe('salesflow outreach drafts (approval required, nothing transmitted)', () => {
  const env = { SENDER_NAME: 'Dewi', SENDER_ADDRESS: 'PlayBeat Digital, Jakarta' };

  it('builds a draft from lead context and keeps it un-sent', () => {
    const state = freshState();
    const { lead, deal } = seedLead(state, { company: 'Draft Works' });
    assignDeal(state, deal.id, seedRep(state).id, 'Ops');

    const result = createOutreachDraft(state, { leadId: lead.id, kind: 'first' }, env, 'Test Rep');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.draft.status).toBe('draft');
    expect(result.value.draft.aiGenerated).toBe(false);
    expect(result.value.draft.subject).toMatch(/draft works/i);
    expect(result.value.draft.body).toContain('Dewi, PlayBeat Digital');
    expect(result.value.draft.body).toMatch(/reply STOP/);
    expect(result.value.warning).toBeUndefined();
    expect(deal.activities.at(-1)?.kind).toBe('draft_created');
  });

  it('blocks drafts for opted-out contacts and warns when consent is unknown', () => {
    const state = freshState();
    const { lead } = seedLead(state, { company: 'No Consent Co', consentStatus: 'unknown' });
    const warned = createOutreachDraft(state, { leadId: lead.id, kind: 'fu1' }, env, 'Test Rep');
    expect(warned.ok && /consent/i.test(warned.value.warning || '')).toBe(true);
    expect(createOutreachDraft(state, { leadId: lead.id, kind: 'manual' }, env, 'Test Rep')).toEqual({
      ok: false,
      error: 'Manual drafts need both subject and body.',
    });
    expect(createOutreachDraft(state, { leadId: 999 }, env, 'Test Rep')).toEqual({
      ok: false,
      error: 'Lead not found.',
    });

    lead.optOut = true;
    expect(createOutreachDraft(state, { leadId: lead.id, kind: 'first' }, env, 'Test Rep')).toEqual({
      ok: false,
      error: 'This contact has opted out; outreach drafts are not allowed.',
    });
  });

  it('requires approval before marking sent, and consent before sending', () => {
    const state = freshState();
    const { lead, deal } = seedLead(state, { company: 'Send Gate Co' });
    const created = createOutreachDraft(
      state,
      { leadId: lead.id, kind: 'manual', subject: 'Kickoff', body: 'Short note' },
      env,
      'Test Rep',
    );
    if (!created.ok) throw new Error('setup failed');
    const draft = created.value.draft;

    expect(markOutreachSent(state, draft.id, 'Rep')).toEqual({
      ok: false,
      error: 'Only operator-approved drafts can be marked sent.',
    });
    expect(approveOutreachDraft(state, draft.id, {}, 'Owner')).toEqual({
      ok: false,
      error: 'Approving outreach requires an approvalRef.',
    });
    expect(approveOutreachDraft(state, draft.id, { approvalRef: 'OA-1' }, 'Owner').ok).toBe(true);
    expect(approveOutreachDraft(state, draft.id, { approvalRef: 'again' }, 'Owner').ok).toBe(true);
    expect(rejectOutreachDraft(state, 4242, 'Owner').ok).toBe(false);
    expect(approveOutreachDraft(state, 4242, { approvalRef: 'x' }, 'Owner').ok).toBe(false);
    expect(markOutreachSent(state, draft.id, 'Owner').ok).toBe(true);

    lead.consent = { status: 'denied' };
    const second = createOutreachDraft(state, { leadId: lead.id, kind: 'fu2' }, env, 'Test Rep');
    expect(second.ok).toBe(false);
    expect(deal.stage).toBe('qualified');
    expect(['Contacted', 'Qualified', 'Proposal', 'Won']).toContain(lead.stage);
    expect(draft.sentAt).toBeTruthy();

    // Re-marking an already sent draft is idempotent.
    expect(markOutreachSent(state, draft.id, 'Owner').ok).toBe(true);
  });

  it('rejects approved drafts that must be recreated', () => {
    const state = freshState();
    const { lead } = seedLead(state, { company: 'Reject Flow Co' });
    const created = createOutreachDraft(state, { leadId: lead.id, kind: 'first' }, env, 'Test Rep');
    if (!created.ok) throw new Error('setup failed');
    rejectOutreachDraft(state, created.value.draft.id, 'Owner');
    expect(approveOutreachDraft(state, created.value.draft.id, { approvalRef: 'X' }, 'Owner').ok).toBe(false);
    expect(markOutreachSent(state, created.value.draft.id, 'Owner').ok).toBe(false);
  });

  it('fails closed when the contact consent was never granted', () => {
    const state = freshState();
    const { lead } = seedLead(state, { company: 'Consent Missing', consentStatus: 'unknown' });
    const created = createOutreachDraft(state, { leadId: lead.id, kind: 'first' }, env, 'Test Rep');
    if (!created.ok) throw new Error('setup failed');
    approveOutreachDraft(state, created.value.draft.id, { approvalRef: 'OA-2' }, 'Owner');

    expect(markOutreachSent(state, created.value.draft.id, 'Owner')).toEqual({
      ok: false,
      error: 'Outreach requires recorded consent (consent.status must be "granted").',
    });
  });
});

describe('salesflow rep queue', () => {
  it('splits assigned, overdue, quotes due and awaiting payment', () => {
    const state = freshState();
    const rep = seedRep(state, 'rep-q', 'Queue Rep');
    const mine = seedLead(state, { company: 'Mine Co' });
    const theirs = seedLead(state, { company: 'Theirs Co' });
    const unassigned = seedLead(state, { company: 'Homeless Co' });
    assignDeal(state, mine.deal.id, rep.id, 'Ops');
    assignDeal(state, theirs.deal.id, 'rep-2', 'Ops');
    upsertRep(state, { id: 'rep-2', name: 'Other Rep' }, 'Ops');
    assignDeal(state, theirs.deal.id, 'rep-2', 'Ops');

    setNextAction(state, mine.deal.id, { text: 'Call back', dueAt: '2020-01-01' }, 'Ops');
    setNextAction(state, theirs.deal.id, { text: 'Call back', dueAt: '2020-01-01' }, 'Ops');
    setNextAction(state, unassigned.deal.id, { text: 'Triage', dueAt: '2099-01-01' }, 'Ops');
    const quote = sentQuote(state, mine.deal.id, { total: 1500 });
    // theirs: quote due inside the 7-day horizon (2026-06-05 vs now 2026-06-01).
    const otherQuote = sentQuote(state, theirs.deal.id, {
      total: 800,
      dueAt: '2026-06-05',
      validUntil: '2026-06-20',
    });

    const queue = buildRepQueue(state, { repId: rep.id, now: '2026-06-01T00:00:00.000Z' });
    expect(queue.repId).toBe(rep.id);
    // mine.deal moved to awaiting_payment, which is still an open stage.
    expect(queue.counts.assignedLeads).toBe(1);
    // mine.deal keeps its 2020 follow-up date while awaiting payment, so it is overdue.
    expect(queue.overdueFollowUps).toHaveLength(1);
    expect(queue.overdueFollowUps[0].dealId).toBe(mine.deal.id);
    expect(queue.awaitingPayment.map((row) => row.dealId)).toContain(mine.deal.id);
    expect(queue.awaitingPayment[0].amountDue).toBe(quote.total);
    expect(queue.awaitingPayment[0].owner.name).toBe('Queue Rep');
    expect(queue.awaitingPayment[0].reference).toBe(quote.reference);
    // Another rep's due quote must not leak into this rep's queue.
    expect(queue.quotesDue).toHaveLength(0);

    const all = buildRepQueue(state, { now: '2026-06-01T00:00:00.000Z' });
    expect(all.counts.assignedLeads).toBe(3);
    expect(all.quotesDue.map((row) => row.quoteId)).toEqual([otherQuote.id]);
    expect(all.quotesDue[0]).toMatchObject({ quoteTotal: 800, owner: { name: 'Other Rep' } });
    expect(all.overdueFollowUps.map((row) => row.dealId)).toContain(theirs.deal.id);
    expect(all.assignedLeads.find((row) => row.dealId === unassigned.deal.id)?.owner.name).toBe('Unassigned');
    expect(all.draftsAwaitingApproval).toEqual([]);

    createOutreachDraft(state, { leadId: theirs.lead.id, kind: 'first' }, {}, 'Test Rep');
    const withDrafts = buildRepQueue(state, { repId: 'rep-2', now: '2026-06-01T00:00:00.000Z' });
    expect(withDrafts.counts.draftsAwaitingApproval).toBe(1);
  });

  it('drops closed deals from the queue', () => {
    const state = freshState();
    const { deal } = seedLead(state, { company: 'Closed Co' });
    changeDealStage(state, deal.id, { stage: 'closed_lost', reason: 'no budget' }, 'Owner');

    const queue = buildRepQueue(state);
    expect(queue.assignedLeads.map((row) => row.dealId)).not.toContain(deal.id);
    expect(queue.awaitingPayment).toHaveLength(0);
  });
});
