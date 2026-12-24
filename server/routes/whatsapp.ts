import type { Express } from 'express';
import { loadDb, mutateWhatsAppMessage, saveDb } from '../db.ts';
import { parseWhatsAppMessage } from '../requestValidation.ts';
import type { RouteContext } from './context.ts';

/**
 * WhatsApp Hub routes. Handlers extracted verbatim from the former
 * createApp() in server.ts.
 */
export function registerWhatsAppRoutes(app: Express, _ctx: RouteContext): void {
  app.post('/api/whatsapp/send', async (req, res) => {
    const parsed = parseWhatsAppMessage(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const result = await mutateWhatsAppMessage(parsed.value.chatId, parsed.value.text);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    return res.json(result.state);
  });

  app.patch('/api/whatsapp/active', async (req, res) => {
    const chatId = req.body?.chatId;
    if (!Number.isSafeInteger(chatId) || Number(chatId) <= 0) {
      return res.status(400).json({ error: 'chatId must be a positive integer.' });
    }
    const state = await loadDb();
    const target = state.chats.find((c) => c.id === Number(chatId));
    if (!target) {
      return res.status(404).json({ error: 'Chat not found.' });
    }
    target.unread = 0;
    state.activeChat = Number(chatId);
    return res.json(await saveDb(state));
  });
}
