'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useCart, fmtPrice } from '../../_cart'

// Sæt og mængderabat på produktsiden (data fra lib/shop/deals.ts via page.tsx). "Spar"/"normalt" vises kun,
// når enkeltpriserne har gjaldt i 30 dage (claim) — ellers kun sæt-/mængdeprisen.
export type KitView = {
  id: string; name: string; end_date: string | null
  members: { id: string; name: string; price: number; image: string | null; sku: string; current: boolean }[]
  kitPrice: number; sum: number; claim: boolean
}
export type QtyView = { id: string; name: string; minQty: number; unit: number; normal: number; label: string; claim: boolean; end_date: string | null }

const dato = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('da-DK', { day: 'numeric', month: 'long' })

export function ProductDeals({ kits, qty }: { kits: KitView[]; qty: QtyView[] }) {
  const { add } = useCart()
  const [added, setAdded] = useState<string | null>(null)
  if (!kits.length && !qty.length) return null

  return (
    <div className="ls-deals">
      {qty.map(q => (
        <div key={q.id} className="ls-deal">
          <span className="ls-offer-tag">Mængderabat</span>
          <p>
            Køb <strong>{q.minQty} stk. eller flere</strong>: {fmtPrice(q.unit)} pr. stk.
            {q.claim && <> ({q.label} — normalt {fmtPrice(q.normal)})</>}
            {q.end_date && <> · t.o.m. {dato(q.end_date)}</>}
          </p>
        </div>
      ))}
      {kits.map(k => (
        <div key={k.id} className="ls-deal">
          <span className="ls-offer-tag">Sæt</span>
          <h3 className="ls-deal-title">{k.name}</h3>
          <ul className="ls-deal-members">
            {k.members.map(m => (
              <li key={m.id}>
                {m.current ? <span>{m.name}</span> : <Link href={`/produkt/${m.id}`}>{m.name}</Link>}
                <span className="ls-deal-member-price">{fmtPrice(m.price)}</span>
              </li>
            ))}
          </ul>
          <div className="ls-deal-total">
            <span>Samlet sætpris <strong>{fmtPrice(k.kitPrice)}</strong></span>
            {k.claim && <span>Normalt {fmtPrice(k.sum)} · Spar {fmtPrice(Math.round((k.sum - k.kitPrice) * 100) / 100)}</span>}
            {k.end_date && <span>Tilbud t.o.m. {dato(k.end_date)}</span>}
          </div>
          <button className="ls-btn" onClick={() => {
            for (const m of k.members) add({ id: m.id, name: m.name, price: m.price, image: m.image ?? undefined, sku: m.sku })
            setAdded(k.id); setTimeout(() => setAdded(null), 1800)
          }}>
            {added === k.id ? '✓ Sættet er lagt i kurven' : 'Læg sættet i kurven'}
          </button>
          <p className="ls-deal-note">Sætprisen trækkes automatisk i kurven, når alle varerne er i den.</p>
        </div>
      ))}
    </div>
  )
}
