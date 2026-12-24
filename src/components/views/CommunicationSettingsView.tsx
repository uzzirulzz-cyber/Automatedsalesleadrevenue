import { errorMessage } from '../../lib/errorMessage';
import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldAlert } from 'lucide-react';
import type { CommunicationProvider } from '../../types';
import { api } from '../../lib/api';

import { CHANNEL_ICONS, STATUS_LABELS } from './communicationDisplay';
interface CommunicationSettingsViewProps {
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export const CommunicationSettingsView: React.FC<CommunicationSettingsViewProps> = ({ onNotify }) => {
  const [providers, setProviders] = useState<CommunicationProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [testing, setTesting] = useState<Set<string>>(new Set());

  const loadProviders = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getCommunicationProviders();
      setProviders(res.providers);
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, 'Unable to load provider settings.'));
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
      setProviders((current) => current.map((p) => (p.id === provider.id ? res.provider : p)));
      onNotify('success', `${provider.name} is now ${STATUS_LABELS[res.provider.status]}.`);
    } catch (err: unknown) {
      onNotify('error', errorMessage(err, `Unable to test ${provider.name}.`));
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
    (p) => p.status === 'operational' || p.status === 'authenticated',
  ).length;

  return (
    <div className="flex h-full flex-col bg-[#030912] text-slate-100">
      <div className="border-b border-white/10 p-6">
        <h1 className="text-sm font-bold tracking-tight text-white">Communication Providers</h1>
        <p className="text-xs text-slate-400 mt-1">
          Configure and verify email, WhatsApp, SMS, and voice channel providers. Operational channels can
          send and receive messages through the unified inbox.
        </p>
      </div>

      <div className="p-6">
        <div className="flex items-center gap-3 mb-6">
          <span
            className={`px-2.5 py-1 rounded text-[10px] font-bold ${
              operationalCount > 0
                ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
                : 'text-rose-300 border-rose-500/30 bg-rose-500/10'
            } border`}
          >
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
                    <div className="font-medium text-sm text-white">{provider.name}</div>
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
                Awaiting configuration — provider credentials are missing or not yet verified. Add the
                required secrets in Settings &gt; Secrets.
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
