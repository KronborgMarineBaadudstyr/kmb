import { createServiceClient } from '@/lib/supabase/server'
import Link from 'next/link'
import type { Metadata } from 'next'
import { Fragment, Suspense, cache } from 'react'
import { AddToCartBtn } from './_add-to-cart'
import { VariantPicker } from './_variant-picker'
import { WishlistBtn } from './_wishlist-btn'
import { ProductCard } from '../../_product-card'
import { AdminEdit } from './_admin-edit'
import { getCurrentAdmin } from '@/lib/admin-auth'
import { getCategoryTree, slugify } from '@/lib/shop/categories'
import { getAttrOrder } from '@/lib/shop/variant-order'
import { sortVariantsByAttributes } from '@/lib/variant-attributes'
import { splitOutlet, attrLabel, soleVariant } from '@/lib/shop/variant-pricing'
import { getPriceSeries } from '@/lib/shop/price-history'
import { getOffers, offerKey, type OfferEntity } from '@/lib/shop/offers'
import { PriceChart } from './_price-chart'
import { ProductDeals, type KitView, type QtyView } from './_deals'
import { getDeals, claimAllowed, qtyUnitPrice } from '@/lib/shop/deals'
import { priceCart } from '@/lib/shop/cart-pricing'

export const dynamic = 'force-dynamic'

function formatDescription(text: string): string {
  return text
    .replace(/\\n/g, '\n')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\\·/g, '·')
    .replace(/\n/g, '<br>')
}

// cache(): metadata og siden deler ét opslag i stedet for to
const getProduct = cache(async (id: string) => {
  const { data } = await createServiceClient()
    .from('products')
    .select(`
      id, name, description, short_description, categories, brand, status,
      sales_price, internal_sku, ean, manufacturer_sku, original_number, original_number_source,
      weight, length, width, height,
      product_images ( url, is_primary, position ),
      product_suppliers (
        supplier_sku, purchase_price, recommended_sales_price, is_active,
        suppliers ( name )
      )
    `)
    .eq('id', id)
    .maybeSingle()
  return data
})

type Variant = {
  id: string
  internal_variant_sku: string
  attributes: { name: string; value: string }[]
  sales_price: number | null
  own_stock_quantity: number
  own_stock_reserved: number
  supplier_name?: string | null   // leverandørens navn for varianten — bruges til valget, når egenskaberne ikke skelner
}

async function getVariants(id: string): Promise<Variant[]> {
  const supabase = createServiceClient()
  const { data } = await supabase
    .from('product_variants')
    .select('id, internal_variant_sku, attributes, sales_price, own_stock_quantity, own_stock_reserved')
    .eq('product_id', id)
    .eq('status', 'active')
    .order('internal_variant_sku')
  // Egenskaber som [{name, value}] — ældre rækker kan have {navn: værdi} eller null
  const toAttrs = (a: unknown): Variant['attributes'] =>
    Array.isArray(a) ? a.filter(x => x?.name && x?.value)
    : a && typeof a === 'object' ? Object.entries(a as Record<string, unknown>).filter(([, val]) => val != null && val !== '').map(([name, val]) => ({ name, value: String(val) }))
    : []
  const variants = ((data ?? []) as Variant[]).map(v => ({ ...v, attributes: toAttrs(v.attributes) }))
  if (variants.length < 2) return variants
  // Leverandørnavne pr. variant (foretrukne leverandør først)
  const { data: sup } = await supabase
    .from('product_suppliers')
    .select('variant_id, supplier_product_name, priority')
    .in('variant_id', variants.map(v => v.id))
    .order('priority', { ascending: true })
  const names = new Map<string, string>()
  for (const r of (sup ?? []) as { variant_id: string; supplier_product_name: string | null }[]) {
    if (r.supplier_product_name && !names.has(r.variant_id)) names.set(r.variant_id, r.supplier_product_name)
  }
  return variants.map(v => ({ ...v, supplier_name: names.get(v.id) ?? null }))
}

export async function generateMetadata({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ variant?: string }> }): Promise<Metadata> {
  const [{ id }, { variant }] = await Promise.all([params, searchParams])
  const p = await getProduct(id)
  if (!p) return { title: 'Produkt' }
  if (variant) {
    const v = (await getVariants(id)).find(x => x.id === variant)
    if (v) return { title: `${p.name} ${attrLabel(v.attributes)} (Outlet)`.trim() }
  }
  return { title: p.name }
}

// "Flere i …" streames ind efter selve produktet, så siden ikke venter på det
// Prisudvikling (streames ind, så siden ikke venter på historikken)
async function PriceHistory({ productId, variantId, current }: { productId: string; variantId: string | null; current: number | null }) {
  const series = await getPriceSeries(productId, variantId, current)
  return series ? <PriceChart series={series} /> : null
}

