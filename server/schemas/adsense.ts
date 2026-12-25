import { z } from 'zod';
import { positiveIdParam } from './common.ts';

export const adsenseAccountIdParam = z
  .object({
    accountId: z.string().regex(/^(?:pub-)?[0-9]+$/, 'Invalid AdSense publisher account ID.'),
  })
  .strict();

export const adsenseSiteBody = z
  .object({
    domain: z
      .string()
      .min(1, 'Domain is required.')
      .max(253, 'Domain must be at most 253 characters.')
      .describe('AdSense site domain.'),
  })
  .strict();

export const adsenseReportQuery = z
  .object({
    startDate: z.string().min(1, 'startDate is required.'),
    endDate: z.string().min(1, 'endDate is required.'),
    siteId: z.string().optional(),
  })
  .strict();

export const ga4PropertyIdParam = z.object({ propertyId: positiveIdParam }).strict();

export const ga4ReportBody = z
  .object({
    startDate: z.string().min(1, 'startDate is required.'),
    endDate: z.string().min(1, 'endDate is required.'),
    domain: z.string().min(1).max(253).optional(),
  })
  .strict();

export const adsenseGa4MappingBody = z
  .object({
    domain: z.string().min(1, 'Domain is required.').max(253),
    sourceId: z.string().min(1, 'sourceId is required.').max(128),
    adsenseAccountId: z.string().optional(),
    adsenseAccountName: z.string().optional(),
    adsenseSiteId: z.string().optional(),
    adsenseSiteName: z.string().optional(),
    ga4PropertyId: z.string().optional(),
    ga4PropertyName: z.string().optional(),
    active: z.boolean().optional(),
  })
  .strict();
