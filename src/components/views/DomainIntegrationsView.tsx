import { errorMessage } from '../../lib/errorMessage';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Clock, Copy, RefreshCw, Trash2, Users } from 'lucide-react';
import type {
  CrmDomainIntegration,
  CrmIntegrationEvent,
  WorkspaceSettings,
  DomainHealthStatus,
} from '../../types';
import { DomainRegistrationForm } from './DomainRegistrationForm';
import { api } from '../../lib/api';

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
  settings: WorkspaceSettings;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export function DomainIntegrationsView({ settings, onNotify }: DomainIntegrationsViewProps) {
  const [domains, setDomains] = useState<CrmDomainIntegration[]>([]);
  const [events, setEvents] = useState<CrmIntegrationEvent[]>([]);
  const [selectedDomain, setSelectedDomain] = useState<string | null>(null);
  const protectedId = 'id' in settings ? settings.id : undefined;
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState('');
  const latest = useRef(0);
  const latestEvents = useRef(0);
  const [eventsStatus, setEventsStatus] = useState<'loading' | 'ready' | 'error'>('ready');
  const fetchDomains = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    try {
      const listed = await api.getDomains();
      if (request === latest.current) {
        setDomains(listed.domains);
        setFailure('');
      }
    } catch (err: unknown) {
      if (request === latest.current) setFailure(errorMessage(err, 'Unable to load domain integrations.'));
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void fetchDomains();
    return () => {
      latest.current++;
      latestEvents.current++;
    };
  }, [fetchDomains]);

  const handleDelete = async ({ id, source_id }: CrmDomainIntegration) => {
    if (!window.confirm('Remove this domain integration?')) return;
    try {
      await api.deleteDomain(id);
      latest.current++;
      setLoading(false);
      setDomains((prev) => prev.filter((d) => d.id !== id));
      setSelectedDomain((current) => (current === source_id ? null : current));
      onNotify('success', 'Domain integration removed.');
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Failed to remove domain integration.'));
    }
  };

  const handleFetchEvents = async (sourceId: string) => {
    const request = ++latestEvents.current;
    setEventsStatus('loading');
    setEvents([]);
    setSelectedDomain(sourceId);
    try {
      const data = await api.getDomainEvents(sourceId);
      if (request !== latestEvents.current) return;
      setEvents(data.events);
      setEventsStatus('ready');
    } catch (err: unknown) {
      if (request !== latestEvents.current) return;
      setEventsStatus('error');
      onNotify('error', errorMessage(err, 'Unable to load domain events.'));
      setEvents([]);
    }
  };

  const totalLeads = domains.reduce((sum, d) => sum + d.lead_count, 0);
  const totalCustomers = domains.reduce((sum, d) => sum + d.customer_count, 0);
  const totalOrders = domains.reduce((sum, d) => sum + d.order_count, 0);
  const totalRevenue = domains.reduce((sum, d) => sum + d.attributed_revenue, 0);
  const connectedCount = domains.filter((d) => d.health_status === 'connected').length;

  const domainEvents = events.filter((e) => !selectedDomain || e.source_domain === selectedDomain);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-white">Domain Integrations</h2>
          <p className="text-sm text-slate-400">
            Central CRM ingestion for all PlayBeat ecosystem websites. Every domain reports leads, customers,
            enquiries and sales into this single Global CRM.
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

      {failure && (
        <p role="alert" className="text-rose-300">
          {failure} {domains.length > 0 && 'Showing the last successful result.'}
        </p>
      )}
      {loading && <p role="status">Loading domain registry...</p>}
      {!loading && (!failure || domains.length > 0) && (
        <>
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
                        ${d.attributed_revenue.toLocaleString()}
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
                        {d.id !== protectedId && (
                          <button
                            onClick={() => handleDelete(d)}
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
        </>
      )}
      {/* Register a new domain */}
      <DomainRegistrationForm
        disabled={loading || !!failure}
        onNotify={onNotify}
        onCreated={(domain) => {
          latest.current++;
          setLoading(false);
          setDomains((prev) => [...prev.filter((d) => d.id !== domain.id), domain]);
        }}
      />
      {/* Domain events detail */}
      {selectedDomain && (
        <div className="bg-[#0b1322]/60 border border-white/10 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="h-4 w-4 text-sky-400" />
            <h3 className="text-sm font-semibold text-slate-300">Events for {selectedDomain}</h3>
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
                {eventsStatus !== 'ready' ? (
                  <tr>
                    <td colSpan={5} className="py-3 text-center">
                      {eventsStatus === 'loading'
                        ? 'Loading events...'
                        : 'Unable to load events. Select the domain to retry.'}
                    </td>
                  </tr>
                ) : domainEvents.length === 0 ? (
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
                          Copy payload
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
        {subtext && <span className="text-xs text-slate-500 ml-1">· {subtext}</span>}
      </div>
    </div>
  );
}
