// server/communications/history.ts — communication history by lead/customer
// Extracted from server/communications.ts (Phase 1: module separation)

import type { CommunicationState } from '../../src/types.ts';
import { loadDb } from '../db/connection.ts';

export async function getCommunicationHistory(
  entityType: 'lead' | 'customer',
  entityId: number | string,
): Promise<CommunicationState> {
  const state = await loadDb();
  const messages = state.communications.messages.filter(
    (m) =>
      (entityType === 'lead' && m.leadId !== undefined && String(m.leadId) === String(entityId)) ||
      (entityType === 'customer' && m.customerId !== undefined && String(m.customerId) === String(entityId)),
  );
  const conversationIds = new Set(messages.map((m) => m.conversationId));
  const conversations = state.communications.conversations.filter((c) => conversationIds.has(c.id));
  return {
    providers: state.communications.providers,
    conversations,
    messages,
  };
}