// Sæt og mængderabat (streames ind). Sætpriserne beregnes med samme funktion som kurven og ordren.
async function DealsForProduct({ productId, unit, onOffer }: { productId: string; unit: number | null; onOffer: boolean }) {
  const deals = await getDeals([productId])
  if (!deals.length) return null
  const allowed = await claimAllowed([productId])
  const kr = (n: number) => n.toLocaleString('da-DK', { maximumFractionDigits: 2 }) + ' kr.'
  const qty: QtyView[] = []
  const kits: KitView[] = []
  for (const d of deals) {
    if (d.kind === 'qty') {
      if (!unit) continue
      const u = qtyUnitPrice(d, unit)
      if (u == null) continue
      const label = d.discount_type === 'percentage' ? `${d.discount_value} % rabat` : `spar ${kr(Math.round((unit - u) * 100) / 100)} pr. stk.`
      qty.push({ id: d.id, name: d.name, minQty: d.minQty, unit: u, normal: unit, label, claim: !!allowed.get(productId) && !onOffer, end_date: d.end_date })
    } else {
      const members = [...new Set(d.productIds)]
      const r = await priceCart(members.map(id => ({ id, qty: 1 })))
      if (!r.ok || r.unavailable.length || !r.applied.some(a => a.id === d.id)) continue
      const sum = Math.round(members.reduce((s, id) => s + (r.base[id] ?? 0), 0) * 100) / 100
      kits.push({
        id: d.id, name: d.name, end_date: d.end_date, kitPrice: r.subtotal, sum,
        claim: r.applied.find(a => a.id === d.id)!.claim,
        members: members.map(id => {
          const l = r.lines.find(x => x.item_id === id)!
          return { id, name: l.name, price: r.base[id], image: l.image, sku: l.sku, current: id === productId }
        }),
      })
    }
  }
  return <ProductDeals kits={kits} qty={qty} />
}

async function RelatedProducts({ id, category }: { id: string; category: string }) {
  const { data } = await createServiceClient()
    .from('products')
    .select('id, name, categories, sales_price, brand, product_images(url, is_primary)')
    .contains('categories', [category])
    .not('status', 'in', '(archived,rejected)')
    .neq('id', id)
    .limit(8)

  const related = (data ?? []) as {
    id: string; name: string; categories: string[];
    sales_price: number | null; brand: string | null;
    product_images: { url: string; is_primary: boolean }[]
  }[]
  if (related.length === 0) return null

  return (
    <>
      <div className="ls-section-header" style={{ marginTop: 48 }}>
        <h2>Flere i {category}</h2>
        <Link href={`/kategorier/${slugify(category)}`} className="ls-btn">Se alle</Link>
      </div>
      <div className="ls-prodgrid ls-prodgrid--related">
        {related.map(r => <ProductCard key={r.id} product={r as any} />)}
      </div>
    </>
  )
}

