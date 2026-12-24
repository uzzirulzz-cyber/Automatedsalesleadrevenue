// server/requestValidation/types.ts — shared types, constants, and predicates
// extracted verbatim from the former server/requestValidation.ts monolith.
// Predicates are exported for internal use by the sibling feature modules.
import type { LeadStage, TradeAssetSymbol, WorkspaceSettings } from '../../src/types.ts';

export type RequestValidation<T> = { ok: true; value: T } | { ok: false; error: string };

type WalletTransactionKind = 'deposit' | 'withdraw' | 'transfer';
type TradeSide = 'buy' | 'sell';
type CampaignChannel = 'WhatsApp' | 'Multi-Channel' | 'Email + WhatsApp';
type PointsAction = 'earn' | 'redeem' | 'convert';

export interface WalletTransactionRequest {
  kind: WalletTransactionKind;
  amount: number;
  destination: string;
}

export interface TradeRequest {
  side: TradeSide;
  symbol: TradeAssetSymbol;
  quantity: number;
  unitPrice: number;
}

export interface CampaignRequest {
  name: string;
  industry: string;
  region: string;
  channel?: CampaignChannel;
}

export interface WhatsAppMessageRequest {
  chatId: number;
  text: string;
}

export interface PointsActionRequest {
  action: PointsAction;
  points: number;
  reason?: string;
  rewardName?: string;
  creditWallet?: boolean;
}

export const LEAD_STAGES: readonly LeadStage[] = ['New', 'Contacted', 'Qualified', 'Proposal', 'Won', 'Lost'];
export const TRADE_SYMBOLS: readonly TradeAssetSymbol[] = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'];
export const CAMPAIGN_CHANNELS: readonly CampaignChannel[] = [
  'WhatsApp',
  'Multi-Channel',
  'Email + WhatsApp',
];
export const PLANS: readonly WorkspaceSettings['plan'][] = ['Enterprise Global', 'Growth Scale', 'Starter'];
export const CURRENCIES: readonly WorkspaceSettings['baseCurrency'][] = ['USD', 'EUR', 'PKR'];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function invalid<T>(error: string): RequestValidation<T> {
  return { ok: false, error };
}

export function valid<T>(value: T): RequestValidation<T> {
  return { ok: true, value };
}

export function isBoundedString(value: unknown, maxLength: number, allowEmpty = true): value is string {
  return (
    typeof value === 'string' && value.trim().length <= maxLength && (allowEmpty || value.trim().length > 0)
  );
}

export function isFiniteNumberBetween(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function isPositiveId(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function isMemberOf<T extends string>(value: unknown, members: readonly T[]): value is T {
  return typeof value === 'string' && members.some((member) => member === value);
}
