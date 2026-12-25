/** Read the canonical dated sales report without converting missing data into zero. */
export function reportMetrics(raw, expectedDay) {
  const report = raw?.data ?? raw;
  const unavailable = {
    verifiedRevenue: null,
    openQuotes: null,
    delivered: null,
    leadsTotal: null,
    confirmedSales: null,
  };
  if (!report || report.day !== expectedDay) return unavailable;
  const nonnegative = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const targets = Array.isArray(report.targets) ? report.targets : [];
  const revenue = targets.find(
    (target) => target.name === 'Verified revenue today' && target.unit === 'USDT' && target.level === 3,
  );
  const sales = targets.find((target) => target.name === 'Confirmed sales today' && target.level === 3);
  return {
    verifiedRevenue: nonnegative(revenue?.actual),
    openQuotes: nonnegative(report.metrics?.openQuotes),
    delivered: nonnegative(report.metrics?.delivered),
    leadsTotal: nonnegative(report.metrics?.leadsTotal),
    confirmedSales: nonnegative(sales?.actual),
  };
}