export default async function ProductPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ variant?: string }> }) {
  const [{ id }, { variant: variantParam }] = await Promise.all([params, searchParams])

  // Produkt, varianter, admin-tjek og variant-rækkefølgen (Sortiment → Variant-egenskaber) hentes samtidig
  const [p, rawVariants, admin, attrOrder, tree] = await Promise.all([getProduct(id), getVariants(id), getCurrentAdmin(), getAttrOrder(), getCategoryTree()])
  const variants = sortVariantsByAttributes(rawVariants, attrOrder)

  if (!p) {
    return (
      <div className="ls-empty" style={{ paddingTop: 80 }}>
        <div className="ls-empty-icon">🔍</div>
        <h3>Produkt ikke fundet</h3>
        <p><Link href="/">← Tilbage til forsiden</Link></p>
      </div>
    )
  }

  const images = ((p.product_images ?? []) as { url: string; is_primary: boolean; position: number }[])
    .sort((a, b) => (b.is_primary ? 1 : 0) - (a.is_primary ? 1 : 0) || a.position - b.position)

  const primaryImage = images[0]?.url
  const cats = (p.categories as string[] | null) ?? []
  const firstCat = cats[0]
  // Brødkrumme: kategori → underkategori (hvis produktets næste kategori er en underkategori af den første)
  const treeCat = tree.find(c => c.name.toLowerCase() === firstCat?.toLowerCase())
  const subCat = treeCat?.subcategories.find(s => cats.slice(1).some(c => c.toLowerCase() === s.name.toLowerCase()))


  function fmtPrice(n: number) {
    return n.toLocaleString('da-DK', { minimumFractionDigits: 0, maximumFractionDigits: 2 }) + ' kr'
  }
  const fmtDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('da-DK', { day: 'numeric', month: 'long', year: 'numeric' })

  const specs: [string, string][] = []
  if (p.ean)              specs.push(['EAN', p.ean])
  // Producentens originale varenummer — aldrig leverandørens (kunden skal kunne genkende varen fra producentens katalog)
  const originalNo = p.manufacturer_sku || (p.original_number_source === 'manufacturer_sku' ? p.original_number : null)
  if (originalNo)         specs.push(['Producentens varenr.', originalNo])
  if (p.internal_sku)     specs.push(['Varenr.', p.internal_sku])
  if (p.weight)           specs.push(['Vægt', `${p.weight} kg`])
  if (p.length)           specs.push(['Længde', `${p.length} cm`])
  if (p.width)            specs.push(['Bredde', `${p.width} cm`])
  if (p.height)           specs.push(['Højde', `${p.height} cm`])

  // Varianter med afvigende pris er outlet-varer (lib/shop/variant-pricing.ts). ?variant=<id> på en af dem viser den som et selvstændigt produkt
  const { reference, regular, outlet } = splitOutlet(variants, p.sales_price ?? null)
  const outletVariant = variantParam ? outlet.find(v => v.id === variantParam) ?? null : null
  // Kun én aktiv variant: intet at vælge — sælges som almindelig vare med variantens pris (kurvlinje produktId__variantId)
  const sole = outletVariant ? null : soleVariant(variants)
  const hasVariants = !outletVariant && !sole && (regular.length > 0 || outlet.length > 0)
  const title = outletVariant ? `${p.name} ${attrLabel(outletVariant.attributes)}`.trim() : p.name
  const shownPrice = outletVariant ? outletVariant.sales_price
    : sole ? (sole.sales_price ?? p.sales_price ?? null)
    : (hasVariants ? null : (p.sales_price ?? reference))
  // Prisudviklingen følger den pris kunden ser: outlet-varianten, produktets egen pris, ellers en variant med normalprisen
  const historyFor: { variantId: string | null; current: number | null } =
    outletVariant ? { variantId: outletVariant.id, current: outletVariant.sales_price }
    : sole?.sales_price != null ? { variantId: sole.id, current: sole.sales_price }
    : p.sales_price != null || !hasVariants ? { variantId: null, current: p.sales_price ?? null }
    : { variantId: regular.find(v => v.sales_price === reference)?.id ?? regular[0]?.id ?? null, current: reference }

  // Tilbud der opfylder reglerne for prismarkedsføring: varen selv / outlet-varianten, eller hver almindelig variant
  const offerEntities: OfferEntity[] = hasVariants
    ? regular.map(v => ({ productId: p.id, variantId: v.id, normal: v.sales_price ?? p.sales_price ?? null, ownPrice: v.sales_price != null }))
    : sole ? [{ productId: p.id, variantId: sole.id, normal: shownPrice ?? null, ownPrice: sole.sales_price != null }]
    : [{ productId: p.id, variantId: outletVariant?.id ?? null, normal: shownPrice ?? null }]
  const offers = await getOffers(offerEntities)
  const offer = hasVariants ? null : offers.get(offerKey(offerEntities[0])) ?? null
  const variantOffers = Object.fromEntries(offerEntities.flatMap(e => {
    const o = offers.get(offerKey(e)); return o && e.variantId ? [[e.variantId, { price: o.price, before: o.before }]] : []
  }))
  const variantOfferList = hasVariants ? [...offers.values()] : []
  const variantOfferEnd = variantOfferList.map(o => o.end_date).filter((d): d is string => !!d).sort()[0] ?? null
  const variantClearance = variantOfferList.length > 0 && variantOfferList.every(o => o.clearance)
  const sellPrice = offer?.price ?? shownPrice

  return (
    <>
      <nav className="ls-breadcrumb">
        <Link href="/">Hjem</Link>
        <span>/</span>
        {firstCat && (
          <>
            <Link href={`/kategorier/${slugify(firstCat)}`}>{firstCat}</Link>
            <span>/</span>
            {treeCat && subCat && (
              <>
                <Link href={`/kategorier/${treeCat.slug}/${subCat.slug}`}>{subCat.name}</Link>
                <span>/</span>
              </>
            )}
          </>
        )}
        <span style={{ color: 'var(--ink)' }}>{title}</span>
      </nav>

      <div className="ls-pdp">
        {/* Left: image */}
        <div className="ls-pdp-images">
          {primaryImage ? (
            <img src={primaryImage} alt={p.name}
              style={{ width: '100%', height: '100%', objectFit: 'contain', padding: 24 }} />
          ) : (
            <span className="placeholder">⚓</span>
          )}
        </div>

        {/* Right: info */}
        <div className="ls-pdp-info">
          {p.brand && <div className="ls-pdp-brand">{p.brand}</div>}
          <h1 className="ls-pdp-name">{title}{outletVariant && <span className="ls-outlet-tag ls-outlet-tag--lg">Outlet</span>}</h1>
          {outletVariant && (
            <p className="ls-outlet-note">
              Udgave til særpris · <Link href={`/produkt/${p.id}`}>Se {p.name} i alle udgaver →</Link>
            </p>
          )}

          {!hasVariants && offer && (
            <div className="ls-offer-box">
              <span className="ls-offer-tag">{offer.clearance ? 'Restsalg' : 'Tilbud'}</span>
              <div className="ls-pdp-price">
                <span><span className="sr-only">Tilbudspris </span>{fmtPrice(offer.price)}</span>
                <del className="ls-price-before"><span className="sr-only">Førpris </span>{fmtPrice(offer.before)}</del>
              </div>
              <div className="ls-offer-meta">Spar <strong>{fmtPrice(offer.save)}</strong> · {offer.clearance || !offer.end_date ? 'Udgået vare — så længe lager haves' : `Tilbud t.o.m. ${fmtDate(offer.end_date)}`} · Førpris er den laveste pris de 30 dage før tilbuddet</div>
            </div>
          )}
          {hasVariants && variantOfferList.length > 0 && (
            <div className="ls-offer-box">
              <span className="ls-offer-tag">Tilbud</span>
              <div className="ls-offer-meta">Udvalgte udgaver er på {variantClearance ? 'restsalg så længe lager haves' : variantOfferEnd ? `tilbud t.o.m. ${fmtDate(variantOfferEnd)}` : 'tilbud'} — vælg udgave for at se prisen. Førpris er den laveste pris de 30 dage før tilbuddet</div>
            </div>
          )}
          {!hasVariants && !offer && (
            shownPrice
              ? <div className="ls-pdp-price">{fmtPrice(shownPrice)}</div>
              : <div className="ls-pdp-price" style={{ fontSize: 16, color: 'var(--ink-3)' }}>Kontakt for pris</div>
          )}

          {p.short_description && (
            <div className="ls-pdp-desc"
              dangerouslySetInnerHTML={{ __html: formatDescription(p.short_description) }} />
          )}

          {/* Variant picker — replaces simple add-to-cart when variants exist */}
          {hasVariants
            ? <VariantPicker
                variants={regular}
                outlet={outlet}
                productId={p.id}
                productName={p.name}
                basePrice={reference}
                image={primaryImage}
                attrOrder={attrOrder}
                offers={variantOffers}
              />
            : <AddToCartBtn
                product={{
                  id:    outletVariant ? `${p.id}__${outletVariant.id}` : sole ? `${p.id}__${sole.id}` : p.id,   // produktId__variantId → ordren får variantens pris
                  name:  outletVariant ? `${title} (Outlet)` : sole && attrLabel(sole.attributes) ? `${p.name} (${attrLabel(sole.attributes, '').replace(/ \/ /g, ', ')})` : p.name,
                  price: sellPrice ?? 0, image: primaryImage,
                }}
              />
          }

          <Suspense fallback={null}>
            <DealsForProduct productId={p.id} unit={sellPrice ?? reference ?? null} onOffer={!!offer || Object.keys(variantOffers).length > 0} />
          </Suspense>

          <WishlistBtn name={title} price={sellPrice} image={primaryImage} />

          {p.description && (
            <div className="ls-pdp-desc" style={{ marginTop: 8 }}
              dangerouslySetInnerHTML={{ __html: formatDescription(p.description) }} />
          )}

          {specs.length > 0 && (
            <div className="ls-pdp-meta">
              <dl style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '4px 16px', margin: 0 }}>
                {specs.map(([k, v]) => (
                  <Fragment key={k}>
                    <dt style={{ fontWeight: 600, color: 'var(--ink)', fontSize: 'var(--fs-small)', whiteSpace: 'nowrap' }}>{k}</dt>
                    <dd style={{ margin: 0, fontSize: 'var(--fs-small)', color: 'var(--ink-2)' }}>{v}</dd>
                  </Fragment>
                ))}
              </dl>
            </div>
          )}

          {(historyFor.current ?? 0) > 0 && (
            <Suspense fallback={null}>
              <PriceHistory productId={p.id} variantId={historyFor.variantId} current={historyFor.current} />
            </Suspense>
          )}
        </div>
      </div>

      {firstCat && (
        <Suspense fallback={null}>
          <RelatedProducts id={p.id} category={firstCat} />
        </Suspense>
      )}

      <div style={{ height: 48 }} />

      {/* Kategoriforslagene hentes først, når admin åbner panelet */}
      {admin && (
        <AdminEdit product={{
          id: p.id, name: p.name, brand: p.brand ?? null, sales_price: p.sales_price ?? null,
          status: p.status, categories: cats, short_description: p.short_description ?? null, description: p.description ?? null,
        }} />
      )}
    </>
  )
}
