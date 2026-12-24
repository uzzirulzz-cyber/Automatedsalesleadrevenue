import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getExpressApp } from '../server.ts';
import { enforceApiOrigin } from '../server/originGuard.ts';

/**
 * Cross-origin request guard (server/originGuard.ts).
 *
 * Mutating /api requests that disclose a browser Origin/Referer must match the
 * configured APP_URL origin (plus localhost dev origins outside production).
 * Requests without an Origin header (server-to-server, curl, tests) and the
 * signature-verified webhook endpoints pass through untouched.
 */

describe('originGuard — enforceApiOrigin', () => {
  let app: Express;

  beforeAll(async () => {
    process.env['APP_URL'] = 'https://playbeat.digital';
    delete process.env['NODE_ENV'];
    app = await getExpressApp();
  }, 30_000);

  afterAll(() => {
    delete process.env['APP_URL'];
  });

  it('rejects a mutating /api request with a foreign Origin header', async () => {
    const response = await request(app).post('/api/leads').set('Origin', 'https://evil.example.com').send({});
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Cross-origin API request rejected.');
  }, 10_000);

  it('rejects a mutating request whose Referer is a foreign origin', async () => {
    const response = await request(app)
      .post('/api/leads')
      .set('Referer', 'https://evil.example.com/page')
      .send({});
    expect(response.status).toBe(403);
    expect(response.body.error).toBe('Cross-origin API request rejected.');
  }, 10_000);

  it('allows requests without an Origin/Referer header (non-browser clients)', async () => {
    // No Origin: guard must pass through to the route itself (validation 400).
    const response = await request(app).post('/api/leads').send({});
    expect(response.status).toBe(400);
    expect(response.body.error).not.toBe('Cross-origin API request rejected.');
  }, 10_000);

  it('allows mutating requests from the configured APP_URL origin', async () => {
    const response = await request(app).post('/api/leads').set('Origin', 'https://playbeat.digital').send({});
    expect(response.status).toBe(400); // zod validation, not the origin guard
    expect(response.body.error).not.toBe('Cross-origin API request rejected.');
  }, 10_000);

  it('allows localhost dev origins outside production', async () => {
    const response = await request(app).post('/api/leads').set('Origin', 'http://localhost:5173').send({});
    expect(response.body.error).not.toBe('Cross-origin API request rejected.');
  }, 10_000);

  it('does not guard GET requests even with a foreign Origin', async () => {
    const response = await request(app).get('/api/state').set('Origin', 'https://evil.example.com');
    expect(response.status).toBe(200);
  }, 10_000);

  it('exempts the signature-verified webhook endpoints', async () => {
    const response = await request(app)
      .post('/api/communications/webhooks/meta')
      .set('Origin', 'https://evil.example.com')
      .send({});
    // Reaches the webhook handler, which fails closed on signature/verification.
    expect(response.body.error).not.toBe('Cross-origin API request rejected.');
    expect([400, 401, 403, 503]).toContain(response.status);
  }, 10_000);
});

describe('originGuard — unit behaviour in production', () => {
  const makeRes = () => {
    const res: Record<string, unknown> = { statusCode: 0, body: null as unknown };
    res.status = (code: number) => {
      res.statusCode = code;
      return res;
    };
    res.json = (payload: unknown) => {
      res.body = payload;
      return res;
    };
    return res as never;
  };
  const makeReq = (method: string, headers: Record<string, string>, path = '/api/leads') =>
    ({ method, headers, path }) as never;

  it('rejects localhost origins in production', () => {
    const prev = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    try {
      const res = makeRes();
      enforceApiOrigin(makeReq('POST', { origin: 'http://localhost:5173' }), res, () => {});
      expect((res as { statusCode: number }).statusCode).toBe(403);
    } finally {
      if (prev === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = prev;
    }
  });

  it('passes non-mutating methods through', () => {
    const res = makeRes();
    let nexted = false;
    enforceApiOrigin(makeReq('GET', { origin: 'https://evil.example.com' }), res, () => {
      nexted = true;
    });
    expect(nexted).toBe(true);
    expect((res as { statusCode: number }).statusCode).toBe(0);
  });
});
