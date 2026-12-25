import crypto from 'node:crypto';
import { loadDb, saveDb } from '../db/connection.ts';
import type { CommunicationConversation, CommunicationMessage } from '../../src/types.ts';
import { resolveProviderStatus } from './providers.ts';
import { newConversationId, sendMessage } from './sending.ts';

export function validateApprovedEmail(raw: unknown) {
  if (!raw || typeof raw !== 'object') return { error: 'Compose request must be an object.' } as const;
  const b = raw as Record<string, unknown>;
  if (b.approved !== true)
    return { error: 'Explicit operator approval is required for this email.' } as const;
  const to = typeof b.to === 'string' ? b.to.trim() : '';
  const subject = typeof b.subject === 'string' ? b.subject.trim() : '';
  const body = typeof b.body === 'string' ? b.body.trim() : '';
  if (to.length > 200 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(to))
    return { error: 'Enter exactly one valid recipient email.' } as const;
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject))
    return { error: 'Enter a valid subject.' } as const;
  if (!body || body.length > 4096) return { error: 'Enter an email body up to 4096 characters.' } as const;
  if ('from' in b || 'cc' in b || 'bcc' in b || 'attachments' in b)
    return {
      error: 'This composer sends from the configured provider to one recipient, without attachments.',
    } as const;
  return { value: { to, subject, body } } as const;
}

/** Owner-approved single email; the configured sender is never caller-overridden. */
export async function composeApprovedEmail(
  raw: unknown,
  env: Record<string, string | undefined>,
): Promise<
  | { message: CommunicationMessage; conversation: CommunicationConversation; duplicate: boolean }
  | { error: string }
> {
  const parsed = validateApprovedEmail(raw);
  if ('error' in parsed) return { error: parsed.error || 'Invalid email compose request.' };
  const { to, subject, body } = parsed.value;
  const initial = await loadDb();
  const provider = initial.communications.providers.find(
    (p) => p.id === 'email-resend' && p.channel === 'email',
  );
  if (!provider?.senderIdentity) return { error: 'A configured email sender is required.' };
  const key =
    'pb-compose-' +
    crypto
      .createHash('sha256')
      .update(JSON.stringify([provider.senderIdentity, to, subject, body]))
      .digest('hex');
  const prior = initial.communications.messages.find(
    (m) =>
      m.idempotencyKey === key &&
      m.providerMessageId &&
      (m.status === 'sent' || m.status === 'delivered' || m.status === 'read'),
  );
  let message = prior;
  if (!message) {
    const status = await resolveProviderStatus(provider, env);
    if (!status.authenticated || !status.operational)
      return {
        error: 'Email provider is not authenticated: ' + (status.lastError || 'check provider connection'),
      };
    const result = await sendMessage(
      { channel: 'email', providerId: provider.id, to, subject, body, idempotencyKey: key },
      env,
    );
    if (result.error || !result.message?.providerMessageId || result.message.status !== 'sent')
      return {
        error: result.error || 'No provider receipt was returned. Verify email logs before retrying.',
      };
    message = result.message;
  }
  // Read fresh persisted state, then attach the provider receipt to a real thread.
  const state = await loadDb();
  const saved = state.communications.messages.find(
    (m) =>
      m.providerMessageId === message!.providerMessageId &&
      m.to === to &&
      m.subject === subject &&
      m.body === body,
  );
  if (!saved)
    return {
      error:
        'Provider accepted email but local receipt could not be verified. Do not retry without checking provider logs.',
    };
  let conversation = state.communications.conversations.find((c) => c.id === saved.conversationId);
  if (!conversation) {
    conversation = state.communications.conversations.find(
      (c) =>
        c.channel === 'email' &&
        c.participantEmail?.toLowerCase() === to.toLowerCase() &&
        c.subject === subject,
    );
  }
  if (!conversation) {
    conversation = {
      id: newConversationId(),
      channel: 'email',
      participantName: to,
      participantEmail: to,
      subject,
      lastMessageAt: saved.timestamp,
      unreadCount: 0,
      status: 'open',
    };
    state.communications.conversations.unshift(conversation);
  }
  saved.conversationId = conversation.id;
  saved.idempotencyKey = key;
  conversation.lastMessageAt = saved.timestamp;
  conversation.status = 'open';
  await saveDb(state);
  return { message: saved, conversation, duplicate: Boolean(prior) };
}
