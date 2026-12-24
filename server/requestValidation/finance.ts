// server/requestValidation/finance.ts — wallet + trade request validation
// extracted verbatim from the former server/requestValidation.ts monolith.
import type { TradeRequest, WalletTransactionRequest, RequestValidation } from './types.ts';
import {
  TRADE_SYMBOLS,
  isBoundedString,
  isFiniteNumberBetween,
  isMemberOf,
  invalid,
  isRecord,
  valid,
} from './types.ts';

export function parseWalletTransaction(input: unknown): RequestValidation<WalletTransactionRequest> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  if (input.kind !== 'deposit' && input.kind !== 'withdraw' && input.kind !== 'transfer') {
    return invalid('Invalid transaction type.');
  }
  if (!isFiniteNumberBetween(input.amount, 0.01, 1_000_000_000)) {
    return invalid('Amount must be at least 0.01 and no greater than 1,000,000,000.');
  }
  const destination = input.destination === undefined ? 'Primary Account' : input.destination;
  if (!isBoundedString(destination, 120, false)) {
    return invalid('Destination must be a non-empty string of at most 120 characters.');
  }
  return valid({ kind: input.kind, amount: input.amount, destination: destination.trim() });
}

export function parseTrade(input: unknown): RequestValidation<TradeRequest> {
  if (!isRecord(input)) return invalid('Request body must be a JSON object.');
  const side = input.side;
  const symbol = input.symbol;
  if (side !== 'buy' && side !== 'sell') {
    return invalid('Trade side must be buy or sell.');
  }
  if (!isMemberOf(symbol, TRADE_SYMBOLS)) {
    return invalid('Invalid trade asset symbol.');
  }
  if (!isFiniteNumberBetween(input.quantity, Number.MIN_VALUE, 1_000_000_000)) {
    return invalid('Quantity must be a finite positive number.');
  }
  if (!isFiniteNumberBetween(input.unitPrice, Number.MIN_VALUE, 1_000_000_000)) {
    return invalid('Unit price must be a finite positive number.');
  }
  if (input.quantity * input.unitPrice > 1_000_000_000_000) {
    return invalid('Trade total exceeds the supported limit.');
  }
  if (Number((input.quantity * input.unitPrice).toFixed(2)) < 0.01) {
    return invalid('Trade total must be at least 0.01.');
  }
  return valid({
    side,
    symbol,
    quantity: input.quantity,
    unitPrice: input.unitPrice,
  });
}
