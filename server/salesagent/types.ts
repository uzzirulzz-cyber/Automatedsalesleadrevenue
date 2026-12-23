// server/salesagent/types.ts — shared types, interfaces, and constants
// Extracted from server/salesagent.ts (Phase 1: module separation)

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = unknown>(): Promise<T | null>;
  all<T = unknown>(): Promise<{ results: T[]; success: boolean }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<{ success: boolean }>;
}

export interface Env {
  DB: D1Database;
  ADMIN_TOKEN: string;
  USDT_ADDRESS: string;
  SITE_URL: string;
  DAILY_SALES_TARGET: string;
  DAILY_REVENUE_TARGET: string;
  MONTHLY_REVENUE_TARGET: string;
  MONTHLY_TX_TARGET: string;
  DAILY_OUTREACH_CAP: string;
  DAILY_NEW_LEADS_TARGET: string;
  SENDER_CHANNEL?: string;
  SENDER_FROM?: string;
  SENDER_NAME?: string;
  SENDER_ADDRESS?: string;
  RESEND_API_KEY?: string;
  TRONGRID_API_KEY?: string;
  OWNER_EMAIL?: string;
}

export type Product = {
  sku: string;
  name: string;
  category: string;
  tier: string;
  outcome: string;
  price: number | null;
  floor: number | null;
  delivery: string;
  support: string;
  license: string;
};

export const LEVEL = { CLAIMED: 0, LOGGED: 1, OWNER: 2, VERIFIED: 3 } as const;
export const LEVEL_NAME = ['C0 claimed', 'C1 logged', 'C2 owner-confirmed', 'C3 externally verified'];
export const DISCOUNT_LIMIT: Record<string, number> = { Basic: 10, Professional: 12, Enterprise: 15 };
export const USDT_TRC20_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
export const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// ---- Scoring (evidence-gated) ----
export const MAXP = { need: 30, authority: 25, budget: 25, timing: 20 } as const;
export type Comp = { points: number; evidence?: string };

export type Task = {
  block: string;
  key: string;
  title: string;
  target: number;
  actual: number;
  level: number;
  note?: string;
};
