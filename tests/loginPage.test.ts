import { it, expect } from 'vitest';
import { loginPage } from '../server/worker/loginPage';
it('renders a self-contained PIN page with escaped state and no caching', async () => {
  const response = loginPage('/?q="a"&x=1', '<invalid>', 401);
  expect(response.status).toBe(401);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('Content-Security-Policy')).toContain("form-action 'self'");
  const html = await response.text();
  expect(html).toContain('&lt;invalid&gt;');
  expect(html).toContain('&quot;a&quot;&amp;x=1');
  expect(html).toContain('prefers-reduced-motion');
  expect(html).not.toContain('<script');
});
