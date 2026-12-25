import type { Express } from 'express';
import {
  getCommunicationHistory,
  getConversation,
  getConversations,
  processInboundWebhook,
  resolveProviders,
  sendConversationMessage,
  sendMessage,
} from '../communications.ts';
import {
  COMMUNICATION_CHANNELS,
  parseSendConversationMessageInput,
  parseSendMessageInput,
} from '../requestValidation';
import type { RouteContext } from './context.ts';
import { composeApprovedEmail } from '../communications/compose.ts';

/**
 * Unified Communications — providers and inbox routes.
 * Handlers extracted verbatim from the former createApp() in server.ts.
 */
export function registerCommunicationsRoutes(app: Express, _ctx: RouteContext): void {
  app.get('/api/communications/providers', async (_req, res) => {
    try {
      const providers = await resolveProviders(process.env as Record<string, string | undefined>);
      return res.json({ providers });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to resolve communication providers.' });
    }
  });

  app.post('/api/communications/providers/:id/test', async (req, res) => {
    try {
      const { id } = req.params;
      const providers = await resolveProviders(process.env as Record<string, string | undefined>);
      const provider = providers.find((p) => p.id === id);
      if (!provider) {
        return res.status(404).json({ error: 'Communication provider not found.' });
      }
      return res.json({ provider });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Provider test failed.' });
    }
  });

  app.get('/api/communications/conversations', async (_req, res) => {
    try {
      const communications = await getConversations();
      return res.json({ conversations: communications.conversations });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load conversations.' });
    }
  });

  app.get('/api/communications/conversations/:id', async (req, res) => {
    try {
      const result = await getConversation(req.params.id);
      if (result.error) {
        return res.status(404).json({ error: result.error });
      }
      return res.json({ conversation: result.conversation, messages: result.messages });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load conversation.' });
    }
  });

  app.post('/api/communications/conversations/:id/messages', async (req, res) => {
    try {
      const parsed = parseSendConversationMessageInput(req.body);
      if (!parsed.ok) {
        return res.status(400).json({ error: parsed.error });
      }
      const { conversationId: _bodyConversationId, ...messageInput } = parsed.value;
      const result = await sendConversationMessage(
        { conversationId: req.params.id, ...messageInput },
        process.env as Record<string, string | undefined>,
      );
      if (result.error) {
        return res.status(400).json({ error: result.error });
      }
      return res.json({ conversation: result.conversation, message: result.message });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send conversation message.' });
    }
  });

  app.get('/api/communications/messages', async (_req, res) => {
    try {
      const communications = await getConversations();
      const channel = typeof _req.query.channel === 'string' ? _req.query.channel : undefined;
      const direction = typeof _req.query.direction === 'string' ? _req.query.direction : undefined;
      let messages = [...communications.messages];
      if (channel && COMMUNICATION_CHANNELS.includes(channel as any)) {
        messages = messages.filter((m) => m.channel === channel);
      }
      if (direction && (direction === 'in' || direction === 'out')) {
        messages = messages.filter((m) => m.direction === direction);
      }
      return res.json({ messages });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load messages.' });
    }
  });

  app.post('/api/communications/compose-email', async (req, res) => {
    try {
      const result = await composeApprovedEmail(req.body, process.env as Record<string, string | undefined>);
      if ('error' in result) return res.status(400).json({ error: result.error });
      return res.json(result);
    } catch {
      return res
        .status(500)
        .json({ error: 'Email outcome could not be verified. Check provider emails before retrying.' });
    }
  });

  app.post('/api/communications/send', async (req, res) => {
    try {
      const parsed = parseSendMessageInput(req.body);
      if (!parsed.ok) {
        return res.status(400).json({ error: parsed.error });
      }
      const result = await sendMessage(parsed.value, process.env as Record<string, string | undefined>);
      if (result.error) {
        return res.status(400).json({ error: result.error });
      }
      return res.json({ message: result.message, state: result.state });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to send message.' });
    }
  });

  app.post('/api/communications/webhooks/:provider', async (req, res) => {
    try {
      const providerId = req.params.provider;
      const signature = req.headers['x-hub-signature-256'] as string | undefined;
      const rawBody = (req as { rawBody?: string }).rawBody;
      const result = await processInboundWebhook(
        { providerId, body: req.body, signature, rawBody },
        process.env as Record<string, string | undefined>,
      );
      if (result.error) {
        return res.status(400).json({ error: result.error });
      }
      return res.json({ received: true, message: result.message, conversation: result.conversation });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Inbound webhook processing failed.' });
    }
  });

  app.get('/api/communications/history/:entityType/:entityId', async (req, res) => {
    try {
      const entityType = req.params.entityType;
      if (entityType !== 'lead' && entityType !== 'customer') {
        return res.status(400).json({ error: 'entityType must be lead or customer.' });
      }
      const entityId = req.params.entityId;
      const communications = await getCommunicationHistory(entityType as 'lead' | 'customer', entityId);
      return res.json(communications);
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Failed to load communication history.' });
    }
  });
}
