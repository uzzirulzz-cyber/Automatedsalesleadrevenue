// server/db/messaging.ts — WhatsApp message mutations
// Extracted from server/db.ts (Phase 1: module separation)

import type { EcosystemState } from '../../src/types.ts';
import { loadDb, saveDb } from './connection.ts';

export async function mutateWhatsAppMessage(
  chatId: number,
  text: string,
): Promise<{ state: EcosystemState; error?: string }> {
  const state = await loadDb();
  const chat = state.chats.find((c: { id: number }) => c.id === chatId);
  if (!chat) return { state, error: 'No verified WhatsApp conversation selected.' };

  const clean = text.trim();
  if (!clean) return { state, error: 'Message cannot be empty.' };

  const time = new Date().toTimeString().slice(0, 5);
  chat.msgs.push({
    id: `m-${Date.now()}`,
    direction: 'out',
    text: clean,
    time,
    status: 'delivered',
  });
  chat.unread = 0;
  state.activeChat = chatId;
  state.waCounters.sent += 1;
  state.waCounters.delivered += 1;

  return { state: await saveDb(state) };
}
