import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadDb } from '../../server/db.ts';
import {
  brokenJsonResponse,
  importAiWithEnv,
  jsonResponse,
  leadFixture,
  setupEnvLifecycle,
} from './helpers.ts';

setupEnvLifecycle();

// ---------------------------------------------------------------------------
// server/ai.ts — NVIDIA insight/scoring/reply client (unit, fetch stubbed).
// ---------------------------------------------------------------------------

describe('AI insight & scoring client (server/ai.ts)', () => {
  beforeEach(() => {
    delete process.env.NVIDIA_API_KEY;
    delete process.env.NVIDIA_MODEL;
  });

  it('degrades callNvidia to an exact 503 without NVIDIA_API_KEY', async () => {
    const ai = await importAiWithEnv();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await ai.callNvidia([{ role: 'user', content: 'hello' }]);

    expect(result).toEqual({
      error: 'NVIDIA_API_KEY is not configured in Settings > Secrets.',
      statusCode: 503,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the latest key and stops sending immediately when it is cleared', async () => {
    const ai = await importAiWithEnv();
    const fetchMock = vi.fn(async (_url: unknown, _init: RequestInit) =>
      jsonResponse(200, { choices: [{ message: { content: 'ok' } }] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    for (const value of ['first', 'second']) {
      vi.stubEnv('NVIDIA_API_KEY', ' ' + value + ' ');
      await ai.callNvidia([{ role: 'user', content: 'hello' }]);
      expect(fetchMock.mock.calls.at(-1)?.[1].headers).toMatchObject({ Authorization: 'Bearer ' + value });
    }
    vi.stubEnv('NVIDIA_API_KEY', '   ');
    expect(await ai.callNvidia([])).toMatchObject({ statusCode: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('sends the configured model, system prompt and JSON mode to NVIDIA', async () => {
    const ai = await importAiWithEnv({
      NVIDIA_API_KEY: 'nvidia-test-key',
      NVIDIA_MODEL: 'playbeat-test-model',
    });
    const fetchMock = vi.fn(async () =>
      jsonResponse(200, {
        choices: [{ message: { content: '{"summary":"All clear."}' } }],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const state = await loadDb();

    const result = await ai.generateExecutiveInsights(state);

    expect(result.report?.summary).toBe('All clear.');
    const [url, init] = (fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0];
    expect(String(url)).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect((init.headers as Record<string, string>)['Authorization']).toBe('Bearer nvidia-test-key');
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe('playbeat-test-model'); // from NVIDIA_MODEL env
    expect(body.messages).toHaveLength(2);
    expect(body.messages[0].role).toBe('system');
    expect(body.messages[0].content).toContain('chief financial and growth intelligence engine');
    expect(body.messages[1].role).toBe('user');
    expect(body.messages[1].content).toContain(`$${state.wallet.usd.toFixed(2)}`);
    expect(body.response_format).toEqual({ type: 'json_object' }); // jsonMode
    expect(body.max_tokens).toBe(8192);
    expect(body.reasoning_budget).toBe(4096);
    expect(body.stream).toBe(false);
  });

  it('parses a fenced JSON executive report and normalizes recommendations', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    const report = {
      summary: 'Growth is accelerating.',
      leadQualityPct: 72,
      campaignRoiPct: 31,
      projectedGrowthPct: 12.5,
      recommendations: [
        { title: 'Double down', impact: 'high', module: 'Campaigns' },
        'not-an-object', // filtered out
        { impact: 'medium' }, // defaults for title/module
      ],
    };
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          choices: [{ message: { content: '```json\n' + JSON.stringify(report) + '\n```' } }],
        }),
      ),
    );
    const state = await loadDb();

    const result = await ai.generateExecutiveInsights(state);

    expect(result.error).toBeUndefined();
    expect(result.report).toEqual({
      summary: 'Growth is accelerating.',
      leadQualityPct: 72,
      campaignRoiPct: 31,
      projectedGrowthPct: 12.5,
      recommendations: [
        { title: 'Double down', impact: 'high', module: 'Campaigns' },
        { title: 'Recommendation', impact: 'medium', module: 'CRM' },
      ],
      generatedAt: expect.any(String),
    });
  });

  it('maps NVIDIA API errors: 4xx status passthrough, 429/5xx to 502, unparsable to fallback', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    const state = await loadDb();

    const cases: Array<[unknown, number, number | undefined, string]> = [
      // 429 (rate limited) → translated to 502.
      [{ error: { message: 'rate limited' } }, 429, 502, 'rate limited'],
      // 5xx → translated to 502.
      [{ error: { message: 'model overloaded' } }, 500, 502, 'model overloaded'],
      // Other 4xx statuses pass through untouched.
      [{ error: { message: 'invalid request body' } }, 400, 400, 'invalid request body'],
    ];
    for (const [payload, status, statusCode, error] of cases) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(status, payload)),
      );
      expect(await ai.generateExecutiveInsights(state)).toEqual({ error, statusCode });
    }

    // Non-JSON error body → status-coded fallback message.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => brokenJsonResponse(503)),
    );
    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'NVIDIA API request failed (503).',
      statusCode: 502,
    });

    // Network-level rejection → 502 with the thrown message.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('ECONNRESET');
      }),
    );
    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'ECONNRESET',
      statusCode: 502,
    });
  });

  it('reports empty, refused, and truncated NVIDIA content as 502 errors', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

    const cases: Array<Record<string, unknown>> = [
      { choices: [{ message: { content: '', refusal: 'Cannot comply with that request.' } }] },
      { choices: [{ finish_reason: 'length', message: { content: '' } }] },
      { choices: [] },
      {},
    ];
    const expected = [
      'Cannot comply with that request.',
      'NVIDIA response exceeded its token budget.',
      'NVIDIA returned an empty response.',
      'NVIDIA returned an empty response.',
    ];
    for (const [payload, error] of cases.map((p, i) => [p, expected[i]] as const)) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(200, payload)),
      );
      const result = await ai.draftWhatsAppReply('Ada', 'Analytical Engines', []);
      expect(result).toEqual({ error, statusCode: 502 });
    }
  });

  it('returns an unparsable-report error when the model returns no JSON', async () => {
    const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: 'no json here' } }] })),
    );
    const state = await loadDb();

    expect(await ai.generateExecutiveInsights(state)).toEqual({
      error: 'NVIDIA returned an unparsable executive report.',
      statusCode: 502,
    });
  });

  describe('scoreAndEnrichLead', () => {
    it('scores a lead and echoes its fields in the prompt', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      const fetchMock = vi.fn(async () =>
        jsonResponse(200, {
          choices: [
            {
              message: {
                content:
                  '{"score": 88, "rationale": "Strong buying signals", "nextAction": "Send pilot pricing"}',
              },
            },
          ],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await ai.scoreAndEnrichLead(leadFixture);

      expect(result).toEqual({
        score: 88,
        rationale: 'Strong buying signals',
        nextAction: 'Send pilot pricing',
      });
      const body = JSON.parse(
        String((fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0][1]!.body),
      );
      expect(body.messages[1].content).toContain(`Name: ${leadFixture.name}`);
      expect(body.messages[1].content).toContain(`Company: ${leadFixture.company}`);
      expect(body.messages[1].content).toContain(`Deal Value: $${leadFixture.dealValue}`);
      expect(body.messages[0].content).toContain('Return ONLY compact JSON');
    });

    it('clamps scores into 1-100 and falls back to the stored score on bad data', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

      const replyWith = async (content: string) => {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => jsonResponse(200, { choices: [{ message: { content } }] })),
        );
        return ai.scoreAndEnrichLead(leadFixture);
      };

      expect((await replyWith('{"score": 250, "rationale": "r", "nextAction": "a"}')).score).toBe(100);
      expect((await replyWith('{"score": 0.5, "rationale": "r", "nextAction": "a"}')).score).toBe(1);
      // Non-numeric score falls back to the lead's existing score.
      expect((await replyWith('{"score": "not-a-number", "rationale": "r", "nextAction": "a"}')).score).toBe(
        42,
      );
    });

    it('propagates API failures and unparsable scoring payloads', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(401, { error: { message: 'bad key' } })),
      );
      expect(await ai.scoreAndEnrichLead(leadFixture)).toEqual({ error: 'bad key', statusCode: 401 });

      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(200, { choices: [{ message: { content: 'totally not json' } }] })),
      );
      expect(await ai.scoreAndEnrichLead(leadFixture)).toEqual({
        error: 'AI lead scoring returned an unparsable response.',
        statusCode: 502,
      });
    });
  });

  describe('draftWhatsAppReply', () => {
    it('drafts a reply from the last six transcript messages', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      const fetchMock = vi.fn(async () =>
        jsonResponse(200, {
          choices: [{ message: { content: 'Sure, your pilot starts Monday at 9am.' } }],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const messages = Array.from({ length: 8 }, (_, i) => ({
        direction: i % 2 === 0 ? 'in' : 'out',
        text: `transcript-message-${i + 1}`,
      }));
      const result = await ai.draftWhatsAppReply('Ada Lovelace', 'Analytical Engines', messages);

      expect(result).toEqual({ reply: 'Sure, your pilot starts Monday at 9am.' });
      const prompt = JSON.parse(
        String((fetchMock.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>)[0][1]!.body),
      ).messages[1].content;
      expect(prompt).toContain(
        'Draft a crisp, professional WhatsApp Business reply to Ada Lovelace (Analytical Engines)',
      );
      // Only the last six messages make it into the transcript.
      for (let i = 3; i <= 8; i++) expect(prompt).toContain(`transcript-message-${i}`);
      expect(prompt).not.toContain('transcript-message-1');
      expect(prompt).not.toContain('transcript-message-2');
      // Inbound messages are attributed to the contact, outbound to the agent.
      expect(prompt).toContain('Ada Lovelace: transcript-message-3');
      expect(prompt).toContain('PlayBeat Agent: transcript-message-4');
    });

    it('propagates drafting failures', async () => {
      const ai = await importAiWithEnv({ NVIDIA_API_KEY: 'nvidia-test-key' });
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => jsonResponse(503, { error: { message: 'upstream down' } })),
      );

      expect(await ai.draftWhatsAppReply('Ada', 'Analytical Engines', [])).toEqual({
        error: 'upstream down',
        statusCode: 502,
      });
    });
  });
});
