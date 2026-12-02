import { createServiceClient } from '@/lib/supabase/server'
import { todayDk } from '@/lib/shop/offers'

// Mængderabat og sæt (pakketilbud) i shoppen.
//   • Mængderabat: kampagne type 'bundle_qty' — køber kunden mindst N stk. af samme vare, falder stykprisen
//     (procent, kronebeløb pr. stk. eller fast stykpris)
//   • Sæt: kampagne type 'bundle_kit' (Prissætning) eller bundle fra Bundler & Kampagner (record_type 'bundle'):
//     alle sættets varer købt sammen → samlet sætpris (kit_price) eller procent af summen
// Regler (Forbrugerombudsmandens retningslinjer 2022, pkt. 8–9): "Spar"-beløb i forhold til enkeltpriserne må kun
// vises, når enkeltpriserne har gjaldt i mindst 30 dage — ellers vises kun sæt-/mængdeprisen (se claimAllowed).
// Rabatten beregnes altid på serveren (lib/shop/cart-pricing.ts) og lægges ind i stykpriserne på ordrelinjerne.

export type QtyDeal = {
  kind: 'qty'; id: string; name: string; productIds: string[]
  minQty: number; discount_type: string; discount_value: number; end_date: string | null
}
export type KitDeal = {
  kind: 'kit'; id: string; name: string; productIds: string[]
  kitPrice: number | null; discountPct: number | null; end_date: string | null
}
export type Deal = QtyDeal | KitDeal

export type CartLine = {
  key: string                 // kurvens linje-id (produktId eller produktId__variantId)
  productId: string; variantId: string | null
  qty: number; unit: number   // stykpris før mængde-/sætrabat (normalpris eller gældende tilbud)
}
export type PricedLine = CartLine & {
  normalUnit: number          // stykprisen før rabatten
  deal: { id: string; name: string; kind: 'qty' | 'kit' } | null
}
export type AppliedDeal = { id: string; name: string; kind: 'qty' | 'kit'; times: number; saving: number }

const round2 = (n: number) => Math.round(n * 100) / 100

export function qtyUnitPrice(d: Pick<QtyDeal, 'discount_type' | 'discount_value'>, unit: number): number | null {
  const v = Number(d.discount_value)
  if (!(v > 0) || !(unit > 0)) return null
  const p = d.discount_type === 'percentage' ? (v < 100 ? unit * (1 - v / 100) : null)
    : d.discount_type === 'fixed_amount' ? (v < unit ? unit - v : null)
    : d.discount_type === 'fixed_price' ? (v < unit ? v : null) : null
  return p == null ? null : round2(p)
}

// Ren funktion: læg sæt- og mængderabatter ind i kurven. Sæt først (et sæt bruger én af hver vare; linjer deles,
// så sættets enheder får rabatten og resten ikke), derefter mængderabat på de resterende enheder pr. vare.
// En enhed får aldrig både sæt- og mængderabat.
export function applyDeals(lines: CartLine[], deals: Deal[]): { lines: PricedLine[]; applied: AppliedDeal[] } {
  // Arbejdslinjer: ét element pr. (kurvlinje, prisgruppe)
  let work: PricedLine[] = lines.map(l => ({ ...l, normalUnit: l.unit, deal: null }))
  const applied: AppliedDeal[] = []
  const free = (pid: string) => work.filter(w => w.productId === pid && !w.deal).reduce((s, w) => s + w.qty, 0)

  // Tag n enheder af en vare ud af de ledige linjer og giv dem en ny stykpris
  function take(pid: string, n: number, unitFor: (w: PricedLine) => number, deal: PricedLine['deal']) {
    let left = n
    const next: PricedLine[] = []
    for (const w of work) {
      if (left > 0 && w.productId === pid && !w.deal) {
        const k = Math.min(left, w.qty); left -= k
        next.push({ ...w, key: `${w.key}#${deal!.id.slice(0, 8)}`, qty: k, unit: unitFor(w), deal })
        if (w.qty - k > 0) next.push({ ...w, qty: w.qty - k })
      } else next.push(w)
    }
    work = next
  }

  for (const d of deals.filter((x): x is KitDeal => x.kind === 'kit')) {
    const members = [...new Set(d.productIds)]
    if (members.length < 2) continue
    const sets = Math.min(...members.map(free))
    if (!(sets > 0)) continue
    // Stykpris pr. vare i sættet = første ledige linjes pris
    const unitOf = new Map(members.map(pid => [pid, work.find(w => w.productId === pid && !w.deal)!.unit]))
    const sum = round2(members.reduce((s, pid) => s + unitOf.get(pid)!, 0))
    const kit = d.kitPrice != null && d.kitPrice > 0 ? d.kitPrice : d.discountPct != null && d.discountPct > 0 && d.discountPct < 100 ? round2(sum * (1 - d.discountPct / 100)) : null
    if (kit == null || !(kit < sum)) continue
    // Fordel rabatten i øre efter pris, resten på sidste vare — så stykpriserne summer præcis til sætprisen
    const discOre = Math.round((sum - kit) * 100)
    let usedOre = 0
    const share = new Map<string, number>()
    members.forEach((pid, i) => {
      const s = i === members.length - 1 ? discOre - usedOre : Math.floor(discOre * unitOf.get(pid)! / sum)
      usedOre += s; share.set(pid, s / 100)
    })
    const tag = { id: d.id, name: d.name, kind: 'kit' as const }
    for (const pid of members) take(pid, sets, w => round2(w.unit - share.get(pid)!), tag)
    applied.push({ id: d.id, name: d.name, kind: 'kit', times: sets, saving: round2((sum - kit) * sets) })
  }

  for (const d of deals.filter((x): x is QtyDeal => x.kind === 'qty')) {
    for (const pid of [...new Set(d.productIds)]) {
      const n = free(pid)
      if (!(d.minQty > 0) || n < d.minQty) continue
      const before = work.filter(w => w.productId === pid && !w.deal).reduce((s, w) => s + w.unit * w.qty, 0)
      const tag = { id: d.id, name: d.name, kind: 'qty' as const }
      if (work.some(w => w.productId === pid && !w.deal && qtyUnitPrice(d, w.unit) == null)) continue
      take(pid, n, w => qtyUnitPrice(d, w.unit)!, tag)
      const after = work.filter(w => w.productId === pid && w.deal?.id === d.id).reduce((s, w) => s + w.unit * w.qty, 0)
      const prev = applied.find(a => a.id === d.id)
      if (prev) { prev.times += 1; prev.saving = round2(prev.saving + before - after) }
      else applied.push({ id: d.id, name: d.name, kind: 'qty', times: 1, saving: round2(before - after) })
    }
  }

  // Saml igen linjer uden rabat, der blev delt (samme kurvlinje, samme pris)
  const merged: PricedLine[] = []
  for (const w of work) {
    const m = merged.find(x => x.key === w.key && !x.deal && !w.deal && x.unit === w.unit)
    if (m) m.qty += w.qty; else merged.push({ ...w })
  }
  return { lines: merged, applied }
}

