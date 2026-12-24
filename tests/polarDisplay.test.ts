import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PolarOrders } from '../src/components/PolarOrders';
import { formatPolarCents } from '../src/lib/polarAmount';
it('shows the actual order currency', () => {
  const html = renderToStaticMarkup(
    createElement(PolarOrders, {
      orders: [
        {
          id: 'order-1',
          amount: 123456,
          currency: 'eur',
          status: 'paid',
          productId: null,
          customerEmail: null,
          createdAt: '',
          source: 'api.polar.sh/v1/orders',
        },
      ],
    }),
  );
  expect(html).toContain('EUR 1,234.56');
  expect(html).not.toContain('$');
});
it('distinguishes zero, custom pricing and incomplete provider amounts', () => {
  expect(formatPolarCents(0, 'USD')).toBe('USD 0.00');
  expect(formatPolarCents(null, 'USD')).toBe('Custom');
  expect(formatPolarCents(NaN, 'USD')).toBe('Unavailable');
  expect(formatPolarCents(250, '')).toBe('Unavailable');
});
