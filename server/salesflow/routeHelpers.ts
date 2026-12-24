import type { Request } from 'express';

export const actorOf = (body: unknown): string => {
  const value = (body as Record<string, unknown> | undefined)?.actor;
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 60) : 'PlayBeat Admin';
};

/** Maps a workflow error onto 403 (approval/consent gate), 404 (missing row) or 400. */
export function errorStatus(error: string): 400 | 403 | 404 {
  if (error.includes('requires operator approval') || error.includes('approvalRef')) return 403;
  if (error.includes('not found')) return 404;
  if (
    error.includes('opted out') ||
    error.includes('requires recorded consent') ||
    error.includes('marked sent') ||
    error.includes('Operator approval is required') ||
    error.includes('can be sent')
  ) {
    return 403;
  }
  return 400;
}

export const idOf = (value: unknown): number => Number(value);
export const bodyOf = (req: Request): Record<string, unknown> => (req.body || {}) as Record<string, unknown>;
