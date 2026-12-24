import { describe, expect, it } from 'vitest';
import { aiDraftReplyBody, aiScoreLeadParams } from '../server/schemas/ai.ts';

describe('ai score lead params schema', () => {
  it('accepts a valid positive integer ID as string', () => {
    const result = aiScoreLeadParams.safeParse({ id: '42' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.id).toBe(42);
  });

  it('accepts a valid positive integer ID as number', () => {
    const result = aiScoreLeadParams.safeParse({ id: 42 });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.id).toBe(42);
  });

  it('rejects zero', () => {
    const result = aiScoreLeadParams.safeParse({ id: '0' });
    expect(result.success).toBe(false);
  });

  it('rejects negative', () => {
    const result = aiScoreLeadParams.safeParse({ id: '-1' });
    expect(result.success).toBe(false);
  });

  it('rejects non-numeric', () => {
    const result = aiScoreLeadParams.safeParse({ id: 'abc' });
    expect(result.success).toBe(false);
  });

  it('rejects missing id', () => {
    const result = aiScoreLeadParams.safeParse({});
    expect(result.success).toBe(false);
  });
});

describe('ai draft reply schema', () => {
  it('accepts a valid chatId as number', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: 42 });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.chatId).toBe(42);
  });

  it('accepts a valid chatId as string', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: '42' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.chatId).toBe(42);
  });

  it('rejects missing chatId', () => {
    const result = aiDraftReplyBody.safeParse({});
    expect(result.success).toBe(false);
  });

  it('rejects zero chatId', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: 0 });
    expect(result.success).toBe(false);
  });

  it('rejects negative chatId', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: -1 });
    expect(result.success).toBe(false);
  });

  it('rejects non-numeric chatId', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: 'abc' });
    expect(result.success).toBe(false);
  });

  it('rejects extra properties', () => {
    const result = aiDraftReplyBody.safeParse({ chatId: 42, extra: 'nope' });
    expect(result.success).toBe(false);
  });
});
