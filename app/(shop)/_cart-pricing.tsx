'use client'

import { useEffect, useState } from 'react'
import type { CartItem } from './_cart'

// Sæt- og mængderabat i kurv og kasse — beregnes på serveren (POST /api/shop/cart/price, lib/shop/cart-pricing.ts),
// samme beregning som ordren får. Kurven gemmer stadig stykprisen før rabat.
export type AppliedDeal = { id: string; name: string; kind: 'qty' | 'kit'; times: number; saving: number; claim: boolean }

export function useCartDeals(items: CartItem[], total: number) {
  const [applied, setApplied] = useState<AppliedDeal[]>([])
  const key = items.map(i => `${i.id}:${i.qty}`).join('|')

  useEffect(() => {
    if (!items.length) { setApplied([]); return }
    const ctrl = new AbortController()
    const t = setTimeout(() => {
      fetch('/api/shop/cart/price', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
        body: JSON.stringify({ items: items.map(i => ({ id: i.id, qty: i.qty })) }),
      }).then(r => r.ok ? r.json() : null).then(j => setApplied(j?.applied ?? [])).catch(() => {})
    }, 200)
    return () => { clearTimeout(t); ctrl.abort() }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  const discount = Math.round(applied.reduce((s, a) => s + a.saving, 0) * 100) / 100
  return { applied, discount, net: Math.round((total - discount) * 100) / 100 }
}

export function DealRows({ applied, fmt }: { applied: AppliedDeal[]; fmt: (n: number) => string }) {
  return (
    <>
      {applied.map(a => (
        <div key={a.id} className="ls-cart-summary-row ls-cart-deal">
          <span>{a.kind === 'kit' ? 'Sætpris' : 'Mængderabat'}: {a.name}{a.kind === 'kit' && a.times > 1 ? ` (${a.times} sæt)` : ''}</span>
          <span>−{fmt(a.saving)}</span>
        </div>
      ))}
    </>
  )
}
