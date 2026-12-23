// tests/prompts/rollout.test.ts — prompt rollout creation, update, and active resolution.
import { describe, expect, it } from 'vitest';
import { freshApp, auth } from './shared';
import request from 'supertest';

describe('prompt rollout', () => {
  it('creates a rollout and resolves the active version for a target', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });

    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm1', system_prompt: 'v1' });
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm2', system_prompt: 'v2' });

    // Activate version 2 as the baseline active
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions/2/status')
      .set(auth)
      .send({ status: 'active' });

    // Create version 3
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm3', system_prompt: 'v3' });

    // Create a rollout for target 'draft_reply_target' pointing to version 3
    const rollout = await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({
        prompt_key: 'ai_draft_reply',
        version: 3,
        target: 'draft_reply_target',
        pct: 50,
        status: 'active',
      });
    expect(rollout.status).toBe(201);
    expect(rollout.body.rollout.target).toBe('draft_reply_target');
    expect(rollout.body.rollout.version).toBe(3);
    expect(rollout.body.rollout.pct).toBe(50);

    // Resolve active for the rollout target -> version 3
    const activeTarget = await request(app)
      .get('/api/ai/prompts/active/ai_draft_reply?target=draft_reply_target')
      .set(auth);
    expect(activeTarget.status).toBe(200);
    expect(activeTarget.body.active.version).toBe(3);

    // Resolve active without target -> version 2 (the baseline active)
    const activeDefault = await request(app).get('/api/ai/prompts/active/ai_draft_reply').set(auth);
    expect(activeDefault.status).toBe(200);
    expect(activeDefault.body.active.version).toBe(2);
  });

  it('rejects duplicate rollout target', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 1, target: 't-1', pct: 0 });
    const dup = await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 1, target: 't-1', pct: 0 });
    expect(dup.status).toBe(409);
  });

  it('updates a rollout pct and status', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 1, target: 't-1', pct: 0, status: 'paused' });

    const updated = await request(app)
      .patch('/api/ai/prompts/rollout/t-1')
      .set(auth)
      .send({ pct: 100, status: 'active' });
    expect(updated.status).toBe(200);
    expect(updated.body.rollout.pct).toBe(100);
    expect(updated.body.rollout.status).toBe('active');

    const missing = await request(app).patch('/api/ai/prompts/rollout/nope').set(auth).send({ pct: 0 });
    expect(missing.status).toBe(404);
  });

  it('rejects invalid rollout input', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const badPct = await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ prompt_key: 'ai_draft_reply', version: 1, target: 't-1', pct: 101 });
    expect(badPct.status).toBe(400);
    const missingKey = await request(app)
      .post('/api/ai/prompts/rollout')
      .set(auth)
      .send({ version: 1, target: 't-1', pct: 0 });
    expect(missingKey.status).toBe(400);
  });
});
