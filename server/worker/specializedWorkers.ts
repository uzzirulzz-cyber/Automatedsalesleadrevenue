interface ReadOnlyD1 {
  prepare(sql: string): { first<T = unknown>(): Promise<T | null> };
}

type WorkerEnv = CloudflareWorkerEnvironment & { DB?: ReadOnlyD1 };

export type SpecializedWorkerId =
  | "receipt-settlement"
  | "buyer-replies"
  | "order-awards"
  | "fresh-leads"
  | "duplicate-guard"
  | "quote-acceptance"
  | "bid-eligibility"
  | "approval-gate"
  | "fulfillment-gate"
  | "evidence-reporting";

export interface SpecializedWorkerResult {
  id: SpecializedWorkerId;
  status: "ok" | "blocked" | "error";
  checkedAt: string;
  evidence: Record<string, number | string | boolean>;
}

/**
 * Ten production-safe, read-only sales workers.
 *
 * They inspect the canonical D1 sales tables and emit evidence only. They never
 * send outreach, touch Shopify, create payments, mark funds settled, or bypass
 * an approval/funding gate. This makes them safe to run on a scheduled Worker
 * while the account and sender-channel blockers are resolved.
 */
const WORKER_IDS: SpecializedWorkerId[] = [
  "receipt-settlement",
  "buyer-replies",
  "order-awards",
  "fresh-leads",
  "duplicate-guard",
  "quote-acceptance",
  "bid-eligibility",
  "approval-gate",
  "fulfillment-gate",
  "evidence-reporting",
];

async function count(db: ReadOnlyD1, sql: string): Promise<number> {
  const row = await db.prepare(sql).first<{ count?: number | string }>();
  return Number(row?.count ?? 0);
}

async function runReadOnly(
  id: SpecializedWorkerId,
  db: ReadOnlyD1 | undefined,
  sql: string,
  field: string,
): Promise<SpecializedWorkerResult> {
  const checkedAt = new Date().toISOString();
  if (!db) {
    return {
      id,
      status: "blocked",
      checkedAt,
      evidence: { reason: "D1 binding missing" },
    };
  }
  try {
    return {
      id,
      status: "ok",
      checkedAt,
      evidence: { [field]: await count(db, sql) },
    };
  } catch {
    return {
      id,
      status: "blocked",
      checkedAt,
      evidence: { reason: "required CRM table or column unavailable" },
    };
  }
}

export async function runSpecializedWorkers(
  env: WorkerEnv,
): Promise<SpecializedWorkerResult[]> {
  const db = env.DB;
  const checks: Array<Promise<SpecializedWorkerResult>> = [
    runReadOnly(
      "receipt-settlement",
      db,
      "SELECT COUNT(*) AS count FROM payments WHERE status='verified' AND confirm_level=3",
      "verifiedSettlements",
    ),
    runReadOnly(
      "buyer-replies",
      db,
      "SELECT COUNT(*) AS count FROM replies WHERE interest='interested' AND handled=0",
      "unhandledBuyerReplies",
    ),
    runReadOnly(
      "order-awards",
      db,
      "SELECT COUNT(*) AS count FROM sales",
      "recordedSales",
    ),
    runReadOnly(
      "fresh-leads",
      db,
      "SELECT COUNT(*) AS count FROM leads WHERE do_not_contact=0 AND stage IN ('New prospect','New')",
      "eligibleNewLeads",
    ),
    runReadOnly(
      "duplicate-guard",
      db,
      "SELECT COUNT(*) AS count FROM (SELECT lead_id, kind FROM outreach GROUP BY lead_id, kind HAVING COUNT(*) > 1)",
      "duplicateLeadKinds",
    ),
    runReadOnly(
      "quote-acceptance",
      db,
      "SELECT COUNT(*) AS count FROM quotes WHERE status='accepted'",
      "acceptedQuotes",
    ),
    runReadOnly(
      "bid-eligibility",
      db,
      "SELECT COUNT(*) AS count FROM events WHERE type IN ('website_sales_screening','marketplace_screening')",
      "screenedOpportunities",
    ),
    runReadOnly(
      "approval-gate",
      db,
      "SELECT COUNT(*) AS count FROM outreach WHERE status='approved'",
      "approvedOutreach",
    ),
    runReadOnly(
      "fulfillment-gate",
      db,
      "SELECT COUNT(*) AS count FROM sales WHERE delivery_status IN ('started','in_progress','delivered')",
      "salesAwaitingClosure",
    ),
    runReadOnly(
      "evidence-reporting",
      db,
      "SELECT COUNT(*) AS count FROM events WHERE type IN ('cycle_morning','cycle_evening','legacy_reconciliation_completed')",
      "recordedWorkerRuns",
    ),
  ];

  const results = await Promise.all(checks);
  const summary = {
    workerCount: WORKER_IDS.length,
    ok: results.filter((result) => result.status === "ok").length,
    blocked: results.filter((result) => result.status === "blocked").length,
    errors: results.filter((result) => result.status === "error").length,
  };
  console.info("specialized_workers_completed", summary);
  return results;
}
