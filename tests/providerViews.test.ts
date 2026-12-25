import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { MetaBusinessPanel } from '../src/components/MetaBusinessPanel';
import { AdsenseGa4View } from '../src/components/views/AdsenseGa4View';
import { AdsenseDomains } from '../src/components/views/AdsenseDomains';
import { useAdsenseGa4 } from '../src/components/views/useAdsenseGa4';

const props = { _state: null, onNotify: vi.fn(), onRefresh: vi.fn() };

it('renders both Meta forms with dispatch disabled before configuration', () => {
  const html = renderToStaticMarkup(createElement(MetaBusinessPanel, {}));
  expect(html).toContain('Conversions API (CAPI) Event Dispatcher');
  expect(html).toContain('WhatsApp Cloud API Live Sender');
  const submits = html.match(/<button[^>]*type="submit"[^>]*>/g) ?? [];
  expect(submits).toHaveLength(2);
  for (const button of submits) expect(button).toContain(' disabled=');
});

it('shows the Google connection prompt without claiming an active account', () => {
  const html = renderToStaticMarkup(createElement(AdsenseGa4View, props));
  expect(html).toContain('Connect Google (AdSense + GA4)');
  expect(html).not.toContain('AdSense and GA4 scopes granted');
  expect(html).toContain('Publisher payments (account level)');
  expect(html).toContain('Choose a publisher to see its payment records.');
});

it('keeps domain submission disabled until the domain and source are supplied', () => {
  function MappingForm({ domain, sourceId }: { domain: string; sourceId: string }) {
    const model = useAdsenseGa4(props);
    return createElement(AdsenseDomains, { ...model, form: { ...model.form, domain, sourceId } });
  }
  for (const [domain, sourceId] of [
    ['', ''],
    ['shop.example', ''],
    ['', 'web'],
    ['shop.example', 'web'],
  ]) {
    const html = renderToStaticMarkup(createElement(MappingForm, { domain, sourceId }));
    const submit = html.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
    expect(submit).toBeDefined();
    expect(submit?.includes(' disabled=')).toBe(!domain || !sourceId);
  }
});
