export function reportMetrics(
  raw: unknown,
  expectedDay: string,
): {
  verifiedRevenue: number | null;
  openQuotes: number | null;
  delivered: number | null;
  leadsTotal: number | null;
  confirmedSales: number | null;
};
