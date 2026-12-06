import { createServiceClient } from '@/lib/supabase/server'
import type { OrderedEntry } from '@/lib/purchasing'

// Plukliste og pakkesedler (udskrives på A4 fra /admin/udskriv).
//
// Plukliste: varerne fra de valgte ordrer samlet pr. vare (samme vare på flere ordrer = én linje med fordeling),
// sorteret efter kategori og navn (butikken har ingen fast hyldeplacering). Pr. vare: hvor meget der er reserveret
// på eget lager, hvad der er bestilt hos leverandør, og hvad der hverken er på lager eller bestilt.
// Pakkeseddel: én side pr. ordre til at lægge i pakken — butik, kunde, varer og antal, returinfo. Varer der hverken
// er reserveret eller bestilt, markeres "Eftersendes" (kan slås til/fra pr. linje på skærmen før udskrift).
// Bestilt-men-ikke-reserveret markeres ikke: når leverandøren leverer en kundeordre, opdateres reserved_qty ikke,
// så vi ved ikke, om varen er kommet.

export type PrintLine = {
  cart_id?: string; product_id?: string; variant_id?: string | null
  sku?: string; name?: string; image?: string | null
  qty?: number; price?: number; line_total?: number
  reserved_qty?: number; refunded_qty?: number; ordered?: OrderedEntry[]
}
export type PrintCustomer = { name?: string; email?: string; phone?: string; address?: string; postcode?: string; city?: string }
export type PrintOrder = {
  id: string; order_number: string | null; ordered_at: string; status: string
  shipping_method: string; payment_method: string | null; payment_status: string
  customer_info: PrintCustomer | null; email: string | null; customer_note: string | null
  line_items: PrintLine[]; order_total: number; shipping_total: number | null; stock_state: string | null
}
export type ProductInfo = { category: string | null; ean: string | null }

export const OPEN_TO_PACK = ['pending', 'processing'] as const   // ikke 'ready' — den er allerede pakket

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Produkt/variant fra linjen — ældre linjer har kun cart_id ("pid", "pid__vid", evt. "#…" efter sæt-/mængderabat)
export function lineIds(l: PrintLine): { pid: string | null; vid: string | null } {
  const [base] = String(l.cart_id ?? '').split('#')
  const [cp, cv] = base.split('__')
  const pid = l.product_id && UUID.test(l.product_id) ? l.product_id : UUID.test(cp ?? '') ? cp : null
  const vid = l.variant_id && UUID.test(l.variant_id) ? l.variant_id : UUID.test(cv ?? '') ? cv : null
  return { pid, vid }
}

const orderedTotal = (l: PrintLine) => (Array.isArray(l.ordered) ? l.ordered : []).reduce((s, e) => s + (Number(e.qty) || 0), 0)

// Antal der skal pakkes (refunderet trukket fra) og hvordan det er dækket
export function lineCoverage(l: PrintLine, tracked: boolean) {
  const qty = Math.max(0, (Number(l.qty) || 0) - (Number(l.refunded_qty) || 0))
  if (!tracked) return { qty, reserved: null as number | null, ordered: 0, missing: 0 }
  const reserved = Math.min(qty, Number(l.reserved_qty) || 0)
  const ordered  = Math.min(qty - reserved, orderedTotal(l))
  return { qty, reserved, ordered, missing: Math.max(0, qty - reserved - ordered) }
}
// Lageret følges kun for ordrer, der har reserveret (webshop-ordrer efter migration 057)
export const isTracked = (o: Pick<PrintOrder, 'stock_state'>) => o.stock_state === 'reserved' || o.stock_state === 'deducted'

export type PickItem = {
  key: string; name: string; sku: string; ean: string | null; image: string | null; category: string | null
  qty: number; reserved: number | null; ordered: { supplier: string; qty: number; at: string }[]; missing: number
  orders: { order_number: string; qty: number; pickup: boolean }[]
}

