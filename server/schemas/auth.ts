import { z } from 'zod';

export const authUrlQuery = z
  .object({
    scopeMode: z.enum(['identity', 'gcp', 'adsense']).optional().default('identity'),
    callbackPath: z
      .enum(['/auth/callback', '/api/callback', '/api/callbacl'])
      .optional()
      .default('/auth/callback'),
  })
  .strict();
