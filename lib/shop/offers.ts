import { createServiceClient } from '@/lib/supabase/server'
import { currentStore } from '@/lib/shop/store-context'

// Tilbud i shoppen — efter prismærkningsbekendtgørelsen § 9 a og Forbrugerombudsmandens retningslinjer for
// prismarkedsføring (2022, punkt 3–4):
//   • Førpris = laveste pris i de 30 dage før tilbuddet starter (også tidligere tilbudspriser i perioden)
//   • Normalprisen skal have gjaldt i mindst 30 sammenhængende dage lige før tilbuddet (et tidligere tilbud afbryder)
//   • Tilbuddet må højst vare halvdelen af den periode, normalprisen har gjaldt. Over 10 dage kun med tydelig
//     slutdato — shoppen viser altid "Tilbud t.o.m. <dato>", så kampagner SKAL have en slutdato
//   • Tilbudsprisen skal være lavere end førprisen
// Opfylder et tilbud ikke reglerne, vises og bruges det ikke (admin ser hvorfor på /admin/tilbud).
// Restsalg (pkt. 4.5): en udgået vare — ingen aktiv leverandør, kun eget lager tilbage — må være nedsat, indtil den er
// udsolgt (ingen tidsgrænse og ingen slutdato krævet). Der må ikke tilføres nye varer; tilbuddet forsvinder, når
// det ledige egne lager er 0. Førprisen og 30-dagesreglen for normalprisen gælder stadig.
// Kilde: kampagner af typen 'individual' med status 'active' og start-/slutdato (campaigns + campaign_products).
// Butikkernes egne kampagner (campaigns.store_id, migration 092) er restsalg af butikkens eget lager: de gælder kun
// i butikkens udgave af shoppen (lib/shop/store-context.ts), kun mens butikken har ledigt lager, og uden slutdato.
// Førprisen og 30-dagesreglen gælder også her. En ordre med butikkens pris går altid til butikken.

const DAY = 86_400_000

export type CampaignDiscount = {
  discount_type: 'percentage' | 'fixed_price' | 'fixed_amount' | string
  discount_value: number | null
  override: number | null            // campaign_products.sale_price — bruges kun ved fast pris (ellers er det kun Prissætnings forhåndsvisning)
}

export type CampaignRef = CampaignDiscount & {
  campaign_id: string
  name:        string
  status:      string
  start_date:  string                // YYYY-MM-DD (dansk dato)
  end_date:    string | null
  store_id:    string | null         // null = LoveSailing.dk; ellers butikkens egen restsalgskampagne
}

export type ShopOffer = {
  price:      number                 // tilbudspris
  before:     number                 // førpris (laveste pris de 30 dage før start)
  save:       number
  clearance:  boolean                // restsalg: "så længe lager haves" i stedet for slutdato
  end_date:   string | null
  start_date: string
  campaign:   string
  store_id?:   string                // butikkens egen pris — kun når varen sælges fra den butik
  store_free?: number                // butikkens ledige lager (prisen gælder højst for så mange stk.)
  fallback?:   ShopOffer | null      // tilbuddet uden butikkens pris (når kunden vil have flere, end butikken har)
}

export type OfferCheck = {
  ok:          boolean
  reasons:     string[]
  price:       number | null
  before:      number | null
  normalSince: string | null         // fra hvornår normalprisen har gjaldt uafbrudt
  normalDays:  number
  maxDays:     number                // længste tilladte tilbudsperiode
  days:        number                // tilbuddets længde
}

export type HistoryRow = { new_value: number | string | null; changed_at: string }