// Ren funktion: samler ordrernes linjer pr. vare og sorterer efter kategori → navn (uden kategori sidst)
export function buildPickList(orders: PrintOrder[], products: Map<string, ProductInfo>, variants: Map<string, { ean: string | null }>): PickItem[] {
  const items = new Map<string, PickItem>()
  for (const o of orders) {
    const tracked = isTracked(o)
    for (const l of o.line_items ?? []) {
      const cov = lineCoverage(l, tracked)
      if (cov.qty === 0) continue
      const { pid, vid } = lineIds(l)
      const key = pid ? `${pid}__${vid ?? ''}` : `sku:${l.sku ?? l.name ?? ''}`
      const p = pid ? products.get(pid) : undefined
      const it = items.get(key) ?? {
        key, name: l.name ?? '(ukendt vare)', sku: l.sku ?? '', image: l.image ?? null,
        ean: (vid ? variants.get(vid)?.ean : null) ?? p?.ean ?? null, category: p?.category ?? null,
        qty: 0, reserved: tracked ? 0 : null, ordered: [], missing: 0, orders: [],
      }
      it.qty += cov.qty
      if (cov.reserved != null) it.reserved = (it.reserved ?? 0) + cov.reserved
      it.missing += cov.missing
      for (const e of Array.isArray(l.ordered) ? l.ordered : []) it.ordered.push({ supplier: e.supplier_name, qty: Number(e.qty) || 0, at: e.at })
      const on = o.order_number ?? o.id.slice(0, 8)
      const prev = it.orders.find(x => x.order_number === on)
      if (prev) prev.qty += cov.qty
      else it.orders.push({ order_number: on, qty: cov.qty, pickup: o.shipping_method === 'pickup' })
      items.set(key, it)
    }
  }
  return [...items.values()].sort((a, b) =>
    (a.category ? 0 : 1) - (b.category ? 0 : 1)
    || (a.category ?? '').localeCompare(b.category ?? '', 'da')
    || a.name.localeCompare(b.name, 'da', { numeric: true }))
}

export type SlipLine = { name: string; sku: string; qty: number; price: number | null; line_total: number | null; backorder: boolean }
// Ren funktion: pakkesedlens linjer
export function slipLines(o: PrintOrder): SlipLine[] {
  const tracked = isTracked(o)
  return (o.line_items ?? []).map(l => {
    const cov = lineCoverage(l, tracked)
    const refunded = Number(l.refunded_qty) || 0
    return {
      name: l.name ?? '(ukendt vare)', sku: l.sku ?? '', qty: cov.qty,
      price: l.price != null ? Number(l.price) : null,
      line_total: l.line_total != null ? Math.round(Number(l.line_total) * (cov.qty / Math.max(1, cov.qty + refunded)) * 100) / 100 : null,
      backorder: cov.missing > 0,
    }
  }).filter(l => l.qty > 0)
}

const COLS = 'id, order_number, ordered_at, status, shipping_method, payment_method, payment_status, customer_info, email, customer_note, line_items, order_total, shipping_total, stock_state'

// Henter ordrerne (de valgte id'er, ellers alle åbne der skal pakkes) + produktinfo til pluklisten
export async function loadPrintData(ids: string[] | null) {
  const supabase = createServiceClient()
  let q = supabase.from('orders').select(COLS).order('ordered_at', { ascending: true }).limit(200)
  q = ids ? q.in('id', ids.filter(id => UUID.test(id)).slice(0, 200))
          : q.in('status', [...OPEN_TO_PACK]).neq('source', 'pos')
  const { data, error } = await q
  if (error) return { orders: [] as PrintOrder[], products: new Map<string, ProductInfo>(), variants: new Map<string, { ean: string | null }>(), error: error.message }
  const orders = ((data ?? []) as unknown as PrintOrder[]).map(o => ({ ...o, line_items: Array.isArray(o.line_items) ? o.line_items : [] }))

  const pids = new Set<string>(), vids = new Set<string>()
  for (const o of orders) for (const l of o.line_items) { const { pid, vid } = lineIds(l); if (pid) pids.add(pid); if (vid) vids.add(vid) }
  const products = new Map<string, ProductInfo>()
  const variants = new Map<string, { ean: string | null }>()
  const chunk = <T,>(a: T[]) => Array.from({ length: Math.ceil(a.length / 200) }, (_, i) => a.slice(i * 200, i * 200 + 200))
  for (const part of chunk([...pids])) {
    const { data: ps } = await supabase.from('products').select('id, categories, ean').in('id', part)
    for (const p of ps ?? []) products.set(p.id, { category: Array.isArray(p.categories) && p.categories[0] ? String(p.categories[0]) : null, ean: p.ean ?? null })
  }
  for (const part of chunk([...vids])) {
    const { data: vs } = await supabase.from('product_variants').select('id, ean').in('id', part)
    for (const v of vs ?? []) variants.set(v.id, { ean: v.ean ?? null })
  }
  return { orders, products, variants, error: null as string | null }
}
