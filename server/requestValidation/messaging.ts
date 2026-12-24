// server/requestValidation/messaging.ts — communication channel, outbound
// message, and inbound webhook request validation extracted verbatim from the
// former server/requestValidation.ts monolith.
import type { RequestValidation } from './types.ts';
import { isBoundedString, isMemberOf, invalid, isRecord, valid } from './types.ts';

export type CommunicationChannel = 'email' | 'whatsapp' | 'sms' | 'voice';

export const COMMUNICATION_CHANNELS: readonly CommunicationChannel[] = ['email', 'whatsapp', 'sms', 'voice'];

export interface SendMessageInput {
  channel: CommunicationChannel;
  providerId: string;
  to: string;
  from?: string;
  subject?: string;
  body: string;
  leadId?: number;
  customerId?: string;
  idempotencyKey?: string;
}

export interface SendConversationMessageInput {
  conversationId: string;
  channel: CommunicationChannel;
  providerId: string;
  to: string;
  from?: string;
  body: string;
}

export function parseCommunicationChannel(value: unknown): RequestValidation<CommunicationChannel> {
  if (!isMemberOf(value, COMMUNICATION_CHANNELS)) {
    return invalid('channel must be one of: email, whatsapp, sms, voice.');
  }
  return valid(value as CommunicationChannel);
}

export function parseSendMessageInput(input: unknown): RequestValidation<SendMessageInput> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const channelResult = parseCommunicationChannel(input.channel);
  if (!channelResult.ok) return channelResult;

  const providerId = input.providerId === undefined ? '' : input.providerId;
  if (!isBoundedString(providerId, 120, false)) {
    return invalid('providerId must be a non-empty string of at most 120 characters.');
  }

  const to = input.to === undefined ? '' : input.to;
  if (!isBoundedString(to, 200, false)) {
    return invalid('to must be a non-empty string of at most 200 characters.');
  }

  const from = input.from === undefined ? undefined : input.from;
  if (from !== undefined && !isBoundedString(from, 200, true)) {
    return invalid('from must be a string of at most 200 characters.');
  }

  const subject = input.subject === undefined ? undefined : input.subject;
  if (subject !== undefined && !isBoundedString(subject, 200, true)) {
    return invalid('subject must be a string of at most 200 characters.');
  }

  const body = input.body === undefined ? '' : input.body;
  if (!isBoundedString(body, 4096, false)) {
    return invalid('body must be non-empty and no longer than 4096 characters.');
  }

  let leadId: number | undefined;
  if (input.leadId !== undefined) {
    if (typeof input.leadId !== 'number' || !Number.isSafeInteger(input.leadId) || input.leadId < 1) {
      return invalid('leadId must be a positive integer.');
    }
    leadId = input.leadId;
  }

  const customerId = input.customerId === undefined ? undefined : input.customerId;
  if (customerId !== undefined && !isBoundedString(customerId, 120, false)) {
    return invalid('customerId must be a non-empty string of at most 120 characters.');
  }

  const idempotencyKey = input.idempotencyKey === undefined ? undefined : input.idempotencyKey;
  if (idempotencyKey !== undefined && !isBoundedString(idempotencyKey, 120, false)) {
    return invalid('idempotencyKey must be a non-empty string of at most 120 characters.');
  }

  return valid({
    channel: channelResult.value,
    providerId: providerId.trim(),
    to: to.trim(),
    ...(from !== undefined ? { from: from.trim() } : {}),
    ...(subject !== undefined ? { subject: subject.trim() } : {}),
    body: body.trim(),
    ...(leadId !== undefined ? { leadId } : {}),
    ...(customerId !== undefined ? { customerId: customerId.trim() } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey: idempotencyKey.trim() } : {}),
  });
}

export function parseSendConversationMessageInput(
  input: unknown,
): RequestValidation<SendConversationMessageInput> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const channelResult = parseCommunicationChannel(input.channel);
  if (!channelResult.ok) return channelResult;

  const conversationId = input.conversationId === undefined ? '' : input.conversationId;
  if (!isBoundedString(conversationId, 120, false)) {
    return invalid('conversationId must be a non-empty string of at most 120 characters.');
  }

  const providerId = input.providerId === undefined ? '' : input.providerId;
  if (!isBoundedString(providerId, 120, false)) {
    return invalid('providerId must be a non-empty string of at most 120 characters.');
  }

  const to = input.to === undefined ? '' : input.to;
  if (!isBoundedString(to, 200, false)) {
    return invalid('to must be a non-empty string of at most 200 characters.');
  }

  const from = input.from === undefined ? undefined : input.from;
  if (from !== undefined && !isBoundedString(from, 200, true)) {
    return invalid('from must be a string of at most 200 characters.');
  }

  const body = input.body === undefined ? '' : input.body;
  if (!isBoundedString(body, 4096, false)) {
    return invalid('body must be non-empty and no longer than 4096 characters.');
  }

  return valid({
    conversationId: conversationId.trim(),
    channel: channelResult.value,
    providerId: providerId.trim(),
    to: to.trim(),
    ...(from !== undefined ? { from: from.trim() } : {}),
    body: body.trim(),
  });
}

export function parseInboundWebhookProviderId(input: unknown): RequestValidation<string> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const providerId = input.providerId === undefined ? '' : input.providerId;
  if (!isBoundedString(providerId, 120, false)) {
    return invalid('providerId must be a non-empty string of at most 120 characters.');
  }
  return valid(providerId.trim());
}
