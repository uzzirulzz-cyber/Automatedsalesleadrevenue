import { Receipt } from 'lucide-react';
import type { PolarOrder } from '../types';
import { formatPolarCents } from '../lib/polarAmount';
export function PolarOrders({ orders }: { orders: readonly PolarOrder[] }) {
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-white">
          <Receipt className="h-3.5 w-3.5 text-violet-400" />
          <span>Verified Orders ({orders.length})</span>
        </div>
        <span className="font-mono-num text-[10.5px] text-slate-400">Source: api.polar.sh/v1/orders</span>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-xl border border-dashed border-sky-400/20 px-4 py-3 text-[11px] text-slate-400">
          0 verified Polar orders confirmed yet.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-sky-400/15 text-slate-400">
                <th className="py-1.5">Order ID</th>
                <th className="py-1.5">Customer</th>
                <th className="py-1.5">Status</th>
                <th className="py-1.5 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sky-400/10">
              {orders.map((ord) => (
                <tr key={ord.id}>
                  <td className="font-mono-num py-2 text-[11px] text-sky-300">{ord.id}</td>
                  <td className="py-2 text-slate-300">{ord.customerEmail || '—'}</td>
                  <td className="py-2 capitalize text-emerald-300">{ord.status}</td>
                  <td className="font-mono-num py-2 text-right font-bold text-white">
                    {formatPolarCents(ord.amount, ord.currency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
