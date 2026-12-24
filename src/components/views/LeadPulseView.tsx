import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Edit3,
  ExternalLink,
  FileText,
  Loader2,
  Mail,
  Plus,
  RefreshCw,
  Rocket,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { CloudflareEcosystemData, EcosystemState, Lead, LeadStage } from '../../types';

interface LeadPulseViewProps {
  state: EcosystemState;
  cfEcosystem: CloudflareEcosystemData | null;
  cfSyncing: boolean;
  onSyncCloudflare: () => void;
  onAddLead: () => void;
  onEditLead: (lead: Lead) => void;
  onDeleteLead: (lead: Lead) => void;
  onStageChange: (id: number, stage: LeadStage) => Promise<void>;
  onEnrichAll: () => Promise<void>;
  onAiScoreLead: (id: number) => Promise<void>;
  onLaunchCampaign: () => void;
  scoringLeadId: number | null;
}

const STAGES: Array<LeadStage | 'All'> = ['All', 'New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'];

export const LeadPulseView: React.FC<LeadPulseViewProps> = ({
  state,
  cfEcosystem,
  cfSyncing,
  onSyncCloudflare,
  onAddLead,
  onEditLead,
  onDeleteLead,
  onStageChange,
  onEnrichAll,
  onAiScoreLead,
  onLaunchCampaign,
  scoringLeadId,
}) => {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<LeadStage | 'All'>('All');
  const [enriching, setEnriching] = useState(false);

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return state.leads.filter((l) => {
      if (stageFilter !== 'All' && l.stage !== stageFilter) return false;
      if (!q) return true;
      return (
        l.name.toLowerCase().includes(q) ||
        l.company.toLowerCase().includes(q) ||
        l.country.toLowerCase().includes(q) ||
        l.industry.toLowerCase().includes(q) ||
        l.email.toLowerCase().includes(q)
      );
    });
  }, [state.leads, search, stageFilter]);

  const totalLeads = state.leads.length;
  const verifiedLeads = state.leads.filter((l) => l.enriched || l.whatsappVerified).length;
  const qualifiedLeads = state.leads.filter(
    (l) => l.stage === 'Qualified' || l.stage === 'Proposal' || l.stage === 'Won',
  ).length;
  const quotes = cfEcosystem?.crm.quotes || [];
  const outreach = cfEcosystem?.crm.outreach || [];

  const handleEnrich = async () => {
    setEnriching(true);
    try {
      await onEnrichAll();
    } finally {
      setEnriching(false);
    }
  };

  const handleExportCsv = () => {
    const headers = [
      'ID',
      'ExternalID',
      'Name',
      'Company',
      'Email',
      'Phone',
      'Country',
      'Industry',
      'Stage',
      'Score',
      'DealValue',
      'Source',
    ];
    const rows = filteredLeads.map((l) =>
      [
        l.id,
        l.externalId || '',
        l.name,
        l.company,
        l.email,
        l.phone,
        l.country,
        l.industry,
        l.stage,
        l.score,
        l.dealValue,
        l.source || 'Local',
      ]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(','),
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `playbeat-crm-leads-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-bold text-white">
            LeadPulse21 — Verified Cloudflare CRM Intelligence
          </h1>
          <p className="text-xs text-slate-400">
            Live B2B leads, issued quotes, and outreach pulled from Cloudflare D1 (playbeat-sales-agent &amp;
            playbeat-crm)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSyncCloudflare}
            disabled={cfSyncing}
            className="flex items-center gap-1.5 rounded-xl border border-cyan-400/35 bg-cyan-500/15 px-3 py-2 text-xs font-bold text-cyan-200 hover:bg-cyan-500/25 transition cursor-pointer whitespace-nowrap disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${cfSyncing ? 'animate-spin' : ''}`} />
            <span>{cfSyncing ? 'Syncing...' : 'Sync Cloudflare CRM'}</span>
          </button>
          <button
            type="button"
            onClick={handleEnrich}
            disabled={enriching}
            className="flex items-center gap-1.5 rounded-xl border border-sky-400/30 bg-sky-500/15 px-3 py-2 text-xs font-bold text-sky-200 hover:bg-sky-500/25 transition cursor-pointer whitespace-nowrap"
          >
            {enriching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            )}
            <span>Run Waterfall Enrichment</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="flex items-center gap-1.5 rounded-xl border border-sky-400/20 bg-[#0b1736] px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-sky-500/15 transition cursor-pointer whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={onAddLead}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-3.5 py-2 text-xs font-bold text-[#041024] hover:brightness-110 transition cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Lead</span>
          </button>
          <button
            type="button"
            onClick={onLaunchCampaign}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-green-500 px-3.5 py-2 text-xs font-bold text-[#031a0d] hover:brightness-110 transition cursor-pointer whitespace-nowrap"
          >
            <Rocket className="h-3.5 w-3.5" />
            <span>Launch Campaign</span>
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="pb-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">Verified B2B Leads</div>
          <div className="font-mono-num mt-1 text-2xl font-bold text-white">
            {totalLeads.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-emerald-400">
            {cfEcosystem?.configured
              ? `Synced from Cloudflare D1${cfEcosystem.crm.skippedProbeLeadsCount > 0 ? ` (${cfEcosystem.crm.skippedProbeLeadsCount} probe rows filtered)` : ''}`
              : 'Configure CLOUDFLARE_API_TOKEN & CLOUDFLARE_ACCOUNT_ID in Secrets'}
          </div>
        </div>
        <div className="pb-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">Enriched &amp; Contactable</div>
          <div className="font-mono-num mt-1 text-2xl font-bold text-white">
            {verifiedLeads.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-sky-300">
            {quotes.length} D1 Quotes · {outreach.length} D1 Outreach dispatches
          </div>
        </div>
        <div className="pb-card rounded-2xl p-4">
          <div className="text-xs text-slate-400">Qualified / Proposal / Won</div>
          <div className="font-mono-num mt-1 text-2xl font-bold text-white">
            {qualifiedLeads.toLocaleString()}
          </div>
          <div className="mt-1 text-[11px] text-violet-300">Active B2B revenue opportunities</div>
        </div>
      </div>

      {/* Filters + Table */}
      <div className="pb-card rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter name, company, email, country..."
              className="w-full rounded-xl border border-sky-400/20 bg-[#08132c] py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {STAGES.map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStageFilter(st)}
                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition cursor-pointer whitespace-nowrap ${
                  stageFilter === st
                    ? 'bg-sky-500 text-white shadow'
                    : 'border border-sky-400/15 bg-[#08132c] text-slate-300 hover:text-white'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-sky-400/15 text-slate-400">
                <th className="py-2.5">Lead / Company</th>
                <th className="py-2.5">Country &amp; Sector</th>
                <th className="py-2.5">Source / Status</th>
                <th className="py-2.5">AI Score</th>
                <th className="py-2.5">Stage</th>
                <th className="py-2.5 text-right">Deal Value</th>
                <th className="py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sky-400/10">
              {filteredLeads.map((lead) => (
                <tr key={lead.id} className="hover:bg-sky-500/5 transition">
                  <td className="py-3 pr-3">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-white">{lead.name}</span>
                      {lead.website && (
                        <a
                          href={lead.website.startsWith('http') ? lead.website : `https://${lead.website}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sky-400 hover:text-sky-300"
                          title={lead.website}
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {lead.company} · {lead.email}
                    </div>
                  </td>
                  <td className="py-3 pr-3">
                    <div className="text-slate-200">{lead.country}</div>
                    <div className="text-[11px] text-slate-400">{lead.industry}</div>
                  </td>
                  <td className="py-3 pr-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-semibold ${
                        lead.enriched
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {lead.source
                        ? lead.source.replace('Cloudflare D1 · ', 'CF D1: ')
                        : lead.enriched
                          ? 'Enriched'
                          : 'Pending'}
                    </span>
                  </td>
                  <td className="py-3 pr-3">
                    <div className="flex items-center gap-2">
                      <span
                        className={`font-mono-num font-bold ${
                          lead.score >= 80
                            ? 'text-emerald-400'
                            : lead.score >= 65
                              ? 'text-sky-300'
                              : 'text-amber-300'
                        }`}
                      >
                        {lead.score}
                      </span>
                      <button
                        type="button"
                        onClick={() => onAiScoreLead(lead.id)}
                        disabled={scoringLeadId === lead.id}
                        title="Score & enrich with PlayBeat Gemini AI"
                        className="rounded-md border border-violet-400/30 bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-200 hover:bg-violet-500/30 cursor-pointer flex items-center gap-1 whitespace-nowrap"
                      >
                        {scoringLeadId === lead.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        <span>AI Score</span>
                      </button>
                    </div>
                  </td>
                  <td className="py-3 pr-3">
                    <select
                      value={lead.stage}
                      onChange={(e) => onStageChange(lead.id, e.target.value as LeadStage)}
                      className="rounded-lg border border-sky-400/20 bg-[#08132c] px-2 py-1 text-[11px] font-semibold text-white focus:border-sky-400 focus:outline-none"
                    >
                      {(['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'] as LeadStage[]).map(
                        (s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ),
                      )}
                    </select>
                  </td>
                  <td className="font-mono-num py-3 pr-3 text-right font-semibold text-emerald-300">
                    ${lead.dealValue.toLocaleString()}
                  </td>
                  <td className="py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onEditLead(lead)}
                        className="rounded-lg p-1.5 text-slate-300 hover:bg-sky-500/15 hover:text-sky-300 cursor-pointer"
                        aria-label="Edit lead"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteLead(lead)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-400 cursor-pointer"
                        aria-label="Delete lead"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredLeads.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    {cfEcosystem?.configured
                      ? 'No leads match your current filter.'
                      : 'No leads loaded. Add CLOUDFLARE_API_TOKEN & CLOUDFLARE_ACCOUNT_ID in Settings > Secrets, then click Sync Cloudflare CRM.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Cloudflare D1 Quotes & Outreach Records */}
      {(quotes.length > 0 || outreach.length > 0) && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="pb-card rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <FileText className="h-4 w-4 text-sky-400" />
              <h2 className="font-heading text-sm font-bold text-white">
                Cloudflare D1 Quotes ({quotes.length})
              </h2>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
              {quotes.map((q) => (
                <div
                  key={q.id}
                  className="flex items-center justify-between rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2.5"
                >
                  <div>
                    <div className="font-mono-num font-bold text-white">
                      {q.id} · {q.sku}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Lead: {q.leadId} · Ref: {q.reference || '—'}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono-num font-bold text-emerald-300">
                      ${q.price.toLocaleString()}
                    </div>
                    <div className="text-[10.5px] text-sky-300 capitalize">{q.status}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="pb-card rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <Mail className="h-4 w-4 text-emerald-400" />
              <h2 className="font-heading text-sm font-bold text-white">
                Cloudflare D1 Outreach Dispatches ({outreach.length})
              </h2>
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
              {outreach.map((o) => (
                <div
                  key={o.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-sky-400/10 bg-[#08132c] px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">{o.subject || o.kind}</div>
                    <div className="font-mono-num text-[11px] text-slate-400">
                      {o.leadId} · {o.channel} · {o.createdAt.slice(0, 10)}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold capitalize ${
                      o.status === 'sent'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : 'bg-amber-500/15 text-amber-200'
                    }`}
                  >
                    {o.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
