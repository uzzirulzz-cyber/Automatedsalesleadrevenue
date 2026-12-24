import { z } from 'zod';
import { positiveId } from './common.ts';

export const aiScoreLeadParams = z.object({
  id: positiveId,
});

export const aiDraftReplyBody = z
  .object({
    chatId: positiveId,
  })
  .strict();
