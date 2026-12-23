import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Inbox,
  Loader2,
  Mail,
  MessageCircle,
  Phone,
  RefreshCw,
  Send,
  ShieldAlert,
  Trash2,
  User,
  Video,
  X,
} from 'lucide-react';
import type {
  CommunicationChannel,
  CommunicationConversation,
  CommunicationMessage,
  CommunicationProvider,
  CommunicationProviderStatus,
} from '../../types';
import { api } from '../../lib/api';

const CHANNEL_LABELS: Record<CommunicationChannel, string> = {
  email: 'Email',
  whatsapp: 'WhatsApp',
  sms: 'SMS',
  voice: 'Voice',
};

const CHANNEL_ICONS: Record<CommunicationChannel, React.FC<{ className?: string }>> = {
  email: Mail,
  whatsapp: MessageCircle,
  sms: Phone,
  voice: Video,
};

const STATUS_LABELS: Record<CommunicationProviderStatus, string> = {
  connected: 'Connected',
  authenticated: 'Authenticated',
  approved: 'Approved',
  operational: 'Operational',
  failed: 'Failed',
  awaiting_configuration: 'Awaiting configuration',
};

interface UnifiedInboxViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

const CHANNEL_FILTERS: Array<{ id: CommunicationChannel | 'all'; label: string }> = [
  { id: 'all', label: 'All channels' },
  { id: 'email', label: 'Email' },
  { id: 'whatsapp', label: 'WhatsApp' },
  { id: 'sms', label: 'SMS' },
  { id: 'voice', label: 'Voice' },
];

const STATUS_FILTERS: Array<{ id: 'all' | 'unread' | 'open'; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'open', label: 'Open' },
];

