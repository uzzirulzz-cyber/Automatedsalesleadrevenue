import { z } from 'zod';

/** Positive integer ID, as a string (from URL params) or number (from body/query). */
export const positiveIdParam = z.string().regex(/^[1-9]\d*$/, 'ID must be a positive integer.');

export const positiveId = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()])
  .transform((val) => (typeof val === 'string' ? parseInt(val, 10) : val));

/** Non-empty string with a maximum length. */
export const boundedString = (max: number) =>
  z.string().min(1, 'Must be a non-empty string.').max(max, `Must be at most ${max} characters.`);

/** Optional bounded string (undefined allowed). */
export const optionalBoundedString = (max: number) => z.string().max(max).optional().or(z.literal(''));

/** ISO datetime string. */
export const isoDateTime = z.string().datetime({ offset: true });

/** Pagination query parameters. */
export const paginationQuery = z
  .object({
    limit: z
      .string()
      .regex(/^\d+$/, 'Limit must be a positive integer.')
      .transform((val) => parseInt(val, 10))
      .optional()
      .default(24),
    offset: z
      .string()
      .regex(/^\d+$/, 'Offset must be a non-negative integer.')
      .transform((val) => parseInt(val, 10))
      .optional()
      .default(0),
  })
  .strict();
