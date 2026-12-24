// tests/prompts/rollback.test.ts — prompt rollback recording.
import { describe, expect, it } from 'vitest';
import { freshApp, auth } from './shared';
import request from 'supertest';

describe('prompt rollback', () => {
  it('rolls back an active rollout and records the reason', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });

    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm2', system_prompt: 'v2' });

    // Create and activate a rollout to version 2
    await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 2, target: 't-1', pct: 100, status: 'active' });

    const rolled = await request(app)
      .post('/api/ai/prompts/rollback/t-1')
      .set(auth)
      .send({ reason: 'Regression detected in v2 outputs.' });
    expect(rolled.status).toBe(200);
    expect(rolled.body.rollout.status).toBe('rolled-back');
    expect(rolled.body.rollout.rolled_back_to).toBe(2);
    expect(rolled.body.rollout.reason).toBe('Regression detected in v2 outputs.');
    expect(rolled.body.rollout.updated_at).toBeTruthy();

    // Resolve active for target -> should fall back to version 1 (no active rollout)
    const active = await request(app).get('/api/ai/prompts/active/ai_draft_reply?target=t-1').set(auth);
    expect(active.status).toBe(200);
    expect(active.body.active.version).toBe(1);
  });

  it('404 on rollback of missing rollout target', async () => {
    const { app } = await freshApp();
    const res = await request(app).post('/api/ai/prompts/rollback/nope').set(auth).send({ reason: 'test' });
    expect(res.status).toBe(404);
  });

  it('rejects empty rollback reason', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 1, target: 't-1', pct: 0, status: 'active' });

    const res = await request(app).post('/api/ai/prompts/rollback/t-1').set(auth).send({ reason: '' });
    expect(res.status).toBe(400);
  });
});
