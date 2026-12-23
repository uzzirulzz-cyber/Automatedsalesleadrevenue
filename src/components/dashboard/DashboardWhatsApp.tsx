import React from 'react';
import { MessageCircle } from 'lucide-react';
import type { EcosystemState, CloudflareEcosystemData, NavPage } from '../../types';
import { AV_CONTACTS } from '../../data/avatars';

interface DashboardWhatsAppProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  onNavigate: (page: NavPage) => void;
  onSelectChat: (chatId: number) => void;
}

export const DashboardWhatsApp: React.FC<DashboardWhatsAppProps> = ({
  state,
  cfEcosystem,
  onNavigate,
  onSelectChat,
}) => {
  const whatsappConfigured = cfEcosystem?.whatsapp.configured;
  const metaAppConnected = cfEcosystem?.whatsapp.metaAppConnected;

  return (
    <section className="pb-card card rounded-2xl p-4 xl:col-span-4 flex flex-col justify-between">
      <div>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-emerald-500/20 text-emerald-400">
              <MessageCircle className="h-4 w-4" />
            </div>
            <h2 className="font-heading text-[14.5px] font-bold text-white truncate">
              WhatsApp Communication Hub
            </h2>
            <span
              className={`rounded-md px-2 py-0.5 text-[10.5px] font-semibold ring-1 ${
                whatsappConfigured
                  ? 'bg-emerald-500/20 text-emerald-300 ring-emerald-400/30'
                  : 'bg-amber-500/20 text-amber-200 ring-amber-400/30'
              }`}
            >
              {whatsappConfigured ? 'WABA Live' : 'WABA Unset'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('whatsapp')}
            className="rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition whitespace-nowrap cursor-pointer"
          >
            View Hub →
          </button>
        </div>

        <div className="mt-3 grid grid-cols-12 gap-2.5 items-center">
          <div className="col-span-8 grid grid-cols-3 gap-2">
            <div className="pb-subtile rounded-xl p-2 text-center">
              <div className="font-mono-num text-sm font-bold text-white">
                {state.waCounters.sent.toLocaleString()}
              </div>
              <div className="text-[10px] text-slate-400 leading-tight mt-0.5">Outreach Sent</div>
            </div>
            <div className="pb-subtile rounded-xl p-2 text-center">
              <div className="font-mono-num text-sm font-bold text-white">
                {state.waCounters.delivered.toLocaleString()}
              </div>
              <div className="text-[10px] text-slate-400 leading-tight mt-0.5">D1 Messages</div>
            </div>
            <div className="pb-subtile rounded-xl p-2 text-center">
              <div className="font-mono-num text-sm font-bold text-white">
                {state.waCounters.replies.toLocaleString()}
              </div>
              <div className="text-[10px] text-slate-400 leading-tight mt-0.5">D1 Threads</div>
            </div>
          </div>

          <div className="col-span-4 flex flex-col items-center justify-center">
            <button
              type="button"
              onClick={() => onNavigate('whatsapp')}
              className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-green-600 text-white shadow-[0_0_24px_rgba(34,197,94,0.45)] ring-2 ring-emerald-300/40 hover:scale-105 transition cursor-pointer"
              aria-label="Open WhatsApp Hub"
            >
              <MessageCircle className="h-9 w-9" />
            </button>
            <span className="mt-1.5 text-[10px] font-medium text-slate-300 text-center">
              {metaAppConnected ? 'Meta App Linked' : 'Inspect Gateway'}
            </span>
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-2 pt-2 border-t border-sky-400/10">
          {state.chats.length > 0 ? (
            <div className="flex items-center gap-4">
              <div className="flex items-center -space-x-2">
                {state.chats.slice(0, 5).map((ch) => (
                  <button
                    key={ch.id}
                    type="button"
                    onClick={() => {
                      onSelectChat(ch.id);
                      onNavigate('whatsapp');
                    }}
                    title={`${ch.from} (${ch.company})`}
                    className="relative rounded-full ring-2 ring-[#071128] hover:z-10 hover:scale-110 transition cursor-pointer"
                  >
                    <img
                      src={AV_CONTACTS[ch.avatarIndex % AV_CONTACTS.length]}
                      alt={ch.from}
                      referrerPolicy="no-referrer"
                      className="h-8 w-8 rounded-full object-cover"
                    />
                  </button>
                ))}
                <span className="text-[11px] text-emerald-300 font-medium">
                  {state.chats.reduce((a, c) => a + c.unread, 0)} unread
                </span>
              </div>
            </div>
          ) : (
            <div className="flex w-full items-center justify-between text-[11px] text-slate-400">
              <span>
                {metaAppConnected
                  ? `Meta Dataset: ${cfEcosystem.whatsapp.metaDatasetId || 'Connected'}`
                  : '0 D1 conversations recorded'}
              </span>
              <button
                type="button"
                onClick={() => onNavigate('whatsapp')}
                className="font-semibold text-sky-300 hover:text-sky-200 cursor-pointer"
              >
                Open Gateway →
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
