import React from 'react';
import { KeyRound, Loader2, Shield, ShieldAlert, Trash2, Globe, LogOut } from 'lucide-react';
import type { EcosystemState, GoogleAuthStatus } from '../../types';
import { GcpCloudPanel } from '../GcpCloudPanel';

interface SecurityAccessViewProps {
  state: EcosystemState;
  googleAuth: GoogleAuthStatus | null;
  authBusy: boolean;
  onConnectGoogle: (scopeMode?: 'identity' | 'gcp') => void;
  onDisconnectGoogle: () => Promise<void>;
  onRevokeSession: (id: string) => void;
  onNotify: (kind: 'success' | 'error', text: string) => void;
}

export const SecurityAccessView: React.FC<SecurityAccessViewProps> = ({
  state,
  googleAuth,
  authBusy,
  onConnectGoogle,
  onDisconnectGoogle,
  onRevokeSession,
  onNotify,
}) => {
  const callbackPreview =
    typeof window !== 'undefined' ? `${window.location.origin}/auth/callback` : '/auth/callback';

  return (
    <div className="space-y-4">
      <div>
        <h1 className="font-heading text-xl font-bold text-white">Security, RBAC &amp; Access Control</h1>
        <p className="text-xs text-slate-400">
          Google OAuth 2.0 SSO, Google Cloud Platform telemetry, active session governance, RBAC &amp; audit
          log
        </p>
      </div>

      {/* Google OAuth 2.0 Enterprise SSO Card */}
      <div className="pb-card rounded-2xl p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/20 text-sky-300 ring-1 ring-sky-400/35">
            <Globe className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-heading text-sm font-bold text-white">Google OAuth 2.0 Identity</h2>
              {googleAuth?.connected ? (
                <span className="rounded-md bg-emerald-500/20 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-300">
                  Verified: {googleAuth.user?.email || 'Connected'}
                </span>
              ) : (
                <span className="rounded-md bg-slate-700/70 px-2 py-0.5 text-[10.5px] font-semibold text-slate-300">
                  Not Connected
                </span>
              )}
            </div>
            <p className="mt-1 font-mono-num text-[11px] text-slate-400">
              Authorized Redirect URI: <span className="text-sky-300">{callbackPreview}</span> · Alt:
              https://playbeat.digital/api/callbacl
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {googleAuth?.connected ? (
            <button
              type="button"
              onClick={() => void onDisconnectGoogle()}
              disabled={authBusy}
              className="flex items-center gap-1.5 rounded-xl border border-rose-400/30 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/25 cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Disconnect Google SSO</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onConnectGoogle('identity')}
              disabled={authBusy}
              className="flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-sky-500 to-cyan-400 px-4 py-2 text-xs font-extrabold text-[#041024] hover:brightness-110 cursor-pointer disabled:opacity-50"
            >
              {authBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5" />
              )}
              <span>{authBusy ? 'Connecting...' : 'Connect with Google'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Google Cloud Platform Panel */}
      <GcpCloudPanel
        googleAuth={googleAuth}
        authBusy={authBusy}
        onConnectGoogle={onConnectGoogle}
        onNotify={onNotify}
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Active Sessions */}
        <div className="pb-card rounded-2xl p-4 xl:col-span-6">
          <div className="flex items-center gap-2 mb-3">
            <KeyRound className="h-4 w-4 text-sky-400" />
            <h2 className="font-heading text-sm font-bold text-white">Active Executive Sessions</h2>
          </div>
          <div className="space-y-2.5">
            {state.sessions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sky-400/15 p-4 text-center text-xs text-slate-400">
                No extra remote sessions stored. Connect with Google OAuth 2.0 above to manage identity
                sessions.
              </div>
            ) : (
              state.sessions.map((ses) => (
                <div
                  key={ses.id}
                  className="pb-subtile rounded-xl p-3 flex items-center justify-between gap-3 text-xs"
                >
                  <div>
                    <div className="font-bold text-white flex items-center gap-2">
                      <span>{ses.device}</span>
                      {ses.current && (
                        <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                          Current
                        </span>
                      )}
                    </div>
                    <div className="font-mono-num mt-1 text-[11px] text-slate-400">
                      {ses.location} · IP {ses.ip} · {ses.lastActive}
                    </div>
                  </div>
                  {!ses.current && (
                    <button
                      type="button"
                      onClick={() => onRevokeSession(ses.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/25 cursor-pointer shrink-0"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Revoke</span>
                    </button>
                  )}
                </div>
              ))
            )}
          </div>
        </div>

        {/* RBAC Matrix */}
        <div className="pb-card rounded-2xl p-4 xl:col-span-6">
          <div className="flex items-center gap-2 mb-3">
            <Shield className="h-4 w-4 text-emerald-400" />
            <h2 className="font-heading text-sm font-bold text-white">Enterprise Role Permissions (RBAC)</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-sky-400/15 text-slate-400">
                  <th className="py-2">Role</th>
                  <th className="py-2">Treasury &amp; Exchange</th>
                  <th className="py-2">LeadPulse &amp; CRM</th>
                  <th className="py-2">Security</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-sky-400/10">
                <tr>
                  <td className="py-2.5 font-bold text-white">Super Admin</td>
                  <td className="py-2.5 text-emerald-300">Full Execution</td>
                  <td className="py-2.5 text-emerald-300">Full CRUD</td>
                  <td className="py-2.5 text-emerald-300">Owner / Audit</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-semibold text-slate-200">Finance Manager</td>
                  <td className="py-2.5 text-sky-300">Approve &amp; Reconcile</td>
                  <td className="py-2.5 text-slate-400">Read Only</td>
                  <td className="py-2.5 text-slate-400">AML Reports</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-semibold text-slate-200">Growth Operator</td>
                  <td className="py-2.5 text-slate-400">None</td>
                  <td className="py-2.5 text-emerald-300">Campaigns &amp; WA</td>
                  <td className="py-2.5 text-slate-400">Standard 2FA</td>
                </tr>
                <tr>
                  <td className="py-2.5 font-semibold text-slate-200">Compliance Auditor</td>
                  <td className="py-2.5 text-slate-300">Ledger Read Only</td>
                  <td className="py-2.5 text-slate-300">Export Logs</td>
                  <td className="py-2.5 text-sky-300">Full Audit Trail</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Audit Log */}
      <div className="pb-card rounded-2xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <ShieldAlert className="h-4 w-4 text-amber-300" />
          <h2 className="font-heading text-sm font-bold text-white">
            Live Security &amp; Operations Audit Trail
          </h2>
        </div>
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-sky-400/15 text-slate-400">
                <th className="py-2">Event ID</th>
                <th className="py-2">Timestamp</th>
                <th className="py-2">Actor</th>
                <th className="py-2">Action</th>
                <th className="py-2">IP</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sky-400/10">
              {state.audits.map((a) => (
                <tr key={a.id} className="hover:bg-white/5">
                  <td className="font-mono-num py-2.5 font-semibold text-sky-300">{a.id}</td>
                  <td className="font-mono-num py-2.5 text-slate-400">{a.time}</td>
                  <td className="py-2.5 font-semibold text-white">{a.actor}</td>
                  <td className="py-2.5 text-slate-200">{a.action}</td>
                  <td className="font-mono-num py-2.5 text-slate-400">{a.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
