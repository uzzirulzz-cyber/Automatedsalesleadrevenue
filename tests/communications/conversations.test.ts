import { beforeEach, describe, expect, it } from 'vitest';
import { loadDb } from '../../server/db.ts';
import { getCommunicationHistory, getConversation, getConversations } from '../../server/communications.ts';
import { makeConversation, makeMessage, registerTestLifecycle, seedCommunications } from './helpers.ts';

registerTestLifecycle();

/* ------------------------------------------------------------------ */
/* getConversations / getConversation                                  */
/* ------------------------------------------------------------------ */

describe('getConversations', () => {
  it('returns the persisted communications state', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation());
      c.messages.push(makeMessage());
    });
    const communications = await getConversations();
    expect(communications.conversations).toHaveLength(1);
    expect(communications.messages).toHaveLength(1);
    expect(communications.providers.map((p) => p.id)).toContain('email-resend');
  });
});

describe('getConversation', () => {
  it('returns an error for an unknown conversation', async () => {
    const result = await getConversation('CONV-MISSING');
    expect(result.error).toBe('Conversation not found.');
    expect(result.conversation).toBeUndefined();
    expect(result.messages).toEqual([]);
  });

  it('resets unread state and returns messages sorted by timestamp', async () => {
    await seedCommunications((c) => {
      c.conversations.push(makeConversation({ unreadCount: 4 }));
      c.messages.push(
        makeMessage({ id: 'MSG-B', timestamp: '2025-01-03 10:00', body: 'later' }),
        makeMessage({ id: 'MSG-A', timestamp: '2025-01-01 08:00', body: 'earlier' }),
      );
    });

    const result = await getConversation('CONV-1');
    expect(result.error).toBeUndefined();
    expect(result.conversation!.unreadCount).toBe(0);
    expect(result.messages.map((m) => m.id)).toEqual(['MSG-A', 'MSG-B']);

    // Unread reset persisted.
    const saved = await loadDb();
    expect(saved.communications.conversations[0].unreadCount).toBe(0);
  });
});

/* ------------------------------------------------------------------ */
/* getCommunicationHistory                                             */
/* ------------------------------------------------------------------ */

describe('getCommunicationHistory', () => {
  beforeEach(async () => {
    await seedCommunications((c) => {
      c.conversations.push(
        makeConversation({ id: 'CONV-LEAD', channel: 'email' }),
        makeConversation({ id: 'CONV-CUST', channel: 'whatsapp', participantPhone: '+15550001111' }),
        makeConversation({ id: 'CONV-1', channel: 'email' }),
      );
      c.messages.push(
        makeMessage({ id: 'MSG-LEAD', conversationId: 'CONV-LEAD', leadId: 7 }),
        makeMessage({ id: 'MSG-CUST', conversationId: 'CONV-CUST', customerId: '42', leadId: undefined }),
        makeMessage({ id: 'MSG-OTHER', conversationId: 'CONV-1', leadId: 99, customerId: '42' }),
      );
    });
  });

  it('filters lead history by leadId and only keeps referenced conversations', async () => {
    const history = await getCommunicationHistory('lead', 7);
    expect(history.messages.map((m) => m.id)).toEqual(['MSG-LEAD']);
    expect(history.conversations.map((c) => c.id)).toEqual(['CONV-LEAD']);
    expect(history.providers).toHaveLength(4);
  });

  it('filters customer history by customerId with string coercion of the entity id', async () => {
    const byString = await getCommunicationHistory('customer', '42');
    expect(byString.messages.map((m) => m.id)).toEqual(['MSG-CUST', 'MSG-OTHER']);
    expect(byString.conversations.map((c) => c.id)).toEqual(['CONV-CUST', 'CONV-1']);

    // A numeric entity id matches a string customerId ('42').
    const byNumber = await getCommunicationHistory('customer', 42);
    expect(byNumber.messages).toHaveLength(2);
  });

  it('ignores lead-scoped messages when querying customer history and vice versa', async () => {
    const leadHistory = await getCommunicationHistory('lead', 7);
    expect(leadHistory.messages.some((m) => m.customerId === '42' && m.leadId === undefined)).toBe(false);

    const customerHistory = await getCommunicationHistory('customer', '7');
    expect(customerHistory.messages).toEqual([]);
    expect(customerHistory.conversations).toEqual([]);
  });

  it('returns empty history for an entity with no messages', async () => {
    const history = await getCommunicationHistory('lead', 12345);
    expect(history.messages).toEqual([]);
    expect(history.conversations).toEqual([]);
  });
});
