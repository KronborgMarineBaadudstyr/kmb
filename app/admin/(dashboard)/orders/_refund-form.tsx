'use client'

import { useMemo, useState } from 'react'
import { useFormStatus } from 'react-dom'

// Refundér valgte varer og evt. fragt på en online-betaling (Swedbank Pay). Beløbet her er kun en visning —
// serveren beregner det igen ud fra ordrens egne priser og tjekker mod det, Swedbank har tilbage at refundere.
export type RefundLine = { index: number; name: string; sku: string; price: number; remaining: number; refunded: number }

const kr = (n: number) => n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr'

function Submit({ amount, disabled }: { amount: number; disabled: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={disabled || pending}
      onClick={e => { if (!confirm(`Refundér ${kr(amount)} til kunden? Pengene sendes tilbage via Swedbank Pay og kan ikke trækkes igen.`)) e.preventDefault() }}
      className="w-full px-3 py-1.5 text-sm rounded-md font-medium bg-red-600 text-white hover:bg-red-700 disabled:opacity-40">
      {pending ? 'Refunderer…' : amount > 0 ? `Refundér ${kr(amount)}` : 'Vælg varer at refundere'}
    </button>
  )
}

export function RefundForm({ orderId, orderNumber, lines, shipping, shippingRefunded, action }: {
  orderId: string; orderNumber: string; lines: RefundLine[]; shipping: number; shippingRefunded: boolean
  action: (formData: FormData) => Promise<void>
}) {
  const [qty, setQty]   = useState<Record<number, number>>({})
  const [ship, setShip] = useState(false)
  const amount = useMemo(() =>
    Math.round((lines.reduce((s, l) => s + (qty[l.index] ?? 0) * l.price, 0) + (ship ? shipping : 0)) * 100) / 100,
  [qty, ship, lines, shipping])
  const refundable = lines.some(l => l.remaining > 0) || (shipping > 0 && !shippingRefunded)

  if (!refundable) return <p className="text-xs text-gray-500">Alt på ordren er refunderet.</p>

  return (
    <form action={action} className="space-y-2 text-xs">
      <input type="hidden" name="id" value={orderId} />
      <input type="hidden" name="order_number" value={orderNumber} />
      <div className="flex justify-between text-gray-500">
        <button type="button" className="text-blue-600 hover:underline"
          onClick={() => { setQty(Object.fromEntries(lines.map(l => [l.index, l.remaining]))); setShip(shipping > 0 && !shippingRefunded) }}>
          Vælg alt
        </button>
        <button type="button" className="text-gray-500 hover:underline" onClick={() => { setQty({}); setShip(false) }}>Nulstil</button>
      </div>
      <table className="w-full">
        <tbody>
          {lines.map(l => (
            <tr key={l.index} className="border-b border-gray-50 last:border-0">
              <td className="py-1 pr-2 text-gray-800">
                {l.name}
                {l.refunded > 0 && <span className="block text-[11px] text-gray-400">{l.refunded} refunderet</span>}
              </td>
              <td className="py-1 w-16">
                <input type="number" name={`qty_${l.index}`} min={0} max={l.remaining} step={1}
                  value={qty[l.index] ?? 0} disabled={l.remaining === 0}
                  onChange={e => setQty(q => ({ ...q, [l.index]: Math.min(l.remaining, Math.max(0, Math.floor(Number(e.target.value) || 0))) }))}
                  className="w-full px-1.5 py-0.5 border border-gray-300 rounded tabular-nums disabled:bg-gray-50" />
              </td>
              <td className="py-1 pl-1 text-gray-400 whitespace-nowrap">/ {l.remaining}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shipping > 0 && (
        <label className={`flex items-center gap-2 ${shippingRefunded ? 'text-gray-400' : 'text-gray-700'}`}>
          <input type="checkbox" name="shipping" checked={ship} disabled={shippingRefunded} onChange={e => setShip(e.target.checked)} />
          Fragt ({kr(shipping)}){shippingRefunded && ' — allerede refunderet'}
        </label>
      )}
      <label className="flex items-center gap-2 text-gray-700">
        <input type="checkbox" name="restock" defaultChecked />
        Læg varerne tilbage på eget lager
      </label>
      <input name="reason" maxLength={200} placeholder="Årsag (fx returneret, fortrydelse, defekt)"
        className="w-full px-2 py-1 border border-gray-300 rounded-md" />
      <Submit amount={amount} disabled={amount <= 0} />
    </form>
  )
}
