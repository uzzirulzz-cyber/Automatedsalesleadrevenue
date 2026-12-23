import { z } from 'zod';

export const storefrontCatalogQuery = z
  .object({
    q: z.string().max(200).optional().default(''),
    category: z.string().max(100).optional().default('all'),
    maxPriceUsd: z.number().positive().optional(),
    limit: z.number().int().min(1).max(100).optional().default(24),
    offset: z.number().int().min(0).optional().default(0),
  })
  .strict();
