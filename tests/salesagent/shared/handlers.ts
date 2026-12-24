// tests/salesagent/shared/handlers.ts — reassembles the full HANDLERS array from
// the chunk files. ORDER MATTERS: FakeD1.execute picks the FIRST matching handler,
// so the concatenation below must reproduce the original array literal order exactly:
// leadHandlers, then outreachHandlers, then paymentHandlers.
import type { Handler } from './d1.ts';
import { leadHandlers } from './handlersLeads.ts';
import { outreachHandlers } from './handlersOutreach.ts';
import { paymentHandlers } from './handlersPayments.ts';

export const HANDLERS: Array<[RegExp, Handler]> = [...leadHandlers, ...outreachHandlers, ...paymentHandlers];
