// tests/prompts/eval.test.ts — prompt evaluation recording and listing.
import { describe, expect, it } from 'vitest';
import { freshApp, auth } from './shared';
import request from 'supertest';

describe('prompt evaluation', () => {
  it('creates and lists evals for a prompt version', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });

    // Create version 2 to evaluate
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'nvidia/nemotron', system_prompt: 'You are a helpful assistant.' });

    const res = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/evaluate')
      .set(auth)
      .send({ version: 2, dataset_id: 'ds-1', passed: true, score: 0.85 });
    expect(res.status).toBe(201);
    expect(res.body.eval.prompt_key).toBe('ai_draft_reply');
    expect(res.body.eval.version).toBe(2);
    expect(res.body.eval.passed).toBe(true);
    expect(res.body.eval.score).toBe(0.85);
    expect(res.body.eval.id).toBeDefined();

    const list = await request(app).get('/api/ai/prompts/ai_draft_reply/evals').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.evals).toHaveLength(1);
    expect(list.body.evals[0].id).toBe(res.body.eval.id);
  });

  it('400 when evaluating a missing version', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const res = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/evaluate')
      .set(auth)
      .send({ version: 99, dataset_id: 'ds-1', passed: false, score: 0 });
    expect(res.status).toBe(400);
  });

  it('rejects invalid eval input', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const noScore = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/evaluate')
      .set(auth)
      .send({ version: 1, dataset_id: 'ds-1', passed: true });
    expect(noScore.status).toBe(400);
    const badScore = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/evaluate')
      .set(auth)
      .send({ version: 1, dataset_id: 'ds-1', passed: true, score: 1.5 });
    expect(badScore.status).toBe(400);
  });

  it('get a single eval by id from the list', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const created = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/evaluate')
      .set(auth)
      .send({ version: 1, dataset_id: 'ds-1', passed: true, score: 0.9 });
    const evalId = created.body.eval.id;

    const res = await request(app).get('/api/ai/prompts/ai_draft_reply/evals').set(auth);
    const found = res.body.evals.find((e: any) => e.id === evalId);
    expect(found).toBeDefined();
    expect(found.score).toBe(0.9);
  });
});
