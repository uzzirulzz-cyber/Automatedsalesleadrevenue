import { z } from 'zod';

export const qatomCatalogSearchInput = z
  .object({
    query: z.string().max(500).optional(),
    kind: z.enum(['digital', 'services', 'livetv']).optional().default('digital'),
    // Coerced because these arrive as strings on the GET query variant.
    max_price_usd: z.coerce.number().positive().optional(),
    limit: z.coerce.number().int().min(1).max(25).optional().default(8),
  })
  .strict();

export const qatomFeedbackBody = z
  .object({
    message: z.string().min(3, 'message must be between 3 and 500 characters.').max(500),
    rating: z.number().int().min(1).max(5).optional().default(5),
  })
  .strict();

export const qatomServiceQuoteBody = z
  .object({
    sku: z.string().min(1, 'sku is required.'),
    company_name: z.string().max(200).optional().default('Client Organization'),
    currency: z.enum(['USD', 'PKR']).optional().default('USD'),
  })
  .strict();

export const qatomSkuVerifyBody = z
  .object({
    sku: z.string().min(1, 'sku is required.'),
  })
  .strict();
