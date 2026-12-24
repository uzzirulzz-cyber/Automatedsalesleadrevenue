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

/** Body for minting a new rotatable admin credential (B4). */
export const adminCredentialCreateBody = z
  .object({
    label: z.string().min(1, 'label is required.').max(120),
    ttlDays: z.number().int().min(1).max(365).optional().default(30),
  })
  .strict();

/** Route params for revoking an admin credential. */
export const adminCredentialParams = z.object({
  id: z.string().min(1, 'id is required.'),
});