// ── Indlæsning ──

type CampRow = {
  id: string; name: string; type: string | null; record_type: string | null
  discount_type: string | null; discount_value: number | null; discount_pct: number | null
  bundle_qty: number | null; kit_price: number | null
  start_date: string | null; end_date: string | null; starts_at: string | null; ends_at: string | null
  status: string | null; is_active: boolean | null
}
const SELECT = 'id, name, type, record_type, discount_type, discount_value, discount_pct, bundle_qty, kit_price, start_date, end_date, starts_at, ends_at, status, is_active'

function isLive(c: CampRow, today: string): boolean {
  const start = c.start_date ?? c.starts_at?.slice(0, 10) ?? null
  const end = c.end_date ?? c.ends_at?.slice(0, 10) ?? null
  if (start && start > today) return false
  if (end && end < today) return false
  if (c.record_type === 'bundle') return c.is_active !== false
  return c.status === 'active'
}

function toDeal(c: CampRow, productIds: string[]): Deal | null {
  const end = c.end_date ?? c.ends_at?.slice(0, 10) ?? null
  if (c.type === 'bundle_qty') {
    const v = Number(c.discount_value ?? c.discount_pct)
    if (!(Number(c.bundle_qty) > 1) || !(v > 0) || !c.discount_type) return null
    return { kind: 'qty', id: c.id, name: c.name, productIds, minQty: Number(c.bundle_qty), discount_type: c.discount_type, discount_value: v, end_date: end }
  }
  if (c.type === 'bundle_kit' || c.record_type === 'bundle') {
    const pct = c.discount_type === 'percentage' || c.record_type === 'bundle' ? Number(c.discount_pct ?? c.discount_value) : NaN
    const kit = Number(c.kit_price)
    if (!(kit > 0) && !(pct > 0)) return null
    return { kind: 'kit', id: c.id, name: c.name, productIds, kitPrice: kit > 0 ? kit : null, discountPct: pct > 0 ? pct : null, end_date: end }
  }
  return null
}

// Gældende mængde- og sætkampagner, der omfatter mindst én af varerne. Sæt får alle deres varer med.
export async function getDeals(productIds: string[], now = new Date()): Promise<Deal[]> {
  if (!productIds.length) return []
  const supabase = createServiceClient()
  const today = todayDk(now)
  const { data, error } = await supabase.from('campaign_products')
    .select(`campaign_id, product_id, campaigns!inner ( ${SELECT} )`)
    .in('product_id', productIds)
  if (error) { console.error('deals:', error.message); return [] }
  const camps = new Map<string, CampRow>()
  for (const r of (data ?? []) as unknown as { campaigns: CampRow | null }[]) {
    const c = r.campaigns
    if (c && (c.type === 'bundle_qty' || c.type === 'bundle_kit' || c.record_type === 'bundle') && isLive(c, today)) camps.set(c.id, c)
  }
  if (!camps.size) return []
  const { data: members, error: mErr } = await supabase.from('campaign_products')
    .select('campaign_id, product_id').in('campaign_id', [...camps.keys()])
  if (mErr) { console.error('deals/members:', mErr.message); return [] }
  const byCamp = new Map<string, string[]>()
  for (const m of (members ?? []) as { campaign_id: string; product_id: string }[])
    byCamp.set(m.campaign_id, [...(byCamp.get(m.campaign_id) ?? []), m.product_id])
  return [...camps.values()].map(c => toDeal(c, byCamp.get(c.id) ?? [])).filter((d): d is Deal => !!d)
}

// Må "Spar"/"normalt X kr" vises? Kun hvis hver vares nuværende pris har gjaldt mindst 30 dage (pkt. 8.1 og 9.1).
export async function claimAllowed(productIds: string[], now = new Date()): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>()
  if (!productIds.length) return out
  const { data, error } = await createServiceClient().from('price_history')
    .select('product_id, variant_id, new_value, changed_at')
    .in('product_id', productIds).eq('field', 'sales_price')
    .order('changed_at', { ascending: true }).limit(5000)
  if (error) return out
  const limit = now.getTime() - 30 * 86_400_000
  for (const pid of productIds) {
    const rows = (data ?? []).filter(r => r.product_id === pid && r.variant_id == null)
    let last: number | null = null, prev: number | null = null
    for (const r of rows) { const v = Number(r.new_value); if (v !== prev) { last = Date.parse(r.changed_at); prev = v } }
    out.set(pid, last != null && last <= limit)
  }
  return out
}
