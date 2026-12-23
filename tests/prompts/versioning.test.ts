// tests/prompts/versioning.test.ts — prompt creation, versioning, and status transitions.
import { describe, expect, it } from 'vitest';
import { freshApp, auth } from './shared';
import request from 'supertest';

describe('prompt versioning', () => {
  it('creates a prompt and lists it', async () => {
    const { app } = await freshApp();
    const res = await request(app)
      .post('/api/ai/prompts')
      .set(auth)
      .send({ key: 'ai_draft_reply', name: 'WhatsApp Draft Reply', description: 'Drafts WhatsApp replies' });
    expect(res.status).toBe(201);
    expect(res.body.prompt.key).toBe('ai_draft_reply');
    expect(res.body.prompt.name).toBe('WhatsApp Draft Reply');
    expect(res.body.version.version).toBe(1);
    expect(res.body.version.status).toBe('draft');

    const list = await request(app).get('/api/ai/prompts').set(auth);
    expect(list.status).toBe(200);
    expect(list.body.prompts).toHaveLength(1);
    expect(list.body.prompts[0].key).toBe('ai_draft_reply');
  });

  it('rejects duplicate prompt key', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const dup = await request(app)
      .post('/api/ai/prompts')
      .set(auth)
      .send({ key: 'ai_draft_reply', name: 'Reply Again' });
    expect(dup.status).toBe(409);
  });

  it('rejects missing key and name', async () => {
    const { app } = await freshApp();
    const noKey = await request(app).post('/api/ai/prompts').set(auth).send({ name: 'No Key' });
    expect(noKey.status).toBe(400);
    const noName = await request(app).post('/api/ai/prompts').set(auth).send({ key: 'x' });
    expect(noName.status).toBe(400);
  });

  it('gets a single prompt by key', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_score_lead', name: 'Lead Scoring' });
    const res = await request(app).get('/api/ai/prompts/ai_score_lead').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.prompt.key).toBe('ai_score_lead');

    const missing = await request(app).get('/api/ai/prompts/nope').set(auth);
    expect(missing.status).toBe(404);
  });

  it('creates multiple versions with incrementing numbers', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });

    const v1 = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'nvidia/nemotron', system_prompt: 'You are a helpful assistant.' });
    expect(v1.status).toBe(201);
    expect(v1.body.version.version).toBe(2);
    expect(v1.body.version.status).toBe('draft');

    const v2 = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'nvidia/nemotron', system_prompt: 'You are an expert assistant.' });
    expect(v2.status).toBe(201);
    expect(v2.body.version.version).toBe(3);

    const v3 = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'nvidia/nemotron', system_prompt: 'You are a senior assistant.' });
    expect(v3.status).toBe(201);
    expect(v3.body.version.version).toBe(4);

    const versions = await request(app).get('/api/ai/prompts/ai_draft_reply/versions').set(auth);
    expect(versions.status).toBe(200);
    expect(versions.body.versions).toHaveLength(4); // version 1 (auto) + 3 created
    expect(versions.body.versions.map((v: any) => v.version)).toEqual([1, 2, 3, 4]);
  });

  it('sets version status and archives previous active', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });

    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm1', system_prompt: 'v1 content' });
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions')
      .set(auth)
      .send({ model: 'm2', system_prompt: 'v2 content' });

    // Activate version 1 first, then version 2 to trigger archiving.
    await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions/1/status')
      .set(auth)
      .send({ status: 'active' });

    // Activate version 2
    const act = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions/2/status')
      .set(auth)
      .send({ status: 'active' });
    expect(act.status).toBe(200);
    expect(act.body.version.status).toBe('active');

    // Version 1 should now be archived
    const versions = await request(app).get('/api/ai/prompts/ai_draft_reply/versions').set(auth);
    const v1 = versions.body.versions.find((v: any) => v.version === 1);
    const v2 = versions.body.versions.find((v: any) => v.version === 2);
    expect(v1.status).toBe('archived');
    expect(v2.status).toBe('active');

    // Resolve active
    const active = await request(app).get('/api/ai/prompts/active/ai_draft_reply').set(auth);
    expect(active.status).toBe(200);
    expect(active.body.active.version).toBe(2);
  });

  it('404 on status update for missing version', async () => {
    const { app } = await freshApp();
    await request(app).post('/api/ai/prompts').set(auth).send({ key: 'ai_draft_reply', name: 'Reply' });
    const res = await request(app)
      .post('/api/ai/prompts/ai_draft_reply/versions/99/status')
      .set(auth)
      .send({ status: 'active' });
    expect(res.status).toBe(404);
  });
});
