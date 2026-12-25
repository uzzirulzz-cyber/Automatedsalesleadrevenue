import request from 'supertest';
import type { Express } from 'express';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDb, saveDb } from '../../server/db.ts';
import { getExpressApp, installFetch, masterFetch, stubNvidia } from './helpersB.ts';

describe('AI route module (server/routes/ai.ts)', () => {
  let app: Express;

  beforeAll(async () => {
    app = await getExpressApp();
  }, 30_000);

  beforeEach(() => {
    installFetch(masterFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('POST /api/ai/insights returns the parsed NVIDIA report and persisted audit', async () => {
    stubNvidia(
      JSON.stringify({
        summary: 'Pipeline velocity is up across all verified channels.',
        leadQualityPct: 81,
        campaignRoiPct: 34,
        projectedGrowthPct: 12.5,
        recommendations: [{ title: 'Scale WhatsApp outreach', impact: 'high', module: 'CRM' }],
      }),
    );

    const response = await request(app).post('/api/ai/insights');

    expect(response.status).toBe(200);
    expect(response.body.report).toMatchObject({
      summary: 'Pipeline velocity is up across all verified channels.',
      leadQualityPct: 81,
      campaignRoiPct: 34,
      projectedGrowthPct: 12.5,
      recommendations: [{ title: 'Scale WhatsApp outreach', impact: 'high', module: 'CRM' }],
    });
    expect(typeof response.body.report.generatedAt).toBe('string');
    expect(response.body.state.audits[0].actor).toBe('PlayBeat AI');
    expect(response.body.state.audits[0].action).toBe('Generated live Gemini executive intelligence report');
  }, 10_000);

  it('POST /api/ai/score-lead/:id validates the id, 404s unknown leads and scores seeded leads', async () => {
    const badId = await request(app).post('/api/ai/score-lead/abc');
    expect(badId.status).toBe(400);
    expect(badId.body.error).toBe('Invalid request.');
    expect(badId.body.issues.some((i: { path: string }) => i.path === 'id')).toBe(true);
    expect(badId.body.issues.some((i: { message: string }) => /pattern|integer/i.test(i.message))).toBe(true);

    const unknown = await request(app).post('/api/ai/score-lead/999999');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error).toBe('Lead not found.');

    const createdLead = await request(app).post('/api/leads').send({
      name: 'Ada Route',
      company: 'Route Industries',
      email: 'ada@routeindustries.pk',
      phone: '+15550007777',
      country: 'US',
      industry: 'Manufacturing',
    });
    expect(createdLead.status).toBe(201);
    const leadId: number = createdLead.body.lead.id;

    stubNvidia(
      JSON.stringify({
        score: 87,
        rationale: 'Strong enterprise fit with budget signals.',
        nextAction: 'Book a Thursday demo',
      }),
    );

    const scored = await request(app).post(`/api/ai/score-lead/${leadId}`);
    expect(scored.status).toBe(200);
    expect(scored.body.score).toBe(87);
    expect(scored.body.rationale).toBe('Strong enterprise fit with budget signals.');
    expect(scored.body.nextAction).toBe('Book a Thursday demo');
    const updated = scored.body.state.leads.find((l: any) => l.id === leadId);
    expect(updated.enriched).toBe(createdLead.body.lead.enriched); // scoring cannot verify contact details
    expect(updated.notes).toContain('AI Next Action: Book a Thursday demo');
    expect(scored.body.state.audits[0].action).toBe('Scored lead Ada Route: 87/100');
  }, 10_000);

  it('POST /api/ai/draft-reply 404s unknown chats and drafts replies for seeded chats', async () => {
    const missing = await request(app).post('/api/ai/draft-reply').send({ chatId: 555001 });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('Chat not found.');

    const db = await loadDb();
    db.chats.push({
      id: 777001,
      from: '+15550002222',
      company: 'Route AI Industries',
      phone: '+15550002222',
      country: 'US',
      avatarIndex: 0,
      unread: 0,
      msgs: [
        {
          id: 'm-1',
          direction: 'in',
          text: 'Can you quote the AI automation package?',
          time: '10:00',
          status: 'delivered',
        },
      ],
    });
    await saveDb(db);

    stubNvidia('Sure — quoting the AI Automation Package now; shall I hold Thursday 10am?');

    const response = await request(app).post('/api/ai/draft-reply').send({ chatId: 777001 });
    expect(response.status).toBe(200);
    expect(response.body.reply).toBe(
      'Sure — quoting the AI Automation Package now; shall I hold Thursday 10am?',
    );
  }, 10_000);
});
