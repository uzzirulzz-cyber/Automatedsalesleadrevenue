import type { DomainEventType } from '../types';
export function initialRegistration() {
  return {
    source_id: '',
    name: '',
    business_identity: '',
    secret: '',
    active: true,
    permitted_event_types: [
      'lead.created',
      'enquiry.created',
      'order.created',
      'payment.completed',
    ] as DomainEventType[],
  };
}
type Registration = ReturnType<typeof initialRegistration>;
export function toggleEvent(form: Registration, event: DomainEventType) {
  const types = form.permitted_event_types;
  return {
    ...form,
    permitted_event_types: types.includes(event) ? types.filter((t) => t !== event) : [...types, event],
  };
}
export function registrationPayload(form: Registration) {
  const source_id = form.source_id.trim();
  const name = form.name.trim();
  const secret = form.secret.trim();
  if (!source_id || !name || !secret || !form.permitted_event_types.length) return null;
  return { ...form, source_id, name, secret, business_identity: form.business_identity.trim() || undefined };
}
