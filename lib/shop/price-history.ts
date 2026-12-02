import { createServiceClient } from '@/lib/supabase/server'

// Prisudvikling til produktsiden. Bygger på price_history (migration 058), som logger hver ændring af
// salgsprisen via trigger. Første række pr. produkt/variant (old_value NULL) er udgangspunktet fra da
// logningen startede — før det kender vi ikke prisen.

export type PricePoint = { at: string; price: number }
export const PRICE_WINDOW_DAYS = 90   // kunden kan se 90 dage bagud

export type PriceSeries = {
  points:      PricePoint[]   // trinvis: prisen gælder fra `at` til næste punkt; første = vinduets start, sidste = nu
  since:       string         // kurvens start: for 90 dage siden, eller da logningen begyndte hvis det er senere
  current:     number
  lowest30:    number         // laveste pris de seneste 30 dage (prismærkningsreglerne ved prisnedsættelse)
  lowest:      number         // laveste/højeste i vinduet
  highest:     number
  changes:     number         // antal ændringer i vinduet
}

type Row = { new_value: number | string | null; changed_at: string }

const DAY = 86_400_000

// Ren funktion (testbar): rækker sorteret efter tid → trinvis serie for de seneste `windowDays` dage,
// der starter med prisen der gjaldt ved vinduets start og slutter i dag med den aktuelle pris.
export function buildPriceSeries(rows: Row[], current: number | null, now = new Date(), windowDays = PRICE_WINDOW_DAYS): PriceSeries | null {
  const pts: PricePoint[] = []
  for (const r of rows) {
    const v = r.new_value === null ? null : Number(r.new_value)
    if (v === null || !(v > 0)) continue
    const last = pts[pts.length - 1]
    if (last && last.price === v) continue                      // ingen reel ændring
    if (last && last.at === r.changed_at) { last.price = v; continue }
    pts.push({ at: r.changed_at, price: v })
  }
  const cur = current && current > 0 ? current : pts[pts.length - 1]?.price
  if (!cur) return null
  if (!pts.length) return null                                  // ingen historik endnu
  if (pts[pts.length - 1].price !== cur) pts.push({ at: now.toISOString(), price: cur })  // prisen ændret uden log (fx før 058)

  const t = (p: PricePoint) => new Date(p.at).getTime()
  // Vindue: de seneste windowDays dage — prisen ved vinduets start + ændringerne derefter
  const start = now.getTime() - windowDays * DAY
  const before = pts.filter(p => t(p) <= start)
  const inside = pts.filter(p => t(p) > start)
  const windowed: PricePoint[] = before.length
    ? [{ at: new Date(start).toISOString(), price: before[before.length - 1].price }, ...inside]
    : inside
  const series = [...windowed, { at: now.toISOString(), price: cur }]

  // Laveste pris i de seneste 30 dage: den pris der gjaldt ved periodens start + alle priser i perioden
  const from = now.getTime() - 30 * DAY
  const at30 = [...pts].reverse().find(p => t(p) <= from)?.price
  const lowest30 = Math.min(at30 ?? Infinity, ...pts.filter(p => t(p) > from).map(p => p.price), cur)

  const prices = series.map(p => p.price)
  return {
    points: series,
    since: windowed[0].at,
    current: cur,
    lowest30,
    lowest: Math.min(...prices),
    highest: Math.max(...prices),
    changes: windowed.length - 1,
  }
}

// Prisudviklingen for produktet (variantId = null) eller én variant.
export async function getPriceSeries(productId: string, variantId: string | null, current: number | null): Promise<PriceSeries | null> {
  let q = createServiceClient().from('price_history')
    .select('new_value, changed_at')
    .eq('product_id', productId).eq('field', 'sales_price')
    .order('changed_at', { ascending: true }).order('id', { ascending: true })
    .limit(1000)
  q = variantId ? q.eq('variant_id', variantId) : q.is('variant_id', null)
  const { data, error } = await q
  if (error) { console.error('price_history:', error.message); return null }
  return buildPriceSeries((data ?? []) as Row[], current)
}
