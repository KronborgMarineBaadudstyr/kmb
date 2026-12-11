'use client'

import Link from 'next/link'
import { useCart } from './_cart'
import { useState } from 'react'

type Product = {
  id: string
  name: string
  brand?: string | null
  sales_price?: number | null
  display_price?: number | null   // normalpris (varianter med afvigende pris er outlet og tæller ikke)
  outlet_count?: number
  offer?: { price: number; before: number; end_date: string | null; clearance?: boolean } | null   // tilbud der opfylder reglerne (lib/shop/offers.ts)
  variant_count?: number
  sole_variant_id?: string | null   // kun én aktiv variant: ingen valg, lægges i kurven direkte
  categories?: string[]
  product_images?: { url: string; is_primary: boolean }[]
  primary_image_url?: string | null
}

const fmt = (n: number) => n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.'

// Som på kronborgmarinebaadudstyr.dk: "249,00 kr." — ved tilbud med førpris (laveste pris de 30 dage før) overstreget foran
function PriceDisplay({ price, before }: { price: number; before?: number }) {
  return (
    <span className="ls-prodcard-price-wrap">
      {before != null && <><del className="ls-price-before"><span className="sr-only">Førpris </span>{fmt(before)}</del>{' '}</>}
      <span className={before != null ? 'ls-price-offer' : undefined}>{before != null && <span className="sr-only">Tilbudspris </span>}{fmt(price)}</span>
    </span>
  )
}

export function ProductCard({ product: p }: { product: Product }) {
  const { add } = useCart()
  const [toasted, setToasted] = useState(false)

  const img = p.primary_image_url
    ?? p.product_images?.find(i => i.is_primary)?.url
    ?? p.product_images?.[0]?.url

  const hasVariants = (p.variant_count ?? 0) > 0 && !p.sole_variant_id
  const offer = p.offer ?? null
  const displayPrice = offer?.price ?? p.display_price ?? p.sales_price

  function handleAdd(e: React.MouseEvent) {
    // Varianter vælges på produktsiden: lad klikket gå videre til kortets link.
    // (preventDefault her blokerede linket, så "Vælg variant" gjorde ingenting.)
    if (hasVariants) return
    e.preventDefault()
    add({
      id:    p.sole_variant_id ? `${p.id}__${p.sole_variant_id}` : p.id,   // produktId__variantId → ordren får variantens pris
      name:  p.name,
      price: displayPrice ?? 0,
      image: img,
      sku:   p.id,
    })
    setToasted(true)
    setTimeout(() => setToasted(false), 1800)
  }

  return (
    <Link href={`/produkt/${p.id}`} className="ls-prodcard">
      <div className="ls-prodcard-thumb">
        {img ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={img} alt={p.name} style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 12 }} />
        ) : (
          <span className="placeholder">⚓</span>
        )}
        {offer
          ? <span className="ls-prodcard-badge">{offer.clearance ? 'Restsalg' : 'Tilbud'}</span>
          : (p.outlet_count ?? 0) > 0 && <span className="ls-prodcard-badge" title="Enkelte udgaver sælges til outlet-pris">Outlet</span>}
      </div>
      <div className="ls-prodcard-body">
        {p.brand && <div className="ls-prodcard-brand">{p.brand}</div>}
        <div className="ls-prodcard-name">{p.name}</div>
        <div className="ls-prodcard-price">
          {displayPrice
            ? <PriceDisplay price={displayPrice} before={offer?.before} />
            : <span className="ls-prodcard-price-unknown">Pris ukendt</span>}
        </div>
        <button
          onClick={handleAdd}
          className={`ls-prodcard-btn${toasted ? ' toasted' : ''}`}
        >
          {toasted ? '✓ Lagt i kurv' : hasVariants ? 'Vælg variant' : 'Tilføj til kurv'}
        </button>
      </div>
    </Link>
  )
}
