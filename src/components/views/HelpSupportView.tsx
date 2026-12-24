import React, { useMemo, useState } from 'react';
import { AlertTriangle, BookOpen, Search } from 'lucide-react';

const HELP_ARTICLES = [
  {
    q: 'How are CRM leads, quotes, and outreach synced from Cloudflare?',
    a: 'LeadPulse21 and CRM query your Cloudflare D1 databases (playbeat-sales-agent and playbeat-crm) live via Cloudflare API v4 and filter out automated probe/test records.',
    tag: 'Cloudflare CRM',
  },
  {
    q: 'How are Treasury & Wallet balances verified?',
    a: 'Wallet & Payments reads your official TRON TRC-20 address, D1 on-chain payment checks, bank/e-wallet instructions, and verified KV storefront orders, paired with Coinbase spot quotes and Polar.sh checkout.',
    tag: 'Finance',
  },
  {
    q: 'How does WhatsApp Business Hub track gateway status?',
    a: 'WhatsApp Hub inspects Conversation, Message, PhoneNumber, and Integration tables in playbeat-crm D1 alongside pb:meta:config:v1 and pb:admin:channels:v1 in playbeat-digital-kv.',
    tag: 'WhatsApp',
  },
  {
    q: 'What does PlayBeat AI analyze in Executive Reports?',
    a: 'PlayBeat AI evaluates live synced Cloudflare CRM leads, quote values, Treasury liquidity, and campaign metrics to generate actionable executive recommendations.',
    tag: 'AI Engine',
  },
];

export const HelpSupportView: React.FC = () => {
  const [filter, setFilter] = useState('');
  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return HELP_ARTICLES;
    return HELP_ARTICLES.filter(
      (item) =>
        item.q.toLowerCase().includes(q) ||
        item.a.toLowerCase().includes(q) ||
        item.tag.toLowerCase().includes(q),
    );
  }, [filter]);

  return (
    <div className="space-y-4 max-w-4xl">
      <div>
        <h1 className="font-heading text-xl font-bold text-white">Help &amp; Enterprise Support</h1>
        <p className="text-xs text-slate-400">
          PLAYBEAT DIGITAL (PRIVATE) LIMITED · Architecture guides &amp; 24/7 global SLA documentation
        </p>
      </div>

      <div className="pb-card rounded-2xl p-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Search platform guides, exchange settlements, or LeadPulse docs..."
            className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] py-2.5 pl-10 pr-4 text-xs text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {filtered.map((art, i) => (
          <div key={i} className="pb-card rounded-2xl p-4 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-bold text-white">
                <BookOpen className="h-3.5 w-3.5 text-sky-400 shrink-0" />
                {art.q}
              </span>
              <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300 shrink-0">
                {art.tag}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-slate-300">{art.a}</p>
          </div>
        ))}
      </div>

      <div className="pb-card rounded-2xl p-4 flex items-center gap-3 text-xs text-slate-300">
        <AlertTriangle className="h-5 w-5 text-amber-300 shrink-0" />
        <span>
          Enterprise Operations Desk: PLAYBEAT DIGITAL (PRIVATE) LIMITED · Cloudflare Edge (playbeat.digital),
          Polar.sh Billing &amp; Google Cloud AI.
        </span>
      </div>
    </div>
  );
};
