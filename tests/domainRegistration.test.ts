import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { initialRegistration, registrationPayload, toggleEvent } from '../src/lib/domainRegistration';
import { parseDomainIntegrationInput } from '../server/requestValidation/domains';
import { DomainRegistrationForm } from '../src/components/views/DomainRegistrationForm';
import { errorMessage } from '../src/lib/errorMessage';

it('rejects incomplete forms, blank secrets and empty permission sets', () => {
  const valid = { ...initialRegistration(), name: 'Shop', source_id: 'shop', secret: randomUUID() };
  for (const key of ['name', 'source_id', 'secret'])
    expect(registrationPayload({ ...valid, [key]: ' ' })).toBeNull();
  expect(registrationPayload({ ...valid, permitted_event_types: [] })).toBeNull();
});

it('preserves event changes and sends a payload accepted by the server validator', () => {
  const form = {
    ...initialRegistration(),
    name: ' Shop ',
    source_id: ' shop ',
    secret: randomUUID(),
    active: false,
  };
  const changed = toggleEvent(toggleEvent(form, 'lead.created'), 'refund.created');
  expect(form.permitted_event_types).toContain('lead.created');
  expect(changed.permitted_event_types).not.toContain('lead.created');
  expect(changed.permitted_event_types).toContain('refund.created');
  const payload = registrationPayload(changed);
  expect(payload).toMatchObject({ name: 'Shop', source_id: 'shop', active: false });
  expect(parseDomainIntegrationInput(payload).ok).toBe(true);
  expect(initialRegistration().secret).toBe('');
});

it('disables registration while the registry is unavailable', () => {
  const html = renderToStaticMarkup(
    createElement(DomainRegistrationForm, { disabled: true, onCreated: vi.fn(), onNotify: vi.fn() }),
  );
  expect(html).toMatch(/<fieldset[^>]*disabled/);
  expect(html).toMatch(/<button[^>]*type="submit"[^>]*disabled/);
  expect(html).toContain('aria-pressed="true"');
});

it('renders only string messages from provider errors', () => {
  expect(errorMessage(new Error('Offline'))).toBe('Offline');
  expect(errorMessage({ message: 'Unavailable' })).toBe('Unavailable');
  for (const cause of [{ message: {} }, { message: '  ' }, null, undefined, 42])
    expect(errorMessage(cause, 'Retry')).toBe('Retry');
});
