// server/communications/conversation.ts — conversation and message CRUD
// Extracted from server/communications.ts (Phase 1: module separation)

import type {
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationState,
  EcosystemState,
} from '../../src/types.ts';
import { loadDb, saveDb } from '../db/connection.ts';
import { sendMessage } from './sending.ts';

export interface SendConversationMessageInput {
  conversationId: string;
  channel: CommunicationChannel;
  providerId: string;
  to: string;
  from?: string;
  body: string;
}

export async function getConversations(): Promise<CommunicationState> {
  const state = await loadDb();
  return state.communications;
}

export async function getConversation(conversationId: string): Promise<{
  state: EcosystemState;
  conversation?: CommunicationConversation;
  messages: CommunicationMessage[];
  error?: string;
}> {
  const state = await loadDb();
  const conversation = state.communications.conversations.find((c) => c.id === conversationId);
  if (!conversation) {
    return { state, messages: [], error: 'Conversation not found.' };
  }

  conversation.unreadCount = 0;
  const messages = state.communications.messages
    .filter((m) => m.conversationId === conversationId)
    .sort((a, b) => a.timestamp.localeCompare(b.timestamp));

  const saved = await saveDb(state);
  return { state: saved, conversation, messages };
}

export async function sendConversationMessage(
  input: SendConversationMessageInput,
  env: Record<string, string | undefined>,
): Promise<{
  state: EcosystemState;
  conversation?: CommunicationConversation;
  message?: CommunicationMessage;
  error?: string;
}> {
  const state = await loadDb();
  const conversation = state.communications.conversations.find((c) => c.id === input.conversationId);
  if (!conversation) {
    return { state, error: 'Conversation not found.' };
  }

  const provider = state.communications.providers.find((p) => p.id === input.providerId);
  if (!provider) {
    return { state, error: 'Communication provider not found.' };
  }

  const sendResult = await sendMessage(
    {
      channel: input.channel,
      providerId: input.providerId,
      to: input.to,
      from: input.from,
      body: input.body,
      leadId: conversation.leadId,
      customerId: conversation.customerId,
    },
    env,
  );

  if (sendResult.error) {
    return { state, error: sendResult.error };
  }

  const message = sendResult.message;
  if (!message) {
    return { state, error: 'Message send returned no result.' };
  }

  // sendMessage persisted its own state snapshot (including this message);
  // re-load the fresh state before applying conversation updates so the
  // just-persisted message is never clobbered by a stale snapshot.
  const freshState = await loadDb();
  const freshConversation = freshState.communications.conversations.find(
    (c) => c.id === input.conversationId,
  );
  if (!freshConversation) {
    return { state: freshState, error: 'Conversation not found.' };
  }

  message.conversationId = freshConversation.id;
  freshConversation.status = 'open';
  freshConversation.unreadCount = 0;

  const hasMessage = freshState.communications.messages.some((m) => m.id === message.id);
  if (!hasMessage) {
    freshState.communications.messages.unshift(message);
  } else {
    freshState.communications.messages = freshState.communications.messages.map((m) =>
      m.id === message.id ? { ...message } : m,
    );
  }

  const saved = await saveDb(freshState);
  return {
    state: saved,
    conversation: freshConversation,
    message,
  };
}
