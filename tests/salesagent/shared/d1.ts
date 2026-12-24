// tests/salesagent/shared/d1.ts — fake D1 database, row helpers, and the SQL
// Handler type (extracted verbatim from tests/salesagent/shared.ts).
import { HANDLERS } from './handlers.ts';

export type Row = Record<string, any>;
// ---------------------------------------------------------------------------
// Fake D1: prepare/bind/first/all/run/exec backed by Maps, plus a handler per
// exact SQL statement used by server/salesagent.ts.
// ---------------------------------------------------------------------------
export class FakeD1 {
  leads = new Map<string, Row>();
  outreach = new Map<string, Row>();
  replies = new Map<string, Row>();
  quotes = new Map<string, Row>();
  payments = new Map<string, Row>();
  sales = new Map<string, Row>();
  reports = new Map<string, Row>();
  events = new Map<number, Row>();
  eventSeq = 0;

  async exec() {
    return { success: true };
  }

  prepare(sql: string): any {
    const db = this;
    let params: unknown[] = [];
    const stmt: any = {
      bind(...values: unknown[]) {
        params = values;
        return stmt;
      },
      async first() {
        return db.execute(sql, params)[0] ?? null;
      },
      async all() {
        return { results: db.execute(sql, params), success: true };
      },
      async run() {
        db.execute(sql, params);
        return { success: true };
      },
    };
    return stmt;
  }

  execute(rawSql: string, p: unknown[]): Row[] {
    const sql = rawSql.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const [pattern, handler] of HANDLERS) {
      if (pattern.test(sql)) return handler(this, p as any[]);
    }
    throw new Error(`FakeD1: unhandled SQL: ${rawSql}`);
  }
}

export const allRows = (m: Map<string, Row> | Map<number, Row>) => [...m.values()];
export const countRow = (n: number): Row[] => [{ n }];
export const sumRow = (rows: Row[], col: string): Row[] => [
  { n: rows.reduce((a, r) => a + (Number(r[col]) || 0), 0) },
];
export const sentLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.status === 'sent')
      .map((o) => o.lead_id),
  );
export const firstKindLeadIds = (db: FakeD1) =>
  new Set(
    allRows(db.outreach)
      .filter((o) => o.kind === 'first')
      .map((o) => o.lead_id),
  );
export const minFirstSentAt = (db: FakeD1, leadId: string) => {
  const times = allRows(db.outreach)
    .filter((o) => o.lead_id === leadId && o.kind === 'first' && o.status === 'sent')
    .map((o) => String(o.sent_at))
    .sort();
  return times[0] ?? null;
};
export const outreachKindCount = (db: FakeD1, leadId: string, kind: string) =>
  allRows(db.outreach).filter((o) => o.lead_id === leadId && o.kind === kind).length;

export type Handler = (db: FakeD1, p: any[]) => Row[];
