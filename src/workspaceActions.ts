import { api } from './lib/api';
import type { Lead, LeadStage, TradeAssetSymbol, WorkspaceSettings } from './types';
import type { useWorkspace } from './useWorkspace';
type ActionDependencies = Pick<
  ReturnType<typeof useWorkspace>,
  | 'setState'
  | 'setCfEcosystem'
  | 'setAiReport'
  | 'setAiLoading'
  | 'setScoringLeadId'
  | 'setConfirmState'
  | 'notify'
>;
export function createWorkspaceActions({
  setState,
  setCfEcosystem,
  setAiReport,
  setAiLoading,
  setScoringLeadId,
  setConfirmState,
  notify,
}: ActionDependencies) {
  // Action handlers
  const handleWalletTx = async (
    kind: 'deposit' | 'withdraw' | 'transfer',
    amount: number,
    destination: string,
  ) => {
    try {
      const updated = await api.walletTransaction({
        kind,
        amount,
        destination,
      });
      setState(updated);
      notify('success', `${kind.toUpperCase()} of $${amount.toLocaleString()} USD settled.`);
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleTrade = async (
    side: 'buy' | 'sell',
    symbol: TradeAssetSymbol,
    quantity: number,
    unitPrice: number,
  ) => {
    try {
      const updated = await api.executeTrade({
        side,
        symbol,
        quantity,
        unitPrice,
      });
      setState(updated);
      notify('success', `${side.toUpperCase()} ${quantity.toFixed(4)} ${symbol} executed.`);
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleSaveLead = async (payload: Partial<Lead>, existingId?: number) => {
    try {
      if (existingId) {
        const updated = await api.updateLead(existingId, payload);
        setState(updated);
        notify(
          'success',
          `Updated lead ${updated.leads.find((lead) => lead.id === existingId)?.name || 'record'}.`,
        );
      } else {
        const res = await api.createLead(payload);
        setState(res.state);
        notify('success', `Added ${res.lead.name} to LeadPulse21 & CRM.`);
      }
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleStageChange = async (id: number, stage: LeadStage) => {
    try {
      const updated = await api.updateLead(id, { stage });
      setState(updated);
      notify('success', `Moved lead to ${stage}.`);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleDeleteLead = (lead: Lead) => {
    setConfirmState({
      title: 'Delete Lead Record',
      message: `Remove ${lead.name} (${lead.company}) from LeadPulse21 and CRM pipeline?`,
      confirmLabel: 'Delete Lead',
      onConfirm: async () => {
        const updated = await api.deleteLead(lead.id);
        setState(updated);
        notify('success', `Removed ${lead.name}.`);
      },
    });
  };

  const handleEnrichAll = async () => {
    try {
      const res = await api.enrichAllLeads();
      setState(res.state);
      notify('success', res.message);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleAiScoreLead = async (id: number) => {
    setScoringLeadId(id);
    try {
      const res = await api.scoreLeadWithAi(id);
      setState(res.state);
      notify('success', `AI Score updated to ${res.score}/100: ${res.rationale}`);
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setScoringLeadId(null);
    }
  };

  const handleLaunchCampaign = async (payload: {
    name: string;
    industry: string;
    region: string;
    channel: 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
  }) => {
    try {
      const updated = await api.createCampaign(payload);
      setState(updated);
      notify('success', `Campaign "${payload.name}" is now live in ${payload.region}.`);
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleToggleCampaign = async (id: number) => {
    try {
      const updated = await api.toggleCampaign(id);
      setState(updated);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleSelectChat = async (chatId: number) => {
    try {
      const updated = await api.setActiveChat(chatId);
      setState(updated);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleSendWhatsApp = async (chatId: number, text: string) => {
    try {
      const updated = await api.sendWhatsApp(chatId, text);
      setState(updated);
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleDraftAiReply = async (chatId: number) => {
    try {
      const res = await api.draftWhatsAppReply(chatId);
      notify('success', 'Drafted WhatsApp reply with PlayBeat AI.');
      return res.reply;
    } catch (err: any) {
      notify('error', err.message);
      return '';
    }
  };

  const handleEarnPoints = async (points: number, reason: string) => {
    try {
      const updated = await api.pointsAction({
        action: 'earn',
        points,
        reason,
      });
      setState(updated);
      notify('success', `Credited +${points} points: ${reason}`);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleConvertPoints = async (pts: number) => {
    try {
      const updated = await api.pointsAction({
        action: 'convert',
        points: pts,
      });
      setState(updated);
      notify('success', `Converted ${pts.toLocaleString()} pts into $${(pts / 100).toFixed(2)} USD.`);
    } catch (err: any) {
      notify('error', err.message);
      throw err;
    }
  };

  const handleToggleRule = async (key: string) => {
    try {
      const updated = await api.toggleAutomation(key);
      setState(updated);
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleRevokeSession = (id: string) => {
    setConfirmState({
      title: 'Revoke Executive Session',
      message: 'Immediately terminate this remote session token and log the revocation in the audit trail?',
      confirmLabel: 'Revoke Session',
      onConfirm: async () => {
        const updated = await api.revokeSession(id);
        setState(updated);
        notify('success', 'Remote session revoked.');
      },
    });
  };

  const handleSaveSettings = async (patch: Partial<WorkspaceSettings>) => {
    try {
      const updated = await api.updateSettings(patch);
      setState(updated);
      notify('success', 'Workspace settings saved.');
    } catch (err: any) {
      notify('error', err.message);
    }
  };

  const handleRequestReset = () => {
    setConfirmState({
      title: 'Reset Local Cache & Re-Sync Cloudflare',
      message:
        'Clear locally cached workspace overrides and re-hydrate CRM, WhatsApp, Wallets, and Infrastructure directly from Cloudflare D1/KV?',
      confirmLabel: 'Reset & Re-Sync',
      onConfirm: async () => {
        const updated = await api.resetDemo();
        setState(updated);
        const eco = await api.getCloudflareEcosystem().catch(() => null);
        if (eco) setCfEcosystem(eco);
        setAiReport(null);
        notify('success', 'Local cache cleared and re-synced from Cloudflare.');
      },
    });
  };

  const handleRunAiBrief = async () => {
    setAiLoading(true);
    try {
      const res = await api.generateAiInsights();
      setAiReport(res.report);
      setState(res.state);
      notify('success', 'PlayBeat AI executive report updated.');
    } catch (err: any) {
      notify('error', err.message);
    } finally {
      setAiLoading(false);
    }
  };

  return {
    handleWalletTx,
    handleTrade,
    handleSaveLead,
    handleStageChange,
    handleDeleteLead,
    handleEnrichAll,
    handleAiScoreLead,
    handleLaunchCampaign,
    handleToggleCampaign,
    handleSelectChat,
    handleSendWhatsApp,
    handleDraftAiReply,
    handleEarnPoints,
    handleConvertPoints,
    handleToggleRule,
    handleRevokeSession,
    handleSaveSettings,
    handleRequestReset,
    handleRunAiBrief,
  };
}
