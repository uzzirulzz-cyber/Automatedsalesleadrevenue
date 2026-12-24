import request from 'supertest';
import type { Express } from 'express';
import { describe, expect, it } from 'vitest';
import express from 'express';
import { z } from 'zod';
import { validate } from '../server/validation.ts';

const TestSchema = z.object({
  name: z.string().min(1, 'Name is required.').max(100),
  email: z.string().email('Invalid email.'),
  age: z.number().min(18).max(120),
});

function makeApp(): Express {
  const app = express();
  app.use(express.json());
  app.post(
    '/test',
    validate('body', TestSchema),
    (_req, res) => {
      res.json({ ok: true, received: (_req as any).validated.body });
    },
  );
  app.get(
    '/test-query',
    validate('query', TestSchema.omit({ age: true }).partial()),
    (_req, res) => {
      res.json({ ok: true, received: (_req as any).validated.query });
    },
  );
  app.get(
    '/test-params/:id',
    validate('params', z.object({ id: z.string().min(1) })),
    (_req, res) => {
      res.json({ ok: true, received: (_req as any).validated.params });
    },
  );
  return app;
}

describe('validate middleware', () => {
  it('accepts a valid body and attaches parsed data to req.validated', async () => {
    const app = makeApp();
    const response = await request(app).post('/test').send({
      name: 'Ada',
      email: 'ada@example.com',
      age: 30,
    });
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.received).toEqual({ name: 'Ada', email: 'ada@example.com', age: 30 });
  });

  it('rejects an invalid body with a structured 400 response', async () => {
    const app = makeApp();
    const response = await request(app).post('/test').send({
      name: '',
      email: 'not-an-email',
      age: 10,
    });
    expect(response.status).toBe(400);
    expect(response.body.error).toBe('Invalid request.');
    expect(response.body.source).toBe('body');
    expect(Array.isArray(response.body.issues)).toBe(true);
    expect(response.body.issues.length).toBeGreaterThan(0);
  });

  it('rejects a missing body', async () => {
    const app = makeApp();
    const response = await request(app).post('/test').send({});
    expect(response.status).toBe(400);
    expect(response.body.source).toBe('body');
  });

  it('accepts a valid query and attaches parsed data', async () => {
    const app = makeApp();
    const response = await request(app).get('/test-query?name=Ada&email=ada@example.com');
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
  });

  it('rejects an invalid query', async () => {
    const app = makeApp();
    const response = await request(app).get('/test-query?name=&email=bad');
    expect(response.status).toBe(400);
    expect(response.body.source).toBe('query');
  });

  it('accepts valid params', async () => {
    const app = makeApp();
    const response = await request(app).get('/test-params/123');
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
  });

  it('rejects empty params', async () => {
    const app = makeApp();
    const response = await request(app).get('/test-params/');
    // Express won't match an empty segment, so this tests a missing path segment scenario.
    // A more direct test would be a param that fails the schema.
    expect(response.status).toBe(404);
  });
});
