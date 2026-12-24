import React, { useState } from 'react';
import { CheckCheck, Cloud, Loader2, MessageCircle, RefreshCw, Send, Sparkles } from 'lucide-react';
import { AV_CONTACTS } from '../../data/avatars';
import type { CloudflareEcosystemData, EcosystemState } from '../../types';
import { MetaBusinessPanel } from '../MetaBusinessPanel';

interface WhatsAppHubViewProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  cfSyncing: boolean;
  onSyncCloudflare: () => void;
  onSelectChat: (chatId: number) => void;
  onSendMessage: (chatId: number, text: string) => Promise<void>;
  onDraftAiReply: (chatId: number) => Promise<string>;
  onNotify?: (kind: 'success' | 'error', text: string) => void;
  onRefreshState?: () => Promise<void>;
}

const QUICK_TEMPLATES = [
  'Proposal and commercial invoice ready — let us know your preferred walkthrough time.',
  'Please share the TRON TRC-20 transaction hash once settlement is submitted.',
  'Confirming your B2B onboarding schedule with PLAYBEAT DIGITAL (PRIVATE) LIMITED.',
];

export const WhatsAppHubView: React.FC<WhatsAppHubViewProps> = ({
  state,
  cfEcosystem,
  cfSyncing,
  onSyncCloudflare,
  onSelectChat,
  onSendMessage,
  onDraftAiReply,
  onNotify,
  onRefreshState,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [draftingAi, setDraftingAi] = useState(false);

  const activeChat = state.chats.find((c) => c.id === state.activeChat) || state.chats[0];
  const wa = cfEcosystem?.whatsapp;

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !draft.trim()) return;
    setSending(true);
    try {
      await onSendMessage(activeChat.id, draft.trim());
      setDraft('');
    } finally {
      setSending(false);
    }
  };

  const handleAiDraft = async () => {
    if (!activeChat) return;
    setDraftingAi(true);
    try {
      const reply = await onDraftAiReply(activeChat.id);
      if (reply) setDraft(reply);
    } finally {
      setDraftingAi(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">WhatsApp Communication Hub</h1>
          <p className="text-xs text-slate-400">
            Live Cloudflare D1 (playbeat-crm) &amp; KV (playbeat-digital-kv) WhatsApp Business &amp; Meta
            Gateway Status
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={onSyncCloudflare}
            disabled={cfSyncing}
            className="flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-1.5 font-bold text-cyan-200 hover:bg-cyan-500/25 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cfSyncing ? 'animate-spin' : ''}`} />
            <span>Sync Gateway</span>
          </button>
          <div className="pb-subtile rounded-xl px-3 py-1.5 font-mono-num">
            D1 Conversations: <span className="font-bold text-white">{wa?.d1ConversationsCount ?? 0}</span>
          </div>
          <div className="pb-subtile rounded-xl px-3 py-1.5 font-mono-num">
            D1 Messages: <span className="font-bold text-emerald-400">{wa?.d1MessagesCount ?? 0}</span>
          </div>
          <div className="pb-subtile rounded-xl px-3 py-1.5 font-mono-num">
            D1 Numbers: <span className="font-bold text-sky-300">{wa?.d1PhoneNumbersCount ?? 0}</span>
          </div>
        </div>
      </div>

      {/* Cloudflare WhatsApp Cloud API & Meta Channel Diagnostics */}
      <div className="pb-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Cloud className="h-4 w-4 text-sky-400" />
            <h2 className="font-heading text-sm font-bold text-white">
              Cloudflare WhatsApp &amp; Meta Business Configuration
            </h2>
          </div>
          <span
            className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
              wa?.configured ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-200'
            }`}
          >
            {wa?.configured ? 'Cloud API Configured' : 'WABA / Phone ID Not Configured in KV'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div className="pb-subtile rounded-xl p-3">
            <div className="text-slate-400">WhatsApp WABA ID (KV)</div>
            <div className="font-mono-num mt-1 font-bold text-white">
              {wa?.wabaId || 'Empty in pb:meta:config:v1'}
            </div>
          </div>
          <div className="pb-subtile rounded-xl p-3">
            <div className="text-slate-400">Phone Number ID (KV)</div>
            <div className="font-mono-num mt-1 font-bold text-white">
              {wa?.waPhoneNumberId || 'Empty in pb:meta:config:v1'}
            </div>
          </div>
          <div className="pb-subtile rounded-xl p-3">
            <div className="text-slate-400">Meta Business Channel</div>
            <div className="mt-1 font-bold text-emerald-300">
              {wa?.metaAppConnected ? `Connected (${wa.metaAppEmail || wa.metaDatasetId})` : 'Not Connected'}
            </div>
          </div>
          <div className="pb-subtile rounded-xl p-3">
            <div className="text-slate-400">D1 Integrations / Threads</div>
            <div className="font-mono-num mt-1 font-bold text-sky-300">
              {wa?.d1IntegrationsCount ?? 0} Integrations · {wa?.d1ConversationsCount ?? 0} Threads
            </div>
          </div>
        </div>

        {wa && wa.recentMetaLogs.length > 0 && (
          <div className="mt-3 border-t border-sky-400/10 pt-3">
            <div className="text-[11px] font-semibold text-slate-300 mb-2">
              Recent Cloudflare KV Channel Events (pb:admin:meta-logs:v1)
            </div>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 text-[11px]">
              {wa.recentMetaLogs.slice(0, 6).map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-sky-400/10 bg-[#08132c] px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">
                      {log.channel} · {log.eventName}
                    </div>
                    <div className="truncate text-slate-400">{log.detail}</div>
                  </div>
                  <span className="shrink-0 font-mono-num text-emerald-300">{log.status}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Meta Business Portfolio, Conversions API & WhatsApp Cloud API */}
      <MetaBusinessPanel onNotify={onNotify} onRefreshState={onRefreshState} />

      {/* Live Inbox */}
      <div className="pb-card grid grid-cols-1 overflow-hidden rounded-2xl lg:grid-cols-12 min-h-[420px]">
        {/* Contact List */}
        <div className="border-b border-sky-400/15 lg:col-span-4 lg:border-b-0 lg:border-r bg-[#071024]/70">
          <div className="border-b border-sky-400/10 px-4 py-3 flex items-center justify-between">
            <span className="font-heading text-xs font-bold uppercase tracking-wider text-slate-300">
              D1 Conversations ({state.chats.length})
            </span>
            <span className="rounded-md bg-sky-500/15 px-2 py-0.5 text-[10.5px] font-semibold text-sky-300">
              playbeat-crm
            </span>
          </div>
          {state.chats.length === 0 ? (
            <div className="p-6 text-center text-xs text-slate-400">
              <MessageCircle className="mx-auto mb-2 h-7 w-7 text-slate-500" />
              <p className="font-semibold text-slate-200">0 WhatsApp Conversations in Cloudflare D1</p>
              <p className="mt-1 text-[11px] text-slate-400">
                The Conversation, Message, and PhoneNumber tables in playbeat-crm currently contain 0 records.
                Configure WABA ID &amp; Phone Number ID in Cloudflare KV to ingest live chats.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-sky-400/10">
              {state.chats.map((chat) => {
                const selected = activeChat?.id === chat.id;
                const lastMsg = chat.msgs[chat.msgs.length - 1];
                return (
                  <button
                    key={chat.id}
                    type="button"
                    onClick={() => onSelectChat(chat.id)}
                    className={`flex w-full items-center gap-3 px-4 py-3 text-left transition cursor-pointer ${
                      selected ? 'bg-sky-500/15 border-l-2 border-l-sky-400' : 'hover:bg-white/5'
                    }`}
                  >
                    <img
                      src={AV_CONTACTS[chat.avatarIndex % AV_CONTACTS.length]}
                      alt={chat.from}
                      referrerPolicy="no-referrer"
                      className="h-10 w-10 shrink-0 rounded-full object-cover ring-1 ring-sky-400/30"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-bold text-white">{chat.from}</span>
                        <span className="text-[10px] text-slate-400">{lastMsg?.time}</span>
                      </div>
                      <div className="text-[10.5px] text-sky-300 truncate">{chat.company}</div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <span className="truncate text-[11px] text-slate-400">{lastMsg?.text}</span>
                        {chat.unread > 0 && (
                          <span className="font-mono-num shrink-0 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[10px] font-bold text-[#031a0d]">
                            {chat.unread}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Thread */}
        {activeChat ? (
          <div className="flex flex-col lg:col-span-8 bg-[#060d1f]/60">
            <div className="flex items-center justify-between border-b border-sky-400/15 px-5 py-3">
              <div className="flex items-center gap-3">
                <img
                  src={AV_CONTACTS[activeChat.avatarIndex % AV_CONTACTS.length]}
                  alt={activeChat.from}
                  referrerPolicy="no-referrer"
                  className="h-9 w-9 rounded-full object-cover"
                />
                <div>
                  <div className="text-sm font-bold text-white">{activeChat.from}</div>
                  <div className="font-mono-num text-[11px] text-slate-400">
                    {activeChat.company} · {activeChat.phone} · {activeChat.country}
                  </div>
                </div>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300">
                <MessageCircle className="h-3.5 w-3.5" />
                Verified Business Line
              </span>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto p-5 max-h-[340px]">
              {activeChat.msgs.map((msg) => {
                const isOut = msg.direction === 'out';
                return (
                  <div key={msg.id} className={`flex ${isOut ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[78%] rounded-2xl px-4 py-2.5 text-xs leading-relaxed ${
                        isOut
                          ? 'bg-gradient-to-br from-emerald-600/80 to-teal-700/85 text-white rounded-br-sm'
                          : 'border border-sky-400/20 bg-[#0d1b3b] text-slate-100 rounded-bl-sm'
                      }`}
                    >
                      <p>{msg.text}</p>
                      <div className="mt-1 flex items-center justify-end gap-1 text-[10px] opacity-75">
                        <span className="font-mono-num">{msg.time}</span>
                        {isOut && <CheckCheck className="h-3 w-3 text-sky-200" />}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="border-t border-sky-400/15 p-4 space-y-2.5 bg-[#071127]/90">
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_TEMPLATES.map((tpl, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => setDraft(tpl)}
                    className="rounded-lg border border-sky-400/20 bg-[#0c1a3a] px-2.5 py-1 text-[10.5px] text-slate-300 hover:border-sky-400/45 hover:text-white transition cursor-pointer truncate max-w-[230px]"
                  >
                    {tpl}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleAiDraft}
                  disabled={draftingAi}
                  className="ml-auto flex items-center gap-1.5 rounded-lg border border-violet-400/40 bg-violet-500/20 px-2.5 py-1 text-[11px] font-bold text-violet-200 hover:bg-violet-500/30 transition cursor-pointer whitespace-nowrap"
                >
                  {draftingAi ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>Draft AI Reply</span>
                </button>
              </div>

              <form onSubmit={handleSend} className="flex items-center gap-2">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={`Message ${activeChat.from} via WhatsApp Business...`}
                  className="flex-1 rounded-xl border border-sky-400/25 bg-[#0b1736] px-4 py-2.5 text-xs text-white placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={sending || !draft.trim()}
                  className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-green-500 px-4 py-2.5 text-xs font-bold text-[#031a0d] hover:brightness-110 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{sending ? 'Sending...' : 'Send'}</span>
                </button>
              </form>
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center p-8 text-center lg:col-span-8 bg-[#060d1f]/60">
            <MessageCircle className="h-10 w-10 text-emerald-400/70 mb-3" />
            <div className="text-sm font-bold text-white">No Dummy Threads Loaded</div>
            <p className="mt-1 max-w-md text-xs text-slate-400">
              All fabricated chat histories have been removed. Once WhatsApp Business Cloud API credentials
              (WABA ID &amp; Phone Number ID) are saved in Cloudflare KV, inbound customer threads will appear
              here.
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
