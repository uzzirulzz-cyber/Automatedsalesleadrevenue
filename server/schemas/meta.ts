import { z } from 'zod';

export const metaCapiEventBody = z
  .object({
    datasetId: z.string().min(1, 'datasetId is required.'),
    eventName: z.string().min(1, 'eventName is required.').optional(),
    value: z.number().positive().optional(),
    currency: z.string().length(3, 'Currency must be a 3-letter ISO code.').optional(),
    email: z.string().email('Invalid email.').optional(),
    phone: z.string().min(1, 'Phone is required.').optional(),
    externalId: z.string().optional(),
    eventSourceUrl: z.string().url('Invalid event source URL.').optional(),
    actionSource: z.string().optional(),
    testEventCode: z.string().max(40, 'Test event code must be at most 40 characters.').optional(),
    eventTime: z.number().int().positive().optional(),
    customData: z.record(z.string(), z.unknown()).optional(),
    leadId: z.string().or(z.number()).optional(),
  })
  .strict();

export const metaWhatsappSendBody = z
  .object({
    phoneNumberId: z.string().min(1, 'phoneNumberId is required.'),
    to: z.string().min(1, 'Recipient phone number is required.'),
    mode: z.enum(['template', 'text']).optional().default('text'),
    body: z.string().min(1, 'Message body is required.').optional(),
    templateName: z.string().optional(),
    languageCode: z.string().optional(),
  })
  .refine(
    (data) => data.mode === 'text' ? data.body !== undefined : true,
    { message: 'body is required for text mode.', path: ['body'] },
  )
  .refine(
    (data) => data.mode === 'template' ? data.templateName !== undefined : true,
    { message: 'templateName is required for template mode.', path: ['templateName'] },
  )
  .strict();
