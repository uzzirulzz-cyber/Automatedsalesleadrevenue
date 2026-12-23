import { z } from 'zod';

export const polarProductBody = z
  .object({
    organizationId: z.string().min(1, 'organizationId is required.'),
    name: z.string().min(1, 'name is required.').max(200),
    description: z.string().max(1000).optional(),
    priceUsdCents: z.number().int().positive('priceUsdCents must be a positive integer.'),
    recurringInterval: z.enum(['month', 'year']).optional(),
  })
  .strict();

export const polarCheckoutBody = z
  .object({
    productId: z.string().min(1, 'productId is required.'),
    customerEmail: z.string().email('Invalid customer email.').optional(),
  })
  .strict();
