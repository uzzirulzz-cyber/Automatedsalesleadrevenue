import { z } from 'zod';

export const cloudflareDomainQuery = z
  .object({
    domain: z.string().min(1, 'Domain is required.').max(253).optional(),
  })
  .strict();

export const cloudflareZoneBody = z
  .object({
    domain: z.string().min(1, 'Domain is required.').max(253).optional(),
  })
  .strict();

export const cloudflareDnsRecordBody = z
  .object({
    zoneId: z.string().min(1, 'zoneId is required.'),
    type: z.enum(['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV']).optional().default('A'),
    name: z.string().min(1, 'name is required.'),
    content: z.string().min(1, 'content is required.'),
    proxied: z.boolean().optional(),
    ttl: z.number().int().positive().optional(),
  })
  .strict();

export const cloudflareDnsParams = z.object({
  zoneId: z.string().min(1, 'zoneId is required.'),
  recordId: z.string().min(1, 'recordId is required.'),
});

export const cloudflareZoneIdBody = z
  .object({
    zoneId: z.string().min(1, 'zoneId is required.'),
  })
  .strict();

export const cloudflareBucketBody = z
  .object({
    name: z.string().min(1, 'name is required.').max(63),
  })
  .strict();

/** Snapshot uploads accept an optional bucket name and otherwise use the default bucket. */
export const cloudflareSnapshotBody = z
  .object({
    name: z.string().min(1, 'name is required.').max(63).optional(),
  })
  .strict();

export const cloudflareBucketQuery = z
  .object({
    bucket: z.string().min(1, 'bucket is required.').optional(),
  })
  .strict();