// Dagens dato i Danmark (kampagnedatoer er danske kalenderdatoer)
export function todayDk(now = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Copenhagen' }).format(now)
}
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`)
const round2 = (n: number) => Math.round(n * 100) / 100

// Tilbudsprisen ud fra kampagnens rabat og varens AKTUELLE normalpris. Fast pris gælder kun varer uden
// varianter — ellers ville alle varianter få samme pris. Ved fast pris kan hver vare have sin egen (override).
export function offerPrice(d: CampaignDiscount, normal: number, isVariant: boolean): number | null {
  if (!(normal > 0)) return null
  const v = Number(d.discount_value)
  if (d.discount_type === 'fixed_price') {
    const fixed = d.override != null && d.override > 0 ? d.override : v
    return !isVariant && fixed > 0 ? round2(fixed) : null
  }
  if (!(v > 0)) return null
  if (d.discount_type === 'percentage') return v < 100 ? round2(normal * (1 - v / 100)) : null
  if (d.discount_type === 'fixed_amount') return v < normal ? round2(normal - v) : null
  return null
}

// Ren funktion (testbar): opfylder tilbuddet reglerne, og hvad er førprisen?
export function evaluateOffer(input: {
  campaign:  CampaignRef
  normal:    number                  // varens nuværende normalpris
  isVariant: boolean
  history:   HistoryRow[]            // salgsprisens historik for varen (price_history, sorteret efter tid)
  earlier:   { start_date: string; end_date: string | null; price: number | null }[]   // varens andre tilbud
  clearance?: boolean                // restsalg (udgået vare med eget lager) — ingen tidsgrænse
}): OfferCheck {
  const { campaign: c, normal, history } = input
  const reasons: string[] = []
  const price = offerPrice(c, normal, input.isVariant)
  if (price == null) reasons.push(input.isVariant && c.discount_type === 'fixed_price'
    ? 'Fast tilbudspris kan ikke bruges på varer med varianter — brug procent eller kronebeløb'
    : 'Rabatten giver ingen gyldig tilbudspris')
  if (!c.end_date && !input.clearance) reasons.push('Kampagnen mangler en slutdato (shoppen skal vise "Tilbud t.o.m. …") — kun restsalg af udgåede varer må køre uden')

  const start = dayMs(c.start_date)
  const days = c.end_date ? Math.round((dayMs(c.end_date) - start) / DAY) + 1 : 0

  // Normalprisens tidslinje
  const pts = history
    .map(r => ({ t: Date.parse(r.changed_at), v: r.new_value == null ? null : Number(r.new_value) }))
    .filter((p): p is { t: number; v: number } => p.v != null && p.v > 0)
  const priceAt = (t: number) => { let v: number | null = null; for (const p of pts) if (p.t <= t) v = p.v; return v }
  // Sidste reelle prisændring før start
  let lastChange: number | null = null
  for (let i = 0; i < pts.length; i++) {
    if (pts[i].t >= start) break
    if (i === 0 || pts[i].v !== pts[i - 1].v) lastChange = pts[i].t
  }
  if (lastChange == null) reasons.push('Ingen prishistorik fra før tilbuddet — normalprisen kan ikke dokumenteres')

  // Et tidligere tilbud afbryder normalprisperioden; dets pris tæller med i førprisen
  const prior = input.earlier.filter(e => dayMs(e.start_date) < start)
  const priorEnd = Math.max(-Infinity, ...prior.map(e => e.end_date ? dayMs(e.end_date) + DAY : Infinity))
  const normalSince = lastChange == null ? null : Math.max(lastChange, priorEnd)
  const normalDays = normalSince == null || !isFinite(normalSince) ? 0 : Math.floor((start - normalSince) / DAY)
  const maxDays = Math.floor(normalDays / 2)

  if (lastChange != null) {
    if (normalDays < 30) reasons.push(`Normalprisen har kun gjaldt i ${Math.max(0, normalDays)} dage før start — mindst 30`)
    else if (days > maxDays && !input.clearance) reasons.push(`Tilbuddet varer ${days} dage — højst ${maxDays} (halvdelen af de ${normalDays} dage normalprisen har gjaldt)`)
  }

  // Førpris: laveste pris i de 30 dage før start — normalprisen og evt. tilbudspriser i perioden
  const from = start - 30 * DAY
  const window: number[] = []
  const atFrom = priceAt(from); if (atFrom != null) window.push(atFrom)
  for (const p of pts) if (p.t > from && p.t < start) window.push(p.v)
  for (const e of prior) {
    const eEnd = e.end_date ? dayMs(e.end_date) + DAY : Infinity
    if (e.price != null && eEnd > from) window.push(e.price)
  }
  const before = window.length ? Math.min(...window) : null
  if (price != null && before != null && !(price < before)) reasons.push(`Tilbudsprisen (${price}) er ikke lavere end førprisen (${before})`)

  return {
    ok: reasons.length === 0, reasons, price, before,
    normalSince: normalSince != null && isFinite(normalSince) ? new Date(normalSince).toISOString() : null,
    normalDays: Math.max(0, normalDays), maxDays, days,
  }
}

// Kampagner (type 'individual') pr. produkt — alle med start-/slutdato, så tidligere tilbud kan tælles med
type CpRow = {
  product_id: string; sale_price: number | null
  campaigns: { id: string; name: string; type: string; discount_type: string; discount_value: number | null
    start_date: string | null; end_date: string | null; status: string; store_id?: string | null } | null
}

export async function campaignsForProducts(productIds: string[]): Promise<Map<string, CampaignRef[]>> {
  const out = new Map<string, CampaignRef[]>()
  if (!productIds.length) return out
  const query = (cols: string) => createServiceClient().from('campaign_products')
    .select(`product_id, sale_price, campaigns!inner ( ${cols} )`)
    .in('product_id', productIds)
    .eq('campaigns.type', 'individual')
  const BASE = 'id, name, type, discount_type, discount_value, start_date, end_date, status'
  let { data, error } = await query(`${BASE}, store_id`)
  if (error) ({ data, error } = await query(BASE))          // før migration 092
  if (error) { console.error('offers/campaigns:', error.message); return out }
  for (const r of (data ?? []) as unknown as CpRow[]) {
    const c = r.campaigns
    if (!c || !c.start_date || c.status === 'draft') continue
    const list = out.get(r.product_id) ?? []
    list.push({
      campaign_id: c.id, name: c.name, status: c.status, start_date: c.start_date, end_date: c.end_date,
      discount_type: c.discount_type, discount_value: c.discount_value, override: r.sale_price,
      store_id: c.store_id ?? null,
    })
    out.set(r.product_id, list)
  }
  return out
}

export type OfferEntity = { productId: string; variantId: string | null; normal: number | null; ownPrice?: boolean }
const key = (e: { productId: string; variantId: string | null }) => `${e.productId}|${e.variantId ?? ''}`

// Gældende tilbud for en række varer (kort, produktside, kasse). Kun tilbud der opfylder reglerne.
// ownPrice: varianten har sin egen salgspris (ellers bruges produktets prishistorik).
// storeId: butikkens udgave af shoppen (standard: den aktuelle forespørgsels butik). Butikkens egne
// restsalgskampagner vinder over LoveSailings tilbud, så længe butikken har varen på ledigt lager.
export async function getOffers(entities: OfferEntity[], now = new Date(), opts: { storeId?: string | null } = {}): Promise<Map<string, ShopOffer>> {
  const result = new Map<string, ShopOffer>()
  const valid = entities.filter(e => (e.normal ?? 0) > 0)
  if (!valid.length) return result
  const storeId = opts.storeId !== undefined ? opts.storeId : (await currentStore())?.id ?? null
  const today = todayDk(now)
  const byProduct = await campaignsForProducts([...new Set(valid.map(e => e.productId))])
  const live = (c: CampaignRef) => c.status === 'active' && c.start_date <= today && (!c.end_date || c.end_date >= today)
  const newest = (list: CampaignRef[]) => list.sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null
  const globalFor = (pid: string) => newest((byProduct.get(pid) ?? []).filter(c => !c.store_id && live(c)))
  const storeFor  = (pid: string) => storeId ? newest((byProduct.get(pid) ?? []).filter(c => c.store_id === storeId && live(c))) : null
  const withOffer = valid.filter(e => globalFor(e.productId) || storeFor(e.productId))
  if (!withOffer.length) return result

  const { data: hist, error } = await createServiceClient().from('price_history')
    .select('product_id, variant_id, new_value, changed_at')
    .in('product_id', [...new Set(withOffer.map(e => e.productId))])
    .eq('field', 'sales_price')
    .order('changed_at', { ascending: true }).order('id', { ascending: true })
    .limit(5000)
  if (error) { console.error('offers/history:', error.message); return result }
  const rows = (hist ?? []) as (HistoryRow & { product_id: string; variant_id: string | null })[]
  const storeEntities = withOffer.filter(e => storeFor(e.productId))
  const [clearance, storeFree] = await Promise.all([
    clearanceStock(withOffer.filter(e => globalFor(e.productId))),
    storeId && storeEntities.length ? storeFreeStock(storeId, storeEntities) : Promise.resolve(new Map<string, number>()),
  ])

  const evaluate = (e: OfferEntity, c: CampaignRef, isClearance: boolean): ShopOffer | null => {
    const histKey = e.variantId && e.ownPrice !== false ? e.variantId : null
    const history = rows.filter(r => r.product_id === e.productId && (r.variant_id ?? null) === histKey)
    // Tidligere tilbud i samme sammenhæng tæller med i førprisen (LoveSailings + butikkens egne)
    const earlier = (byProduct.get(e.productId) ?? [])
      .filter(o => o.campaign_id !== c.campaign_id && (!o.store_id || o.store_id === storeId))
      .map(o => ({ start_date: o.start_date, end_date: o.end_date, price: offerPrice(o, e.normal!, !!e.variantId) }))
    const check = evaluateOffer({ campaign: c, normal: e.normal!, isVariant: !!e.variantId, history, earlier, clearance: isClearance })
    if (!check.ok || check.price == null || check.before == null) return null
    return {
      price: check.price, before: check.before, save: round2(check.before - check.price), clearance: isClearance,
      start_date: c.start_date, end_date: isClearance ? null : c.end_date, campaign: c.name,
    }
  }

  for (const e of withOffer) {
    const g = globalFor(e.productId)
    const global = g ? evaluate(e, g, clearance.has(key(e))) : null
    const sc = storeFor(e.productId)
    const free = storeFree.get(key(e)) ?? 0
    const own = sc && free > 0 ? evaluate(e, sc, true) : null
    const pick = own && (!global || own.price < global.price)
      ? { ...own, store_id: storeId!, store_free: free, fallback: global }
      : global
    if (pick) result.set(key(e), pick)
  }
  return result
}

// Butikkens ledige lager (beholdning − reserveret) for varerne: nøgle produkt|variant → antal
export async function storeFreeStock(storeId: string, entities: { productId: string; variantId: string | null }[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  const { data, error } = await createServiceClient().from('store_stock')
    .select('product_id, variant_id, quantity, reserved')
    .eq('store_id', storeId).in('product_id', [...new Set(entities.map(e => e.productId))])
  if (error) return out
  for (const r of (data ?? []) as { product_id: string; variant_id: string | null; quantity: number; reserved: number }[])
    out.set(key({ productId: r.product_id, variantId: r.variant_id }), Math.max(0, (r.quantity ?? 0) - (r.reserved ?? 0)))
  return out
}

export const offerKey = key

// Restsalg: varer uden nogen aktiv leverandør (alle udgået/inaktive eller ingen) og med ledigt eget lager.
// Returnerer nøglerne (produkt|variant) der kan sælges som restsalg lige nu.
export async function clearanceStock(entities: OfferEntity[]): Promise<Set<string>> {
  const out = new Set<string>()
  if (!entities.length) return out
  const supabase = createServiceClient()
  const pids = [...new Set(entities.map(e => e.productId))]
  const vids = entities.map(e => e.variantId).filter((v): v is string => !!v)
  const [ps, prods, vars] = await Promise.all([
    supabase.from('product_suppliers').select('product_id, item_status, is_active').in('product_id', pids),
    supabase.from('products').select('id, own_stock_quantity, own_stock_reserved').in('id', pids),
    vids.length ? supabase.from('product_variants').select('id, own_stock_quantity, own_stock_reserved').in('id', vids) : Promise.resolve({ data: [] }),
  ])
  if ('error' in ps && ps.error) return out
  const restocks = new Set(((ps.data ?? []) as { product_id: string; item_status: string; is_active: boolean }[])
    .filter(r => r.is_active && r.item_status !== 'discontinued').map(r => r.product_id))
  const free = (r?: { own_stock_quantity: number | null; own_stock_reserved: number | null }) =>
    (r?.own_stock_quantity ?? 0) - (r?.own_stock_reserved ?? 0)
  const pStock = new Map(((prods.data ?? []) as { id: string; own_stock_quantity: number; own_stock_reserved: number }[]).map(r => [r.id, r]))
  const vStock = new Map(((vars.data ?? []) as { id: string; own_stock_quantity: number; own_stock_reserved: number }[]).map(r => [r.id, r]))
  for (const e of entities) {
    if (restocks.has(e.productId)) continue
    const stock = e.variantId ? free(vStock.get(e.variantId)) : free(pStock.get(e.productId))
    if (stock > 0) out.add(key(e))
  }
  return out
}

// Den vare, hvis pris kunden ser på kortet/produktsiden: produktets egen pris, ellers en variant med normalprisen
// (samme valg som prisudviklingen på produktsiden).
export function displayEntity(productId: string, productPrice: number | null,
  regular: { id: string; sales_price: number | null }[], reference: number | null): OfferEntity {
  if (productPrice != null || !regular.length) return { productId, variantId: null, normal: productPrice ?? reference }
  const v = regular.find(x => x.sales_price === reference) ?? regular[0]
  return { productId, variantId: v.id, normal: reference, ownPrice: v.sales_price != null }
}

// ── Admin-overblik (/admin/tilbud): vises tilbuddet i shoppen, og hvis ikke, hvorfor? ──

export type ComplianceRow = {
  product_id: string; name: string; sku: string | null
  normal: number | null; price: number | null; before: number | null
  variants: number                     // 0 = vare uden varianter; ellers antal udgaver vurderet
  ok_count: number                     // udgaver der vises med tilbud
  reasons: string[]                    // unikke grunde til at (nogle) udgaver ikke vises
  normal_days: number; max_days: number
}
export type CampaignCompliance = {
  id: string; name: string; status: string; store_id: string | null; start_date: string | null; end_date: string | null
  discount_type: string; discount_value: number | null; days: number
  state: 'kladde' | 'kommende' | 'aktiv' | 'afsluttet'
  rows: ComplianceRow[]
}

export async function campaignCompliance(now = new Date()): Promise<CampaignCompliance[]> {
  const supabase = createServiceClient()
  const today = todayDk(now)
  const since = todayDk(new Date(now.getTime() - 30 * DAY))
  const query = (extra: string) => supabase.from('campaigns')
    .select(`id, name, status, type, discount_type, discount_value, start_date, end_date${extra}, campaign_products ( product_id, sale_price )`)
    .eq('type', 'individual')
    .or(`end_date.is.null,end_date.gte.${since}`)
    .order('start_date', { ascending: false, nullsFirst: true })
  let { data: camps, error } = await query(', store_id')
  if (error) ({ data: camps, error } = await query(''))      // før migration 092
  if (error) throw new Error(`Kunne ikke læse kampagner: ${error.message}`)
  type C = { id: string; name: string; status: string; discount_type: string; discount_value: number | null
    start_date: string | null; end_date: string | null; store_id?: string | null
    campaign_products: { product_id: string; sale_price: number | null }[] }
  const list = (camps ?? []) as unknown as C[]
  const pids = [...new Set(list.flatMap(c => c.campaign_products.map(cp => cp.product_id)))]
  if (!pids.length) return list.map(c => shell(c, today, []))

  const [prodRes, varRes, histRes, byProduct] = await Promise.all([
    supabase.from('products').select('id, name, internal_sku, sales_price').in('id', pids),
    supabase.from('product_variants').select('id, product_id, sales_price').in('product_id', pids).eq('status', 'active'),
    supabase.from('price_history').select('product_id, variant_id, new_value, changed_at')
      .in('product_id', pids).eq('field', 'sales_price')
      .order('changed_at', { ascending: true }).order('id', { ascending: true }).limit(20000),
    campaignsForProducts(pids),
  ])
  type P = { id: string; name: string; internal_sku: string | null; sales_price: number | null }
  type V = { id: string; product_id: string; sales_price: number | null }
  const prods = new Map(((prodRes.data ?? []) as P[]).map(p => [p.id, p]))
  const vars = new Map<string, V[]>()
  for (const v of (varRes.data ?? []) as V[]) vars.set(v.product_id, [...(vars.get(v.product_id) ?? []), v])
  const hist = (histRes.data ?? []) as (HistoryRow & { product_id: string; variant_id: string | null })[]

  // Restsalg pr. vare/udgave (udgået hos alle leverandører + ledigt eget lager)
  const clearAll = await clearanceStock(pids.flatMap((pid): OfferEntity[] => {
    const vs = vars.get(pid) ?? []
    return vs.length ? vs.map(v => ({ productId: pid, variantId: v.id, normal: null })) : [{ productId: pid, variantId: null, normal: null }]
  }))

  return list.map(c => {
    const rows: ComplianceRow[] = []
    for (const cp of c.campaign_products) {
      const p = prods.get(cp.product_id)
      if (!p) continue
      const ref: CampaignRef = {
        campaign_id: c.id, name: c.name, status: c.status, start_date: c.start_date ?? today, end_date: c.end_date,
        discount_type: c.discount_type, discount_value: c.discount_value, override: cp.sale_price,
        store_id: c.store_id ?? null,
      }
      const vs = vars.get(p.id) ?? []
      const targets = vs.length
        ? vs.map(v => ({ variantId: v.id as string | null, normal: v.sales_price ?? p.sales_price, own: v.sales_price != null }))
        : [{ variantId: null as string | null, normal: p.sales_price, own: false }]
      const reasons = new Set<string>()
      let ok = 0, first: OfferCheck | null = null
      for (const t of targets) {
        if (!(Number(t.normal) > 0)) { reasons.add('Varen har ingen salgspris'); continue }
        const hk = t.variantId && t.own ? t.variantId : null
        const earlier = (byProduct.get(p.id) ?? [])
          .filter(o => o.campaign_id !== c.id && (!o.store_id || o.store_id === (c.store_id ?? null)))
          .map(o => ({ start_date: o.start_date, end_date: o.end_date, price: offerPrice(o, t.normal!, !!t.variantId) }))
        // Butikkens egen kampagne er altid restsalg af butikkens lager (vises kun mens butikken har varen)
        const isClear = !!c.store_id || clearAll.has(key({ productId: p.id, variantId: t.variantId }))
        if (c.store_id) reasons.add('Butikkens restsalg — vises kun i butikkens udgave af shoppen, mens butikken har varen på lager')
        else if (isClear) reasons.add('Restsalg (udgået vare med eget lager) — må køre til udsolgt')
        const chk = evaluateOffer({ campaign: ref, normal: t.normal!, isVariant: !!t.variantId, earlier, clearance: isClear,
          history: hist.filter(h => h.product_id === p.id && (h.variant_id ?? null) === hk) })
        first ??= chk
        if (chk.ok) ok++
        chk.reasons.forEach(r => reasons.add(r))
      }
      if (!c.start_date) reasons.add('Kampagnen mangler en startdato')
      if (c.status === 'draft') reasons.add('Kampagnen er en kladde (status skal være aktiv)')
      rows.push({
        product_id: p.id, name: p.name, sku: p.internal_sku, normal: p.sales_price ?? targets[0]?.normal ?? null,
        price: first?.price ?? null, before: first?.before ?? null, variants: vs.length,
        ok_count: c.start_date && c.status !== 'draft' ? ok : 0, reasons: [...reasons],
        normal_days: first?.normalDays ?? 0, max_days: first?.maxDays ?? 0,
      })
    }
    return shell(c, today, rows)
  })
}

function shell(c: { id: string; name: string; status: string; discount_type: string; discount_value: number | null
  start_date: string | null; end_date: string | null; store_id?: string | null }, today: string, rows: ComplianceRow[]): CampaignCompliance {
  const days = c.start_date && c.end_date ? Math.round((dayMs(c.end_date) - dayMs(c.start_date)) / DAY) + 1 : 0
  const state: CampaignCompliance['state'] = c.status === 'draft' ? 'kladde'
    : c.start_date && c.start_date > today ? 'kommende'
    : c.status === 'ended' || (c.end_date && c.end_date < today) ? 'afsluttet' : 'aktiv'
  return { id: c.id, name: c.name, status: c.status, store_id: c.store_id ?? null, start_date: c.start_date, end_date: c.end_date,
    discount_type: c.discount_type, discount_value: c.discount_value, days, state, rows }
}
