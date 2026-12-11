import { createServiceClient } from '@/lib/supabase/server'
import { getOffers, offerKey, type OfferEntity } from '@/lib/shop/offers'
import { applyDeals, claimAllowed, getDeals, type AppliedDeal } from '@/lib/shop/deals'

// Kurvens priser beregnet på serveren — bruges af kurven (POST /api/shop/cart/price) og ordren (POST /api/shop/orders),
// så kunden ser præcis det beløb, ordren får. Rækkefølge: normalpris → tilbud (offers.ts) → sæt/mængderabat (deals.ts).

export type CartItemIn = { id: string; qty: number }
export type CartPricedLine = {
  cart_id: string            // kurvlinje-id (+ "#…" når en del af linjen har sæt-/mængderabat)
  item_id: string            // kurvens linje-id uden suffiks
  product_id: string; variant_id: string | null
  sku: string; name: string; image: string | null
  qty: number; price: number; line_total: number
  offer?: { before: number; campaign: string; normal: number; store_id?: string }   // store_id: butikkens egen restsalgspris
  deal?: { id: string; name: string; kind: 'qty' | 'kit'; unit_before: number }
}
export type CartPricing = {
  ok: true
  base: Record<string, number>          // kurvlinje-id → stykpris før sæt-/mængderabat (sammenlignes med kurvens pris)
  unavailable: string[]
  lines: CartPricedLine[]
  applied: (AppliedDeal & { claim: boolean })[]   // claim: må besparelsen vises (enkeltpriser gældende i 30 dage)
  subtotal: number
  lockedStoreId: string | null          // kurven har en butiks egne priser → ordren skal gå til den butik
} | { ok: false; error: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const round2 = (n: number) => Math.round(n * 100) / 100

export function parseCartId(id: string): { productId: string; variantId: string | null } | null {
  const [productId, variantId = null] = id.split('__')
  if (!UUID.test(productId) || (variantId !== null && !UUID.test(variantId))) return null
  return { productId, variantId }
}

// storeId: butikkens udgave af shoppen (standard: den aktuelle forespørgsels butik, lib/shop/store-context.ts)
export async function priceCart(items: CartItemIn[], opts: { storeId?: string | null } = {}): Promise<CartPricing> {
  const parsed = items.map(i => ({ ...i, ...parseCartId(i.id)! }))
  if (items.some(i => !parseCartId(i.id))) return { ok: false, error: 'Ugyldig vare i kurven' }
  const supabase = createServiceClient()
  const productIds = [...new Set(parsed.map(p => p.productId))]
  const variantIds = [...new Set(parsed.map(p => p.variantId).filter((v): v is string => !!v))]

  const [{ data: products, error: pErr }, { data: variants, error: vErr }] = await Promise.all([
    supabase.from('products')
      .select('id, name, internal_sku, sales_price, status, product_images ( url, is_primary, position )')
      .in('id', productIds),
    variantIds.length
      ? supabase.from('product_variants')
          .select('id, product_id, internal_variant_sku, sales_price, status, attributes')
          .in('id', variantIds)
      : Promise.resolve({ data: [] as never[], error: null }),
  ])
  if (pErr || vErr || !products) return { ok: false, error: 'db' }

  type P = { id: string; name: string; internal_sku: string; sales_price: number | null; status: string
             product_images: { url: string; is_primary: boolean; position: number }[] | null }
  type V = { id: string; product_id: string; internal_variant_sku: string; sales_price: number | null
             status: string; attributes: { name: string; value: string }[] | null }
  const pMap = new Map((products as P[]).map(p => [p.id, p]))
  const vMap = new Map(((variants ?? []) as V[]).map(v => [v.id, v]))

  const normalOf = (it: typeof parsed[number]) => {
    const p = pMap.get(it.productId), v = it.variantId ? vMap.get(it.variantId) : null
    return it.variantId ? (v?.sales_price ?? p?.sales_price ?? null) : (p?.sales_price ?? null)
  }
  const entities: OfferEntity[] = parsed.map(it => ({
    productId: it.productId, variantId: it.variantId, normal: normalOf(it),
    ownPrice: it.variantId ? vMap.get(it.variantId)?.sales_price != null : undefined,
  }))
  const [offers, deals] = await Promise.all([getOffers(entities, new Date(), opts), getDeals(productIds)])

  const base: Record<string, number> = {}
  const unavailable: string[] = []
  const info = new Map<string, Omit<CartPricedLine, 'cart_id' | 'qty' | 'price' | 'line_total' | 'deal'>>()
  const cartLines: { key: string; productId: string; variantId: string | null; qty: number; unit: number }[] = []

  parsed.forEach((it, n) => {
    const p = pMap.get(it.productId)
    const v = it.variantId ? vMap.get(it.variantId) : null
    const sellable = p && !['archived', 'rejected'].includes(p.status)
      && (!it.variantId || (v && v.product_id === p.id && v.status === 'active'))
    const normal = normalOf(it)
    let offer = offers.get(offerKey(entities[n])) ?? null
    // Butikkens restsalgspris gælder kun, hvis butikken har nok på lager til hele linjen
    if (offer?.store_id && it.qty > (offer.store_free ?? 0)) offer = offer.fallback ?? null
    const price = offer?.price ?? normal
    if (!p || !sellable || price == null || price <= 0) { unavailable.push(it.id); return }
    base[it.id] = price
    const imgs = p.product_images ?? []
    const attrs = (v?.attributes ?? []).map(a => a.value).filter(Boolean).join(', ')
    info.set(it.id, {
      item_id: it.id, product_id: p.id, variant_id: v?.id ?? null,
      sku: v?.internal_variant_sku ?? p.internal_sku,
      name: attrs ? `${p.name} — ${attrs}` : p.name,
      image: (imgs.find(i => i.is_primary) ?? [...imgs].sort((a, b) => a.position - b.position)[0])?.url ?? null,
      ...(offer && normal != null ? { offer: { before: offer.before, campaign: offer.campaign, normal,
        ...(offer.store_id ? { store_id: offer.store_id } : {}) } } : {}),
    })
    cartLines.push({ key: it.id, productId: p.id, variantId: v?.id ?? null, qty: it.qty, unit: price })
  })

  const { lines: priced, applied } = applyDeals(cartLines, deals)
  const lines: CartPricedLine[] = priced.map(l => {
    const itemId = l.key.split('#')[0]
    return {
      ...info.get(itemId)!, cart_id: l.key, qty: l.qty, price: l.unit,
      line_total: round2(l.unit * l.qty),
      ...(l.deal ? { deal: { ...l.deal, unit_before: l.normalUnit } } : {}),
    }
  })

  // Besparelse må kun vises, når enkeltpriserne har gjaldt i 30 dage (og ingen af varerne er på tilbud)
  const dealPids = (id: string) => [...new Set(lines.filter(l => l.deal?.id === id).map(l => l.product_id))]
  const allowed = await claimAllowed([...new Set(applied.flatMap(a => dealPids(a.id)))])
  const onOffer = new Set(lines.filter(l => l.offer).map(l => l.product_id))
  const appliedOut = applied.map(a => ({ ...a, claim: dealPids(a.id).every(pid => allowed.get(pid) && !onOffer.has(pid)) }))

  return {
    ok: true, base, unavailable, lines, applied: appliedOut,
    subtotal: round2(lines.reduce((s, l) => s + l.line_total, 0)),
    lockedStoreId: lines.find(l => l.offer?.store_id)?.offer?.store_id ?? null,
  }
}
