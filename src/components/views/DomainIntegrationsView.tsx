import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  CrmDomainIntegration,
  CrmIntegrationEvent,
  DomainEventType,
  DomainHealthStatus,
} from '../../types';
import { api } from '../../lib/api';

const DOMAIN_EVENT_TYPES: DomainEventType[] = [
  'lead.created',
  'lead.updated',
  'customer.registered',
  'customer.updated',
  'enquiry.created',
  'quote.requested',
  'order.created',
  'payment.completed',
  'payment.failed',
  'refund.created',
  'message.received',
];

const HEALTH_LABEL: Record<DomainHealthStatus, string> = {
  pending: 'Pending',
  connected: 'Connected',
  blocked: 'Blocked',
  failed: 'Failed',
};

const HEALTH_COLOR: Record<DomainHealthStatus, string> = {
  pending: 'bg-slate-500/10 text-slate-300',
  connected: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20',
  blocked: 'bg-amber-500/10 text-amber-300 border-amber-500/20',
  failed: 'bg-rose-500/10 text-rose-300 border-rose-500/20',
};

interface DomainIntegrationsViewProps {
  state: any;
  onNotify: (kind: 'success' | 'error', text: string) => void;
  onRefresh: () => void;
}

export function DomainIntegrationsView({
  state,
  onNotify,
  onRefresh,
}: DomainIntegrationsViewProps) {
  const [domains, setDomains] = useState<CrmDomainIntegration[]>([]);
  const [events, setEvents] = useState<CrmIntegrationEvent[]>([]);
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [form] = useState({
    source_id: '',
    name: '',
    business_identity: '',
    secret: '',
    active: true,
    permitted_event_types: [
      'lead.created',
      'enquiry.created',
      'order.created',
      'payment.completed',
    ] as DomainEventType[],
  });
  const refreshRef = useRef(onRefresh);

  useEffect(() => {
    refreshRef.current = onRefresh;
  }, [onRefresh]);

  const fetchDomains = useCallback(async () => {
    setLoading(true);
    try {
      const [health, listed] = await Promise.all([
        api.getDomainHealth().catch(() => ({ domains: [] as any[] })),
        api.getDomains().catch(() => ({ domains: [] as CrmDomainIntegration[] })),
      ]);
      setDomains(listed.domains || health.domains || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load domain integrations.');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    fetchDomains();
  }, [fetchDomains]);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setRegistering(true);
    try {
      const created = await api.createDomain({
        source_id: form.source_id.trim(),
        name: form.name.trim(),
        business_identity: form.business_identity.trim() || undefined,
        active: form.active,
        permitted_event_types: form.permitted_event_types,
        secret: form.secret.trim() || undefined,
      });
      setDomains((prev) => [...prev, created.domain]);
      onNotify('success', `Registered domain integration: ${created.domain.name}.`);
      (e.target as HTMLFormElement).reset();
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to register domain integration.');
    } finally {
      setRegistering(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Remove this domain integration and its event history?')) return;
    try {
      await api.deleteDomain(id);
      setDomains((prev) => prev.filter((d) => d.id !== id));
      if (selectedDomain === id) setSelectedDomain(null);
      onNotify('success', 'Domain integration removed.');
    } catch (err: any) {
      onNotify('error', err?.message || 'Failed to remove domain integration.');
    }
  };

  const handleFetchEvents = async (sourceId: string) => {
    setSelectedDomain(sourceId);
    try {
      const data = await api.getDomainEvents(sourceId);
      setEvents(data.events || []);
    } catch (err: any) {
      onNotify('error', err?.message || 'Unable to load domain events.');
      setEvents([]);
    }
  };

  const totalLeads = domains.reduce((sum, d) => sum + d.lead_count, 0);
  const totalCustomers = domains.reduce((sum, d) => sum + d.customer_count, 0);
  const totalOrders = domains.reduce((sum, d) => sum + d.order_count, 0);
  const totalRevenue = domains.reduce((sum, d) => sum + d.attributed_revenue, 0);
  const connectedCount = domains.filter((d) => d.health_status === 'connected').length;

  const domainEvents = events.filter(
    (e) => !selectedDomain || e.source_domain === selectedDomain,
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Domain Integrations</h2>
          <p className="text-sm text-slate-400">
            Central CRM ingestion for all PlayBeat ecosystem websites. Every domain reports leads,
            customers, enquiries and sales into this single Global CRM.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={fetchDomains}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800/50 border border-white/10 text-sm text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Syncing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
        <SummaryCard
          label="Registered Domains"
          value={domains.length}
          subtext={`${connectedCount} connected`}
          color="text-sky-400"
        />
        <SummaryCard label="Total Leads" value={totalLeads} color="text-emerald-400" />
        <SummaryCard label="Total Customers" value={totalCustomers} color="text-blue-400" />
        <SummaryCard label="Total Orders" value={totalOrders} color="text-violet-400" />
        <SummaryCard
          label="Attributed Revenue"
          value={`$${totalRevenue.toLocaleString()}`}
          color="text-amber-400"
        />
      </div>

      {/* Domain registry table */}
      <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
          <h3 className="text-sm font-semibold text-slate-300 uppercase tracking-wider">
            Domain registry
          </h3>
          <button
            onClick={() => setSelectedDomain(null)}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#1a3552] text-xs text-sky-300 ring-1 ring-sky-300/20 hover:bg-[#1a3552]/80"
          >
            <Users className="h-3 w-3" /> All domains
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm border-collapse">
            <thead>
              <tr className="text-left border-b border-white/10 text-xs text-slate-500 uppercase">
                <th className="pb-3 font-medium">Domain</th>
                <th className="pb-3 font-medium">Source ID</th>
                <th className="pb-3 font-medium">Health</th>
                <th className="pb-3 font-medium text-right">Leads</th>
                <th className="pb-3 font-medium text-right">Customers</th>
                <th className="pb-3 font-medium text-right">Orders</th>
                <th className="pb-3 font-medium text-right">Revenue</th>
                <th className="pb-3 font-medium">Last event</th>
                <th className="pb-3 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {domains.map((d) => (
                <tr
                  key={d.id}
                  className="border-b border-white/5 hover:bg-white/5 transition-colors group"
                >
                  <td className="py-3">
                    <div className="flex items-center gap-2">
                      <div className="h-2 w-2 rounded-full" />
                      <span className="font-medium text-slate-200">{d.name}</span>
                    </div>
                    <p className="text-xs text-slate-500">{d.business_identity || '—'}</p>
                  </td>
                  <td className="py-3 text-slate-400 font-mono">{d.source_id}</td>
                  <td className="py-3">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold border ${HEALTH_COLOR[d.health_status]}`}
                    >
                      {HEALTH_LABEL[d.health_status]}
                    </span>
                  </td>
                  <td className="py-3 text-right text-slate-300">{d.lead_count}</td>
                  <td className="py-3 text-right text-slate-300">{d.customer_count}</td>
                  <td className="py-3 text-right text-slate-300">{d.order_count}</td>
                  <td className="py-3 text-right text-slate-300">
                    $${d.attributed_revenue.toLocaleString()}
                  </td>
                  <td className="py-3 text-slate-500 text-xs">
                    {d.last_successful_event ? (
                      <span title={d.last_successful_event}>
                        {new Date(d.last_successful_event).toLocaleDateString()}
                      </span>
                    ) : (
                      <span className="italic">—</span>
                    )}
                  </td>
                  <td className="py-3 text-right">
                    <button
                      onClick={() => handleFetchEvents(d.source_id)}
                      className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-sky-400 hover:bg-white/5"
                      title="View events"
                    >
                      <ArrowRight className="h-3 w-3" />
                    </button>
                    {d.id !== state?.settings?.id && (
                      <button
                        onClick={() => handleDelete(d.id)}
                        className="ml-2 flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs text-rose-400 hover:bg-rose-500/10"
                        title="Remove domain"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {domains.length === 0 && (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-500">
                    No domain integrations registered yet. Add a domain below to begin CRM ingestion.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Register a new domain */}
      <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
        <div className="flex items-center gap-2 mb-4">
          <Plus className="h-4 w-4 text-sky-400" />
          <h3 className="text-sm font-semibold text-slate-300">Register a new website domain</h3>
        </div>
        <form onSubmit={handleRegister} className="grid grid-cols-1 md:grid-cols-4 gap-4">
          <div className="col-span-4 md:col-span-2">
            <label className="block text-xs font-medium text-slate-400 mb-1">Source ID</label>
            <input
              name="source_id"
              placeholder="e.g. creedbixby"
              className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
              value={form.source_id}
              onChange={(e) => {
                form.source_id = e.target.value;
              }}
            />
          </div>
          <div className="col-span-4 md:col-span-2">
            <label className="block text-xs font-medium text-slate-400 mb-1">Name</label>
            <input
              name="name"
              placeholder="e.g. Creed Bixby"
              className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
              value={form.name}
              onChange={(e) => {
                form.name = e.target.value;
              }}
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Business identity
            </label>
            <input
              name="business_identity"
              placeholder="e.g. Creed Bixby Ltd"
              className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
              value={form.business_identity}
              onChange={(e) => {
                form.business_identity = e.target.value;
              }}
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-slate-400 mb-1">Domain secret</label>
            <input
              name="secret"
              type="password"
              placeholder="Bearer secret for event ingestion"
              className="w-full px-3 py-2 rounded-lg bg-[#030912]/60 border border-white/10 text-sm text-slate-200 focus:ring-1 focus:ring-sky-400 outline-none"
              value={form.secret}
              onChange={(e) => {
                form.secret = e.target.value;
              }}
            />
            <p className="text-[10px] text-slate-500 mt-1">
              Server-side only. Domains present this bearer secret when posting events.
            </p>
          </div>
          <div className="md:col-span-4 flex items-end gap-2">
            <label className="flex items-center gap-2 cursor-pointer text-sm text-slate-300">
              <input
                type="checkbox"
                checked={form.active}
                onChange={(e) => {
                  form.active = e.target.checked;
                }}
                className="rounded bg-[#030912] border border-white/20 text-sky-400 focus:ring-sky-400"
              />
              Active
            </label>
          </div>
          <div className="md:col-span-4">
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Permitted event types
            </label>
            <div className="flex flex-wrap gap-2">
              {DOMAIN_EVENT_TYPES.map((t) => {
                const selected = form.permitted_event_types.includes(t);
                return (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      form.permitted_event_types = selected
                        ? form.permitted_event_types.filter((x) => x !== t)
                        : [...form.permitted_event_types, t];
                    }}
                    className={`rounded-lg px-2.5 py-1.5 text-xs border transition-colors ${
                      selected
                        ? 'bg-sky-500/20 border-sky-500 text-sky-300'
                        : 'bg-[#030912]/60 border-white/10 text-slate-400 hover:border-white/30'
                    }`}
                  >
                    {t}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="md:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={registering || !form.source_id || !form.name || !form.secret}
              className="px-5 py-2.5 rounded-lg bg-sky-500 text-slate-900 font-semibold text-sm disabled:opacity-50 hover:bg-sky-400"
            >
              Register domain
            </button>
          </div>
        </form>
      </div>

      {/* Domain events detail */}
      {selectedDomain && (
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-300">
              Events for {selectedDomain}
            </h3>
            <button
              onClick={() => setSelectedDomain(null)}
              className="ml-auto text-xs text-slate-500 hover:text-white underline"
            >
              Back to registry
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-left border-b border-white/10 text-xs text-slate-500 uppercase">
                  <th className="pb-3 font-medium">Event ID</th>
                  <th className="pb-3 font-medium">Type</th>
                  <th className="pb-3 font-medium text-right">Occurred</th>
                  <th className="pb-3 font-medium">Lead / Customer</th>
                  <th className="pb-3 font-medium text-right">Payload</th>
                </tr>
              </thead>
              <tbody>
                {domainEvents.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-500">
                      No events received yet. Have the domain POST to{' '}
                      <code className="font-mono text-xs text-slate-400">
                        /api/domains/{selectedDomain}/events
                      </code>
                      with a bearer secret.
                    </td>
                  </tr>
                ) : (
                  domainEvents.map((e) => (
                    <tr
                      key={e.event_id}
                      className="border-b border-white/5 hover:bg-white/5 transition-colors"
                    >
                      <td className="py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs text-slate-400">{e.event_id}</span>
                          <button
                            onClick={() => {
                              navigator.clipboard.writeText(e.event_id);
                              onNotify('success', 'Event ID copied.');
                            }}
                            className="text-sky-400 hover:text-sky-300"
                            title="Copy event ID"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3 text-slate-300 text-xs capitalize">{e.event_type}</td>
                      <td className="py-3 text-right text-slate-500 text-xs">
                        {new Date(e.occurred_at).toLocaleString()}
                      </td>
                      <td className="py-3 text-slate-400 text-xs">
                        {e.lead_id ? `Lead: ${e.lead_id}` : '—'} /{' '}
                        {e.customer_id ? `Customer: ${e.customer_id}` : '—'}
                      </td>
                      <td className="py-3 text-right">
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(JSON.stringify(e.payload, null, 2));
                            onNotify('success', 'Payload copied.');
                          }}
                          className="text-xs text-sky-400 hover:text-sky-300 underline"
                        >
                          View payload
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

interface SummaryCardProps {
  label: string;
  value: React.ReactNode;
  subtext?: string;
  color?: string;
}

function SummaryCard({ label, value, subtext, color }: SummaryCardProps) {
  return (
    <div className="rounded-xl bg-[#0b1322]/60 border border-white/10 p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <div className="mt-1 flex items-baseline gap-1">
        <span className={`text-xl font-semibold ${color || 'text-white'}`}>{value}</span>
        {subtext && (
          <span className="text-xs text-slate-500 ml-1">· {subtext}</span>
        )}
      </div>
    </div>
  );
}