export const UnifiedInboxView: React.FC<UnifiedInboxViewProps> = ({
  onNotify,
}) => {
  const [providers, setProviders] = useState<CommunicationProvider[]>([]);
  const [conversations, setConversations] = useState<CommunicationConversation[]>([]);
  const [messages, setMessages] = useState<CommunicationMessage[]>([]);
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<CommunicationChannel | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'unread' | 'open'>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState<{ [conversationId: string]: boolean }>({});
  const [draft, setDraft] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  const loadInbox = useCallback(async () => {
    try {
      setLoading(true);
      const [providersRes, conversationsRes] = await Promise.all([
        api.getCommunicationProviders(),
        api.getCommunicationConversations(),
      ]);
      setProviders(providersRes.providers);
      setConversations(conversationsRes.conversations);

      if (conversationsRes.conversations.length > 0 && !selectedConversationId) {
        setSelectedConversationId(conversationsRes.conversations[0].id);
      }
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load unified inbox.');
    } finally {
      setLoading(false);
    }
  }, [onNotify, selectedConversationId]);

  useEffect(() => {
    loadInbox();
    const timer = setInterval(loadInbox, 30_000);
    return () => clearInterval(timer);
  }, [loadInbox]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, selectedConversationId]);

  const selectedConversation = useMemo(() => {
    return conversations.find((c) => c.id === selectedConversationId) ?? null;
  }, [conversations, selectedConversationId]);

  const DetailChannelIcon: React.FC<{ className?: string }> | undefined =
    selectedConversation ? CHANNEL_ICONS[selectedConversation.channel] : undefined;

  const conversationMessages = useMemo(() => {
    if (!selectedConversation) return [];
    return messages
      .filter((m) => m.conversationId === selectedConversation.id)
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [messages, selectedConversation]);

  const filteredConversations = useMemo(() => {
    const searchLower = search.toLowerCase();
    return conversations.filter((c) => {
      const matchesSearch =
        c.participantName.toLowerCase().includes(searchLower) ||
        (c.participantEmail && c.participantEmail.toLowerCase().includes(searchLower)) ||
        (c.subject && c.subject.toLowerCase().includes(searchLower));
      const matchesChannel =
        channelFilter === 'all' || c.channel === channelFilter;
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'unread' && c.unreadCount > 0) ||
        (statusFilter === 'open' && c.status === 'open');
      return matchesSearch && matchesChannel && matchesStatus;
    });
  }, [conversations, channelFilter, statusFilter, search]);

  const providerById = useMemo(() => {
    const map = new Map<string, CommunicationProvider>();
    providers.forEach((p) => map.set(p.id, p));
    return map;
  }, [providers]);

  const handleSelectConversation = (conversation: CommunicationConversation) => {
    setSelectedConversationId(conversation.id);
    setDraft('');
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedConversation) return;
    const body = draft.trim();
    if (!body) return;

    const provider = providerById.get(
      selectedConversation.channel === 'whatsapp' ? 'whatsapp-meta' : 'email-resend'
    );
    if (!provider) {
      onNotify('error', 'No provider configured for this channel.');
      return;
    }
    if (provider.status !== 'operational' && provider.status !== 'authenticated') {
      onNotify(
        'error',
        `Cannot send: ${provider.name} is ${STATUS_LABELS[provider.status]}. Configure ${provider.requires.join(', ')}.`
      );
      return;
    }

    setSending((prev) => ({ ...prev, [selectedConversation.id]: true }));
    try {
      const result = (await api.sendConversationMessage({
        conversationId: selectedConversation.id,
        channel: selectedConversation.channel,
        providerId: provider.id,
        to: selectedConversation.participantPhone || selectedConversation.participantEmail || '',
        from: provider.senderIdentity,
        body,
      })) as {
        conversation?: CommunicationConversation;
        message?: CommunicationMessage;
        error?: string;
      };
      if (result.error || !result.message) {
        onNotify('error', result.error || 'Failed to send message.');
        return;
      }
      const message = result.message;
      setDraft('');
      setMessages((prev) => [message, ...prev]);
      setConversations((prev) =>
        prev.map((c) =>
          c.id === selectedConversation!.id
            ? { ...c, unreadCount: 0, status: 'open' as const, lastMessageAt: message.timestamp }
            : c
        )
      );
      onNotify('success', 'Message sent.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to send message.');
    } finally {
      setSending((prev) => ({ ...prev, [selectedConversation.id]: false }));
    }
  };

  const handleTestProvider = async (provider: CommunicationProvider) => {
    try {
      const result = await api.testCommunicationProvider(provider.id);
      setProviders((prev) =>
        prev.map((p) => (p.id === provider.id ? result.provider : p))
      );
      onNotify(
        'success',
        `${provider.name} status: ${STATUS_LABELS[result.provider.status]}.`
      );
    } catch (err: any) {
      onNotify('error', err?.message || `Unable to test ${provider.name}.`);
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <div className="flex items-center gap-2">
          <Loader2 className="h-5 w-5 animate-spin" />
          <span>Loading unified inbox</span>
        </div>
      </div>
    );
  }

  const operationalProviders = providers.filter((p) => p.status === 'operational' || p.status === 'authenticated');
  const totalUnread = conversations.reduce((sum, c) => sum + c.unreadCount, 0);

  return (
    <div className="flex h-full flex-col bg-[#030912] text-slate-100">
      {/* Toolbar */}
      <div className="border-b border-white/10 bg-[#071322]/80 backdrop-blur p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-center gap-3">
          <Inbox className="h-5 w-5 text-sky-400" />
          <div>
            <h2 className="text-sm font-bold tracking-tight text-white">Unified Communications Inbox</h2>
            <p className="text-xs text-slate-400">
              All email, WhatsApp, SMS, and voice conversations in one workspace.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2 py-1 rounded text-[10px] font-bold ${
            operationalProviders.length > 0 ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' : 'text-rose-300 border-rose-500/30 bg-rose-500/10'
          } border`}>
            {operationalProviders.length} channel(s) operational
          </span>
          {totalUnread > 0 && (
            <span className="px-2 py-1 rounded text-[10px] font-bold text-emerald-300 border-emerald-500/30 bg-emerald-500/10 border">
              {totalUnread} unread
            </span>
          )}
          <button
            type="button"
            onClick={loadInbox}
            className="flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300"
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </button>
        </div>
      </div>

      <div className="flex-1 flex overflow-hidden">
        {/* Conversations list */}
        <div className="flex-1 min-w-0 border-r border-white/10 flex flex-col">
          <div className="p-3 border-b border-white/10 bg-[#071322]/50">
            <div className="flex gap-2">
              <select
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value as CommunicationChannel | 'all')}
                className="bg-[#030912] border border-white/10 rounded px-2 py-1.5 text-xs text-slate-300 focus:border-sky-400 outline-none"
              >
                {CHANNEL_FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as 'all' | 'unread' | 'open')}
                className="bg-[#030912] border border-white/10 rounded px-2 py-1.5 text-xs text-slate-300 focus:border-sky-400 outline-none"
              >
                {STATUS_FILTERS.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <input
                type="text"
                placeholder="Search conversations..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="flex-1 bg-[#030912] border border-white/10 rounded px-3 py-1.5 text-xs text-slate-300 focus:border-sky-400 outline-none placeholder-slate-500"
              />
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {filteredConversations.length === 0 ? (
              <div className="flex h-full items-center justify-center p-8 text-slate-500 text-xs">
                No conversations match your filters.
              </div>
            ) : (
              <div className="divide-y divide-white/10">
                {filteredConversations.map((conversation) => {
                  const ChannelIcon = CHANNEL_ICONS[conversation.channel];
                  const provider = providerById.get(
                    conversation.channel === 'whatsapp' ? 'whatsapp-meta' : 'email-resend'
                  );
                  const isActive = conversation.id === selectedConversationId;
                  return (
                    <button
                      key={conversation.id}
                      type="button"
                      onClick={() => handleSelectConversation(conversation)}
                      className={`flex w-full items-center gap-3 px-4 py-3 transition-colors ${
                        isActive
                          ? 'bg-sky-500/10 text-white border-l-2 border-sky-500'
                          : 'text-slate-300 hover:bg-white/5 hover:text-white'
                      }`}
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/5 text-slate-400">
                        <ChannelIcon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium truncate">
                            {conversation.participantName}
                          </span>
                          {conversation.unreadCount > 0 && (
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 px-1.5 text-[10px] font-bold text-white">
                              {conversation.unreadCount}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-slate-500">
                          <span className="truncate">
                            {CHANNEL_LABELS[conversation.channel]} ·
                            {provider ? provider.provider : '—'}
                          </span>
                          <span className="hidden sm:block">{conversation.status}</span>
                        </div>
                      </div>
                      <div className="text-xs text-slate-500 truncate max-w-[200px]">
                        {conversation.subject || 'No subject'}
                      </div>
                      <ArrowRight className="h-3.5 w-3.5 text-slate-600" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Conversation detail */}
        <div className="flex-1 min-w-0 flex flex-col border-l border-white/10 bg-[#030912]">
          {selectedConversation ? (
            <>
              <div className="border-b border-white/10 px-5 py-3 flex items-center justify-between">
                <div>
                  <div className="flex items-center gap-2 text-sm font-semibold text-white">
                    {DetailChannelIcon ? (
                      <span className="flex items-center gap-1.5 text-sky-400">
                        <DetailChannelIcon className="h-4 w-4" />
                        {CHANNEL_LABELS[selectedConversation.channel]}
                      </span>
                    ) : (
                      <span>{CHANNEL_LABELS[selectedConversation.channel]}</span>
                    )}
                    {selectedConversation.status === 'open' && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold text-emerald-300 border-emerald-500/30 bg-emerald-500/10 border">
                        Open
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400">
                    {selectedConversation.participantName}
                    {selectedConversation.participantPhone ? ` · ${selectedConversation.participantPhone}` : ''}
                    {selectedConversation.participantEmail ? ` · ${selectedConversation.participantEmail}` : ''}
                  </div>
                </div>
                <div className="text-right text-xs text-slate-500">
                  {selectedConversation.lastMessageAt ? (
                    <span>Last activity: {selectedConversation.lastMessageAt}</span>
                  ) : null}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto p-4 space-y-3" ref={scrollRef}>
                {conversationMessages.length === 0 ? (
                  <div className="flex h-full items-center justify-center text-slate-500 text-xs">
                    No messages yet. Send the first message below.
                  </div>
                ) : (
                  <>
                    {conversationMessages.map((message) => {
                      const isOutbound = message.direction === 'out';
                      return (
                        <div
                          key={message.id}
                          className={`flex ${
                            isOutbound ? 'justify-end' : 'justify-start'
                          }`}
                        >
                          <div
                            className={`max-w-[80%] rounded-xl px-3.5 py-2 text-sm leading-relaxed ${
                              isOutbound
                                ? 'bg-sky-600/60 text-white'
                                : 'bg-[#0d1722] border border-white/10 text-slate-200'
                            }`}
                          >
                            <div className="flex items-baseline gap-1.5 mb-1">
                              {!isOutbound && (
                                <span className="text-[10px] font-bold text-sky-400">
                                  {message.from}
                                </span>
                              )}
                              <span className="text-[10px] text-slate-500">{message.timestamp}</span>
                              {message.status === 'failed' && (
                                <ShieldAlert className="h-3 w-3 text-rose-400 ml-auto" />
                              )}
                            </div>
                            <p>{message.body}</p>
                            {message.subject && !isOutbound && (
                              <p className="mt-1 text-xs italic text-slate-500">{message.subject}</p>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>

              <div className="border-t border-white/10 p-4 bg-[#071322]/50">
                <form onSubmit={handleSendMessage} className="flex gap-2">
                  <input
                    type="text"
                    placeholder="Type a message..."
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    disabled={!selectedConversation || sending[selectedConversation.id]}
                    className="flex-1 bg-[#030912] border border-white/10 rounded-lg px-4 py-2.5 text-sm text-slate-300 focus:border-sky-400 outline-none placeholder-slate-500 disabled:bg-[#030912]/50 disabled:text-slate-500"
                  />
                  <button
                    type="submit"
                    disabled={!draft.trim() || !selectedConversation || sending[selectedConversation.id]}
                    className="flex items-center justify-center rounded-lg bg-sky-500 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed hover:bg-sky-400 transition-colors"
                  >
                    <Send className="h-4 w-4 mr-1.5" />
                    Send
                  </button>
                  {sending[selectedConversation.id] && (
                    <div className="flex items-center text-xs text-sky-400">
                      <Clock className="h-3 w-3 animate-spin mr-1" /> Sending…
                    </div>
                  )}
                </form>
                <p className="mt-2 text-xs text-slate-500">
                  Sending requires an operational channel provider. Configure providers in Settings.
                </p>
              </div>
            </>
          ) : (
            <div className="flex h-full items-center justify-center p-8 text-slate-500 text-xs">
              Select a conversation to read and reply.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

interface CommunicationSettingsViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export const CommunicationSettingsView: React.FC<CommunicationSettingsViewProps> = ({
  onNotify,
}) => {
  const [providers, setProviders] = useState<CommunicationProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState<Set<string>>(new Set());

  const loadProviders = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getCommunicationProviders();
      setProviders(res.providers);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load provider settings.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  const handleTest = async (provider: CommunicationProvider) => {
    setTesting((prev) => new Set([...prev, provider.id]));
    try {
      const res = await api.testCommunicationProvider(provider.id);
      setProviders((current) =>
        current.map((p) => (p.id === provider.id ? res.provider : p))
      );
      onNotify(
        'success',
        `${provider.name} is now ${STATUS_LABELS[res.provider.status]}.`
      );
    } catch (err: any) {
      onNotify('error', err?.message || `Unable to test ${provider.name}.`);
    } finally {
      setTesting((prev) => {
        const next = new Set(prev);
        next.delete(provider.id);
        return next;
      });
    }
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center text-slate-400">
        <span>Loading provider settings</span>
      </div>
    );
  }

  const operationalCount = providers.filter(
    (p) => p.status === 'operational' || p.status === 'authenticated'
  ).length;

  return (
    <div className="flex h-full flex-col bg-[#030912] text-slate-100">
      <div className="border-b border-white/10 p-6">
        <h1 className="text-sm font-bold tracking-tight text-white">Communication Providers</h1>
        <p className="text-xs text-slate-400 mt-1">
          Configure and verify email, WhatsApp, SMS, and voice channel providers. Operational
          channels can send and receive messages through the unified inbox.
        </p>
      </div>

      <div className="p-6">
        <div className="flex items-center gap-3 mb-6">
          <span className={`px-2.5 py-1 rounded text-[10px] font-bold ${
            operationalCount > 0
              ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
              : 'text-rose-300 border-rose-500/30 bg-rose-500/10'
          } border`}>
            {operationalCount}/{providers.length} operational
          </span>
        </div>

        <div className="space-y-3">
          {providers.map((provider) => {
            const ChannelIcon = CHANNEL_ICONS[provider.channel];
            const isTesting = testing.has(provider.id);
            return (
              <div
                key={provider.id}
                className="border border-white/10 rounded-xl p-4 bg-[#071322]/50 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-white/5 text-slate-400">
                    <ChannelIcon className="h-4 w-4" />
                  </div>
                  <div>
                    <div className="font-medium text-sm text-white">
                      {provider.name}
                    </div>
                    <div className="text-xs text-slate-500">{provider.provider}</div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span
                    className={`px-2 py-1 rounded text-[10px] font-bold ${
                      provider.status === 'operational' || provider.status === 'authenticated'
                        ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
                        : provider.status === 'failed'
                          ? 'text-rose-300 border-rose-500/30 bg-rose-500/10'
                          : 'text-slate-300 border-slate-500/30 bg-slate-500/10'
                    } border`}
                  >
                    {STATUS_LABELS[provider.status]}
                  </span>
                  {provider.senderIdentity && (
                    <span className="text-xs text-slate-500">from {provider.senderIdentity}</span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {provider.requires.length > 0 && (
                    <div className="flex items-center gap-1 text-[10px] text-slate-500">
                      Requires:{' '}
                      {provider.requires.map((req, i) => (
                        <span key={i} className="font-mono text-slate-300">
                          {req}
                        </span>
                      ))}
                    </div>
                  )}
                  <button
                    type="button"
                    disabled={isTesting}
                    onClick={() => handleTest(provider)}
                    className="flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-sky-400 border border-sky-400/20 hover:bg-sky-500/10 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                  >
                    {isTesting ? (
                      <div className="flex h-3 w-3 items-center">
                        <RefreshCw className="h-2.5 w-2.5 animate-spin" />
                      </div>
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Test connection
                  </button>
                </div>

                {provider.lastError && (
                  <div className="mt-3 flex items-start gap-2 text-xs text-rose-400">
                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                    <span>{provider.lastError}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div className="mt-8 border border-white/10 rounded-xl p-4 bg-[#071322]/30">
          <h3 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-3">
            Channel status guide
          </h3>
          <div className="space-y-2 text-xs text-slate-400">
            <div className="flex gap-2">
              <span className="text-emerald-300">●</span>
              <span>Operational / Authenticated — channel can send and receive messages.</span>
            </div>
            <div className="flex gap-2">
              <span className="text-slate-400">●</span>
              <span>
                Awaiting configuration — provider credentials are missing or not yet verified. Add
                the required secrets in Settings &gt; Secrets.
              </span>
            </div>
            <div className="flex gap-2">
              <span className="text-rose-400">●</span>
              <span>Failed — credentials were rejected by the provider. Verify and retry.</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
