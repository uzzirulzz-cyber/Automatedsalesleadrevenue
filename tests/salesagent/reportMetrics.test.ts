import { describe, expect, it } from 'vitest';
import { reportMetrics } from '../../scripts/sales-report-metrics.js';

describe('CLI sales report contract', () => {
  it('uses confirmed C3 report metrics rather than missing top-level fields', () => {
    expect(
      reportMetrics(
        {
          day: '2026-12-25',
          targets: [
            { name: 'Verified revenue today', actual: 2080, unit: 'USDT', level: 3 },
            { name: 'Confirmed sales today', actual: 1, level: 3 },
          ],
          metrics: { openQuotes: 7, delivered: 0, leadsTotal: 31 },
        },
        '2026-12-25',
      ),
    ).toEqual({
      verifiedRevenue: 2080,
      openQuotes: 7,
      delivered: 0,
      leadsTotal: 31,
      confirmedSales: 1,
    });
  });
  it('never replaces a stale, missing or unverified report with a zero', () => {
    expect(reportMetrics({}, '2026-12-25').verifiedRevenue).toBeNull();
    expect(
      reportMetrics(
        {
          day: '2026-12-24',
          targets: [{ name: 'Verified revenue today', actual: 0, level: 3, unit: 'USDT' }],
        },
        '2026-12-25',
      ).verifiedRevenue,
    ).toBeNull();
    expect(
      reportMetrics(
        {
          day: '2026-12-25',
          targets: [{ name: 'Verified revenue today', actual: 5000, level: 2, unit: 'USDT' }],
        },
        '2026-12-25',
      ).verifiedRevenue,
    ).toBeNull();
  });
});
