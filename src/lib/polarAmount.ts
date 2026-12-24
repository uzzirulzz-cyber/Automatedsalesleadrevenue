// The panel receives cents. Preserve the provider currency for every price and order.
export function formatPolarCents(cents: number | null, currency: string): string {
  if (cents === null) return 'Custom';
  if (!Number.isFinite(cents) || !/^[a-z]{3}$/i.test(currency)) return 'Unavailable';
  return (
    currency.toUpperCase() +
    ' ' +
    (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}
