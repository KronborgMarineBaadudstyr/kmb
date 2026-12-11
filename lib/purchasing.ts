import { createServiceClient } from '@/lib/supabase/server'
import { describeAvailability, type Availability } from '@/lib/supplier-availability'

// Indkøbsliste: varer på åbne ordrer, der ikke kunne reserveres på eget lager,
// samlet pr. vare og fordelt på leverandør.
//
// Leverandørvalg pr. vare (kun aktive, ikke udgåede — medmindre der ikke er andre):
//   1) foretrukket leverandør (priority = 1)
//   2) ellers laveste indkøbspris for det, der skal bestilles (pris × max(antal, minimumsordre))
// Kandidater: rækker på varianten → rækker på produktet → for varianter i en variantfamilie:
// det oprindelige produkt med samme EAN (variant_of_product_id = overproduktet).
//
// Bestilt: "Markér som bestilt" skriver en post i line_items[].ordered på hver berørt ordrelinje
// (reference, antal, leverandør, tidspunkt, admin). Det bestilte trækkes fra det manglende antal.
// order_stock_apply bevarer øvrige felter på linjerne, så reservation og bestilling lever side om side.
//
// Tilgængelighed (lib/supplier-availability.ts): restordrer og forventet hjemkomst hos den valgte leverandør vises ved
// varen, og kan en anden aktiv leverandør levere fra lager, nævnes den (valget ændres ikke af sig selv).
//
// Lagerbestillinger (stock_requests, migration 081): admin bestiller varer hjem til eget lager. De lægges sammen med
// kundeordrernes varer (samme vare = samme linje), markeres som bestilt på samme måde (status 'ordered') og
// modtages under "Bestilt" → lagt på eget lager. Uden migrationen vises siden som før.

export type PurchaseLine = {
  key:            string
  product_id:     string
  variant_id:     string | null
  name:           string
  sku:            string
  ean:            string | null
  missing:        number          // mangler til ordrer
  order_qty:      number          // max(mangler, leverandørens minimumsordre)
  orders:         string[]        // ordrenumre
  supplier_sku:   string | null
  purchase_price: number | null
  supplier_stock: number | null
  moq:            number
  reason:         'preferred' | 'cheapest' | 'only' | null
  sources:        { order_id: string; order_number: string | null; index: number; product_id: string; missing: number }[]
  availability:   Availability | null              // restordre / forventet hjemkomst hos den valgte leverandør
  alternatives:   { supplier_name: string; stock: number; purchase_price: number | null }[]   // andre leverandører, der har nok på lager
  stock_qty:      number          // heraf til eget lager (lagerbestillinger)
  stock_sources:  { request_id: string; qty: number; note: string | null; by: string | null }[]
}

export type PurchaseCustomer = { name?: string; email?: string; phone?: string; address?: string; postcode?: string; city?: string }

// Samme bestilling set pr. ordre — så varen kan bestilles med levering direkte til kunden (dropshipping)
export type PurchaseOrder = {
  order_id:        string
  order_number:    string | null
  ordered_at:      string | null
  shipping_method: string | null       // 'delivery' = sendes til kunden, 'pickup' = afhentes i butikken
  customer:        PurchaseCustomer
  note:            string | null
  lines:           { name: string; sku: string; supplier_sku: string | null; qty: number; purchase_price: number | null }[]
}

// Bestillingsoplysninger pr. leverandør (suppliers.ordering, migration 073) — redigeres på Indkøb
export type SupplierOrdering = {
  portal_url?:      string
  customer_number?: string
  order_email?:     string
  order_phone?:     string
  cutoff?:          string
  delivery?:        string
  min_order?:       number
  free_freight?:    number
  notes?:           string
}

export type PurchaseGroup = {
  supplier_id:   string | null
  supplier_name: string
  contact_email: string | null
  contact_name:  string | null
  contact_phone: string | null
  ordering:      SupplierOrdering
  lines:         PurchaseLine[]
  orders:        PurchaseOrder[]   // de samme varer fordelt på ordrer (nyeste først)
  stock:         { name: string; sku: string; supplier_sku: string | null; qty: number; note: string | null; key: string }[]   // til eget lager
  total:         number            // indkøbsværdi ekskl. moms (linjer med kendt pris)
}

export type OrderedEntry = { ref: string; qty: number; supplier_id: string; supplier_name: string; at: string; by: string; supplier_ref?: string }
type Line  = { product_id?: string; variant_id?: string | null; name?: string; sku?: string; qty?: number; reserved_qty?: number; ordered?: OrderedEntry[] }

export const orderedQty = (l: { ordered?: OrderedEntry[] }) =>
  (Array.isArray(l.ordered) ? l.ordered : []).reduce((s, e) => s + (Number(e.qty) || 0), 0)
type PS    = {
  id: string; product_id: string; variant_id: string | null; priority: number; is_active: boolean; item_status: string
  supplier_sku: string; purchase_price: number | null; supplier_stock_quantity: number; moq: number
  in_stock_expected_date: string | null; backorder: string | null
  suppliers: { id: string; name: string; contact_email: string | null } | null
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function chunks<T>(arr: T[], n = 200): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

function choose(cands: PS[], missing: number): { ps: PS; reason: PurchaseLine['reason'] } | null {
  const usable = cands.filter(c => c.is_active && c.item_status !== 'discontinued' && c.suppliers)
  const pool   = usable.length ? usable : cands.filter(c => c.suppliers)
  if (pool.length === 0) return null
  if (pool.length === 1) return { ps: pool[0], reason: 'only' }
  const preferred = pool.find(c => c.priority === 1)
  if (preferred) return { ps: preferred, reason: 'preferred' }
  const cost = (c: PS) => c.purchase_price == null ? Infinity : c.purchase_price * Math.max(missing, c.moq || 1)
  const cheapest = [...pool].sort((a, b) => cost(a) - cost(b) || a.priority - b.priority)[0]
  return { ps: cheapest, reason: 'cheapest' }
}

export type StockRequestRow = { id: string; product_id: string; variant_id: string | null; qty: number; note: string | null
  status: string; ordered: OrderedEntry | null; created_by: string | null; created_at: string }

// Navn og varenr. til lagerbestillinger (produktets navn + variantens egenskaber)
async function describeItems(rows: { product_id: string; variant_id: string | null }[]) {
  const supabase = createServiceClient()
  const pids = [...new Set(rows.map(r => r.product_id))], vids = [...new Set(rows.map(r => r.variant_id).filter((v): v is string => !!v))]
  const prods = new Map<string, { name: string; internal_sku: string | null }>()
  for (const ids of chunks(pids)) {
    const { data } = await supabase.from('products').select('id, name, internal_sku').in('id', ids)
    for (const p of data ?? []) prods.set(p.id, p)
  }
  const vars = new Map<string, { internal_variant_sku: string | null; attributes: unknown }>()
  for (const ids of chunks(vids)) {
    const { data } = await supabase.from('product_variants').select('id, internal_variant_sku, attributes').in('id', ids)
    for (const v of data ?? []) vars.set(v.id, v)
  }
  return (r: { product_id: string; variant_id: string | null }) => {
    const p = prods.get(r.product_id), v = r.variant_id ? vars.get(r.variant_id) : undefined
    const attrs = Array.isArray(v?.attributes) ? (v!.attributes as { value?: unknown }[]).map(a => String(a?.value ?? '')).filter(Boolean) : []
    return { name: [p?.name ?? '(slettet vare)', ...attrs].join(' · '), sku: v?.internal_variant_sku ?? p?.internal_sku ?? '' }
  }
}

// Åbne lagerbestillinger. null = tabellen findes ikke (migration 081 ikke kørt)
async function openStockRequests(): Promise<StockRequestRow[] | null> {
  const { data, error } = await createServiceClient().from('stock_requests')
    .select('id, product_id, variant_id, qty, note, status, ordered, created_by, created_at').eq('status', 'open').limit(2000)
  return error ? null : (data ?? []) as StockRequestRow[]
}

export async function buildPurchaseList(): Promise<{ groups: PurchaseGroup[]; error: string | null; stockEnabled: boolean }> {
  const supabase = createServiceClient()

  const { data: orders, error } = await supabase.from('orders')
    .select('id, order_number, line_items, customer_info, email, shipping_method, ordered_at, customer_note')
    .eq('stock_state', 'reserved')
    .not('status', 'in', '(completed,cancelled)')
    .limit(2000)
  if (error) return { groups: [], error: error.message, stockEnabled: false }
  const stockRows = await openStockRequests()
  const stockEnabled = stockRows !== null

  // Saml manglende antal pr. vare
  type Need = { product_id: string; variant_id: string | null; name: string; sku: string; missing: number
                orders: Set<string>; sources: PurchaseLine['sources']; stock: PurchaseLine['stock_sources'] }
  const need = new Map<string, Need>()
  const orderInfo = new Map<string, Omit<PurchaseOrder, 'lines'>>()
  for (const o of orders ?? []) {
    const c = (o.customer_info ?? {}) as PurchaseCustomer
    orderInfo.set(o.id, {
      order_id: o.id, order_number: o.order_number, ordered_at: o.ordered_at ?? null,
      shipping_method: o.shipping_method ?? null, note: o.customer_note ?? null,
      customer: { ...c, email: c.email ?? o.email ?? undefined },
    })
    const lines = (Array.isArray(o.line_items) ? o.line_items : []) as Line[]
    lines.forEach((l, index) => {
      const pid = l.product_id && UUID.test(l.product_id) ? l.product_id : null
      const vid = l.variant_id && UUID.test(l.variant_id) ? l.variant_id : null
      const missing = Math.max(0, (Number(l.qty) || 0) - (Number(l.reserved_qty) || 0) - orderedQty(l))
      if (!pid || missing === 0) return
      const key = `${pid}__${vid ?? ''}`
      const n = need.get(key) ?? { product_id: pid, variant_id: vid, name: l.name ?? '', sku: l.sku ?? '', missing: 0, orders: new Set<string>(), sources: [], stock: [] }
      n.missing += missing
      n.sources.push({ order_id: o.id, order_number: o.order_number, index, product_id: pid, missing })
      if (o.order_number) n.orders.add(o.order_number)
      need.set(key, n)
    })
  }
  // Lagerbestillinger: samme vare som på en ordre = samme linje
  if (stockRows?.length) {
    const describe = await describeItems(stockRows)
    for (const r of stockRows) {
      const key = `${r.product_id}__${r.variant_id ?? ''}`
      const d = describe(r)
      const n = need.get(key) ?? { product_id: r.product_id, variant_id: r.variant_id, name: d.name, sku: d.sku, missing: 0, orders: new Set<string>(), sources: [], stock: [] }
      n.missing += r.qty
      n.stock.push({ request_id: r.id, qty: r.qty, note: r.note, by: r.created_by })
      need.set(key, n)
    }
  }
  if (need.size === 0) return { groups: [], error: null, stockEnabled }

  const productIds = [...new Set([...need.values()].map(n => n.product_id))]
  const variantIds = [...new Set([...need.values()].map(n => n.variant_id).filter((v): v is string => !!v))]

  const variantEans = new Map<string, string | null>()
  for (const ids of chunks(variantIds)) {
    const { data } = await supabase.from('product_variants').select('id, ean').in('id', ids)
    for (const v of data ?? []) variantEans.set(v.id, v.ean)
  }
  const productEans = new Map<string, string | null>()
  for (const ids of chunks(productIds)) {
    const { data } = await supabase.from('products').select('id, ean').in('id', ids)
    for (const p of data ?? []) productEans.set(p.id, p.ean)
  }

  // Oprindelige produkter i variantfamilier (til varianter uden egne leverandørrækker)
  const absorbedByEan = new Map<string, string>()   // `${parentId}|${ean}` → original product id
  for (const ids of chunks(productIds)) {
    const { data } = await supabase.from('products').select('id, ean, variant_of_product_id')
      .in('variant_of_product_id', ids).not('ean', 'is', null)
    for (const p of data ?? []) absorbedByEan.set(`${p.variant_of_product_id}|${p.ean}`, p.id)
  }

  const psProductIds = [...new Set([...productIds, ...absorbedByEan.values()])]
  const psRows: PS[] = []
  for (const ids of chunks(psProductIds)) {
    const { data } = await supabase.from('product_suppliers')
      .select('id, product_id, variant_id, priority, is_active, item_status, supplier_sku, purchase_price, supplier_stock_quantity, moq, in_stock_expected_date, backorder:extra_data->>backorder_qty, suppliers ( id, name, contact_email )')
      .in('product_id', ids)
    psRows.push(...((data ?? []) as unknown as PS[]))
  }

  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Copenhagen' })
  const groups = new Map<string, PurchaseGroup>()
  for (const [key, n] of need) {
    let cands = n.variant_id ? psRows.filter(r => r.variant_id === n.variant_id) : []
    if (!cands.length) cands = psRows.filter(r => r.product_id === n.product_id && !r.variant_id)
    if (!cands.length && !n.variant_id) cands = psRows.filter(r => r.product_id === n.product_id)
    const ean = n.variant_id ? variantEans.get(n.variant_id) ?? null : productEans.get(n.product_id) ?? null
    if (!cands.length && n.variant_id && ean) {
      const original = absorbedByEan.get(`${n.product_id}|${ean}`)
      if (original) cands = psRows.filter(r => r.product_id === original)
    }

    const pick = choose(cands, n.missing)
    const ps   = pick?.ps ?? null
    const moq  = ps?.moq && ps.moq > 1 ? ps.moq : 1
    const qty  = Math.max(n.missing, moq)
    const availability = ps ? describeAvailability({
      stock: ps.supplier_stock_quantity, backorder: Number(ps.backorder) > 0 ? Math.round(Number(ps.backorder)) : null,
      expected: ps.in_stock_expected_date, need: qty, today,
    }) : null
    // Kan den valgte ikke levere fra lager, så nævn andre aktive leverandører, der kan
    const alternatives = availability && availability.level !== 'ok' && availability.level !== 'unknown'
      ? cands.filter(c => c !== ps && c.suppliers && c.is_active && c.item_status !== 'discontinued'
            && c.supplier_stock_quantity >= n.missing && c.suppliers.id !== ps!.suppliers?.id)
          .sort((a, b) => (a.purchase_price ?? Infinity) - (b.purchase_price ?? Infinity))
          .map(c => ({ supplier_name: c.suppliers!.name, stock: c.supplier_stock_quantity, purchase_price: c.purchase_price }))
      : []
    const line: PurchaseLine = {
      key, product_id: n.product_id, variant_id: n.variant_id, name: n.name, sku: n.sku, ean,
      missing: n.missing, order_qty: qty, orders: [...n.orders].sort(),
      supplier_sku: ps?.supplier_sku ?? null, purchase_price: ps?.purchase_price ?? null,
      supplier_stock: ps ? ps.supplier_stock_quantity : null, moq, reason: pick?.reason ?? null,
      availability, alternatives,
      sources: n.sources,
      stock_qty: n.stock.reduce((a, x) => a + x.qty, 0), stock_sources: n.stock,
    }

    const gid = ps?.suppliers?.id ?? 'none'
    const g = groups.get(gid) ?? {
      supplier_id:   ps?.suppliers?.id ?? null,
      supplier_name: ps?.suppliers?.name ?? 'Ingen leverandør fundet',
      contact_email: ps?.suppliers?.contact_email ?? null,
      contact_name: null, contact_phone: null, ordering: {},
      lines: [], orders: [], stock: [], total: 0,
    }
    g.lines.push(line)
    if (line.purchase_price != null) g.total += line.purchase_price * line.order_qty
    groups.set(gid, g)
  }

  // Fordel hver leverandørs varer på ordrerne (antal = det der mangler til ordren; minimumsordre-overskud hører ikke til en ordre)
  for (const g of groups.values()) {
    const byOrder = new Map<string, PurchaseOrder>()
    for (const l of g.lines) for (const src of l.sources) {
      const info = orderInfo.get(src.order_id)
      if (!info) continue
      const po = byOrder.get(src.order_id) ?? { ...info, lines: [] }
      po.lines.push({ name: l.name, sku: l.sku, supplier_sku: l.supplier_sku, qty: src.missing, purchase_price: l.purchase_price })
      byOrder.set(src.order_id, po)
    }
    g.orders = [...byOrder.values()].sort((a, b) => (b.ordered_at ?? '').localeCompare(a.ordered_at ?? ''))
    g.stock = g.lines.filter(l => l.stock_qty > 0).map(l => ({
      key: l.key, name: l.name, sku: l.sku, supplier_sku: l.supplier_sku, qty: l.stock_qty,
      note: l.stock_sources.map(x => x.note).filter(Boolean).join(' · ') || null,
    }))
  }

  // Kontakt og bestillingsoplysninger (ordering kommer med migration 073 — uden den vises siden stadig)
  const supplierIds = [...groups.values()].map(g => g.supplier_id).filter((v): v is string => !!v)
  if (supplierIds.length) {
    const sel = (cols: string) => supabase.from('suppliers').select(cols).in('id', supplierIds)
    let res = await sel('id, contact_name, contact_phone, ordering')
    if (res.error && /ordering/.test(res.error.message)) res = await sel('id, contact_name, contact_phone')
    for (const r of (res.data ?? []) as unknown as { id: string; contact_name: string | null; contact_phone: string | null; ordering?: SupplierOrdering | null }[]) {
      const g = groups.get(r.id)
      if (!g) continue
      g.contact_name = r.contact_name; g.contact_phone = r.contact_phone; g.ordering = r.ordering ?? {}
    }
  }

  const sorted = [...groups.values()]
    .map(g => ({ ...g, total: Math.round(g.total * 100) / 100, lines: g.lines.sort((a, b) => a.name.localeCompare(b.name, 'da')) }))
    .sort((a, b) => (a.supplier_id ? 0 : 1) - (b.supplier_id ? 0 : 1) || a.supplier_name.localeCompare(b.supplier_name, 'da'))
  return { groups: sorted, error: null, stockEnabled }
}

// Semikolon-separeret med BOM, så Excel (dansk) åbner den korrekt
export function purchaseCsv(group: PurchaseGroup): string {
  const esc = (v: string | number | null) => {
    const s = v == null ? '' : String(v)
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const num = (n: number | null) => n == null ? '' : n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  const rows = [
    ['Leverandør varenr.', 'EAN', 'Varenavn', 'Antal', 'Indkøbspris', 'Vores varenr.', 'Ordrer'],
    ...group.lines.map(l => [l.supplier_sku, l.ean, l.name, l.order_qty, num(l.purchase_price), l.sku,
      [...l.orders, ...(l.stock_qty ? [`Lager ${l.stock_qty} stk`] : [])].join(', ')]),
  ]
  return '﻿' + rows.map(r => r.map(esc).join(';')).join('\r\n') + '\r\n'
}

// Til at indsætte i leverandørens portal (hurtigbestilling): ét varenr. og antal pr. linje, tab-separeret
export function portalPaste(group: PurchaseGroup, keys?: string[]): string {
  return group.lines.filter(l => !keys || keys.includes(l.key))
    .map(l => `${l.supplier_sku ?? l.ean ?? l.sku}\t${l.order_qty}`).join('\n')
}

// Mail-udkast til leverandører, der tager imod bestillinger på e-mail
export function orderMailBody(group: PurchaseGroup): string {
  const o = group.ordering
  return [
    'Hej', '',
    `Vi vil gerne bestille følgende${o.customer_number ? ` (kundenr. ${o.customer_number})` : ''}:`, '',
    ...group.lines.map(l => `${l.order_qty} stk  ${l.supplier_sku ?? '—'}  ${l.name}`),
    '', 'Venlig hilsen', 'Kronborg Marine Bådudstyr',
  ].join('\n')
}

// ── Bestilt ──────────────────────────────────────────────────────────────────────

type OrderRow = { line_items: unknown; updated_at: string }

// Opdatér en ordres linjer, kun hvis ordren ikke er ændret siden læsning (fx af lagerreservationen)
async function updateOrderLines(orderId: string, change: (lines: Line[]) => Line[] | null): Promise<boolean> {
  const supabase = createServiceClient()
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: o } = await supabase.from('orders').select('line_items, updated_at').eq('id', orderId).maybeSingle<OrderRow>()
    if (!o) return false
    const lines = (Array.isArray(o.line_items) ? structuredClone(o.line_items) : []) as Line[]
    const next = change(lines)
    if (!next) return true
    const { data } = await supabase.from('orders')
      .update({ line_items: next, updated_at: new Date().toISOString() })
      .eq('id', orderId).eq('updated_at', o.updated_at)
      .select('id')
    if (data?.length) return true
  }
  return false
}

function newRef(supplierName: string): string {
  const d = new Date()
  const stamp = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  const slug = supplierName.toUpperCase().replace(/[^A-ZÆØÅ0-9]+/g, '').slice(0, 10) || 'LEV'
  return `IND-${stamp}-${slug}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

// Markér det, der skal bestilles hos én leverandør, som bestilt. Listen beregnes igen på serveren.
// orderId: kun den ene ordres varer (fx bestilt med levering direkte til kunden).
// lineKeys: kun de valgte varer (fx når leverandøren ikke har alt). supplierRef: leverandørens ordrenr./bekræftelse.
export async function markSupplierOrdered(supplierId: string, by: string,
  opts: { orderId?: string; lineKeys?: string[]; supplierRef?: string } = {}):
  Promise<{ ref: string; lines: number; orders: number; failed: number } | { error: string }> {
  const { orderId, lineKeys } = opts
  const supplierRef = opts.supplierRef?.trim().slice(0, 80) || undefined
  const { groups, error } = await buildPurchaseList()
  if (error) return { error }
  const group = groups.find(g => g.supplier_id === supplierId)
  if (!group) return { error: 'Intet at bestille hos denne leverandør' }

  const ref = newRef(group.supplier_name)
  const at  = new Date().toISOString()
  const byOrder = new Map<string, PurchaseLine['sources']>()
  const stockIds: string[] = []
  const onlyStock = orderId === STOCK                         // kun lagerbestillingerne ("Til eget lager")
  let lineCount = 0
  for (const l of group.lines) {
    if (lineKeys && !lineKeys.includes(l.key)) continue
    const srcs = onlyStock ? [] : orderId ? l.sources.filter(s => s.order_id === orderId) : l.sources
    const stock = !orderId || onlyStock ? l.stock_sources : []
    if (srcs.length || stock.length) lineCount++
    for (const s of srcs) byOrder.set(s.order_id, [...(byOrder.get(s.order_id) ?? []), s])
    stockIds.push(...stock.map(x => x.request_id))
  }
  if (byOrder.size === 0 && stockIds.length === 0) return { error: lineKeys ? 'Vælg mindst én vare' : 'Intet at bestille hos denne leverandør' }

  // Lagerbestillinger: hver får sin egen post (antal = det bestilte)
  if (stockIds.length) {
    const supabase = createServiceClient()
    const { data: reqs } = await supabase.from('stock_requests').select('id, qty').in('id', stockIds).eq('status', 'open')
    for (const r of reqs ?? []) {
      const entry: OrderedEntry = { ref, qty: r.qty, supplier_id: supplierId, supplier_name: group.supplier_name, at, by, ...(supplierRef ? { supplier_ref: supplierRef } : {}) }
      await supabase.from('stock_requests').update({ status: 'ordered', ordered: entry, updated_at: at }).eq('id', r.id).eq('status', 'open')
    }
  }

  let failed = 0
  for (const [orderId, sources] of byOrder) {
    const ok = await updateOrderLines(orderId, lines => {
      let changed = false
      for (const s of sources) {
        const l = lines[s.index]
        if (!l || l.product_id !== s.product_id) continue          // linjen er flyttet — spring over
        const still = Math.max(0, (Number(l.qty) || 0) - (Number(l.reserved_qty) || 0) - orderedQty(l))
        const qty = Math.min(still, s.missing)
        if (qty <= 0) continue
        const entry: OrderedEntry = { ref, qty, supplier_id: supplierId, supplier_name: group.supplier_name, at, by, ...(supplierRef ? { supplier_ref: supplierRef } : {}) }
        l.ordered = [...(Array.isArray(l.ordered) ? l.ordered : []), entry]
        changed = true
      }
      return changed ? lines : null
    })
    if (!ok) failed++
  }
  return { ref, lines: lineCount, orders: byOrder.size, failed }
}

export const STOCK = 'lager'   // orderId for "kun lagerbestillingerne"

export type OrderedBatch = {
  ref: string; supplier_name: string; at: string; by: string; supplier_ref?: string
  lines: { name: string; sku: string; qty: number; order_number: string | null; order_id: string | null
           request_id?: string; note?: string | null }[]   // request_id: lagerbestilling (modtages på lager)
}

// Bestillinger på åbne ordrer, nyeste først
export async function buildOrderedList(): Promise<{ batches: OrderedBatch[]; error: string | null }> {
  const { data: orders, error } = await createServiceClient().from('orders')
    .select('id, order_number, line_items')
    .not('status', 'in', '(completed,cancelled)')
    .limit(2000)
  if (error) return { batches: [], error: error.message }

  const batches = new Map<string, OrderedBatch>()
  for (const o of orders ?? []) {
    for (const l of (Array.isArray(o.line_items) ? o.line_items : []) as Line[]) {
      for (const e of Array.isArray(l.ordered) ? l.ordered : []) {
        const b = batches.get(e.ref) ?? { ref: e.ref, supplier_name: e.supplier_name, at: e.at, by: e.by, supplier_ref: e.supplier_ref, lines: [] }
        b.lines.push({ name: l.name ?? '', sku: l.sku ?? '', qty: Number(e.qty) || 0, order_number: o.order_number, order_id: o.id })
        batches.set(e.ref, b)
      }
    }
  }

  // Lagerbestillinger, der er bestilt og ikke modtaget
  const { data: reqs, error: reqErr } = await createServiceClient().from('stock_requests')
    .select('id, product_id, variant_id, qty, note, status, ordered, created_by, created_at').eq('status', 'ordered').limit(2000)
  if (!reqErr && reqs?.length) {
    const rows = reqs as StockRequestRow[]
    const describe = await describeItems(rows)
    for (const r of rows) {
      const e = r.ordered
      if (!e?.ref) continue
      const d = describe(r)
      const b = batches.get(e.ref) ?? { ref: e.ref, supplier_name: e.supplier_name, at: e.at, by: e.by, supplier_ref: e.supplier_ref, lines: [] }
      b.lines.push({ name: d.name, sku: d.sku, qty: r.qty, order_number: null, order_id: null, request_id: r.id, note: r.note })
      batches.set(e.ref, b)
    }
  }
  return { batches: [...batches.values()].sort((a, b) => b.at.localeCompare(a.at)), error: null }
}

// Fortryd en bestilling: fjern dens poster fra alle åbne ordrer
export async function undoOrdered(ref: string): Promise<{ orders: number; failed: number }> {
  const { batches } = await buildOrderedList()
  const batch = batches.find(b => b.ref === ref)
  if (!batch) return { orders: 0, failed: 0 }
  const orderIds = [...new Set(batch.lines.map(l => l.order_id).filter((v): v is string => !!v))]
  // Lagerbestillinger tilbage til "Skal bestilles" (kun dem, der ikke er modtaget)
  await createServiceClient().from('stock_requests').update({ status: 'open', ordered: null, updated_at: new Date().toISOString() })
    .eq('status', 'ordered').eq('ordered->>ref', ref)
  let failed = 0
  for (const id of orderIds) {
    const ok = await updateOrderLines(id, lines => {
      let changed = false
      for (const l of lines) {
        if (!Array.isArray(l.ordered) || !l.ordered.some(e => e.ref === ref)) continue
        const rest = l.ordered.filter(e => e.ref !== ref)
        if (rest.length) l.ordered = rest
        else delete l.ordered
        changed = true
      }
      return changed ? lines : null
    })
    if (!ok) failed++
  }
  return { orders: orderIds.length, failed }
}

// Gem en leverandørs bestillingsoplysninger (fra Indkøb). Tomme felter fjernes.
export async function saveSupplierOrdering(supplierId: string, input: Record<string, string>): Promise<string | null> {
  const text = (k: string, max = 300) => (input[k] ?? '').trim().slice(0, max) || undefined
  const num  = (k: string) => {
    const t = (input[k] ?? '').trim().replace(/\s|kr\.?/gi, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.')
    const n = Number(t)
    return t && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : undefined
  }
  const url = text('portal_url', 500)
  if (url && !/^https?:\/\//i.test(url)) return 'Portal-linket skal starte med https://'
  const ordering: SupplierOrdering = {
    portal_url: url, customer_number: text('customer_number', 80), order_email: text('order_email', 200),
    order_phone: text('order_phone', 40), cutoff: text('cutoff', 120), delivery: text('delivery', 120),
    min_order: num('min_order'), free_freight: num('free_freight'), notes: text('notes', 1000),
  }
  for (const k of Object.keys(ordering) as (keyof SupplierOrdering)[]) if (ordering[k] === undefined) delete ordering[k]
  const { error } = await createServiceClient().from('suppliers').update({ ordering }).eq('id', supplierId)
  if (error) return /ordering/.test(error.message) ? 'Kør migration 073_supplier_ordering.sql i Supabase først' : error.message
  return null
}

// ── Lagerbestillinger ────────────────────────────────────────────────────────────

export async function createStockRequest(input: { product_id: string; variant_id?: string | null; qty: number; note?: string | null }, by: string): Promise<string | null> {
  if (!UUID.test(input.product_id) || (input.variant_id && !UUID.test(input.variant_id))) return 'Ugyldig vare'
  const qty = Math.floor(Number(input.qty))
  if (!(qty > 0 && qty <= 10000)) return 'Antal skal være mellem 1 og 10.000'
  const supabase = createServiceClient()
  if (input.variant_id) {
    const { data: v } = await supabase.from('product_variants').select('id').eq('id', input.variant_id).eq('product_id', input.product_id).maybeSingle()
    if (!v) return 'Varianten hører ikke til produktet'
  }
  const { error } = await supabase.from('stock_requests').insert({
    product_id: input.product_id, variant_id: input.variant_id || null, qty,
    note: input.note?.trim().slice(0, 300) || null, created_by: by,
  })
  if (error) return /stock_requests/.test(error.message) ? 'Kør migration 081_stock_requests.sql i Supabase først' : error.message
  return null
}

// Fjern åbne lagerbestillinger (fra "Skal bestilles")
export async function cancelStockRequests(ids: string[]): Promise<void> {
  const valid = ids.filter(id => UUID.test(id))
  if (!valid.length) return
  await createServiceClient().from('stock_requests').update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .in('id', valid).eq('status', 'open')
}

// Varerne er kommet: læg dem på eget lager og log det (stock_adjustments, årsag 'received').
// qty kan være mindre end bestilt (delvis levering) — resten bliver stående som bestilt.
export async function receiveStockRequest(id: string, qty: number | null, by: string): Promise<string | null> {
  if (!UUID.test(id)) return 'Ugyldig bestilling'
  const supabase = createServiceClient()
  const { data: r } = await supabase.from('stock_requests').select('id, product_id, variant_id, qty, status, ordered').eq('id', id).maybeSingle()
  if (!r || r.status !== 'ordered') return 'Bestillingen er allerede modtaget eller findes ikke'
  const got = qty == null ? r.qty : Math.floor(qty)
  if (!(got > 0 && got <= r.qty)) return `Antal skal være mellem 1 og ${r.qty}`
  const now = new Date().toISOString()
  const ref = (r.ordered as OrderedEntry | null)?.ref ?? ''

  // Markér først (betinget), så et dobbeltklik ikke lægger varerne på lager to gange
  const rest = r.qty - got
  const { data: claimed } = await supabase.from('stock_requests')
    .update(rest > 0
      ? { qty: rest, updated_at: now }
      : { status: 'received', received_qty: got, received_at: now, received_by: by, updated_at: now })
    .eq('id', id).eq('status', 'ordered').eq('qty', r.qty).select('id')
  if (!claimed?.length) return 'Bestillingen blev ændret samtidig — prøv igen'
  if (rest > 0) {
    // Den modtagne del gemmes som sin egen modtagne række (historik)
    await supabase.from('stock_requests').insert({
      product_id: r.product_id, variant_id: r.variant_id, qty: got, status: 'received', ordered: r.ordered,
      received_qty: got, received_at: now, received_by: by, created_by: by,
    })
  }

  const table = r.variant_id ? 'product_variants' : 'products'
  const target = r.variant_id ?? r.product_id
  const { data: row } = await supabase.from(table).select('own_stock_quantity').eq('id', target).maybeSingle()
  if (!row) return 'Varen findes ikke længere'
  await supabase.from(table).update({ own_stock_quantity: (Number(row.own_stock_quantity) || 0) + got, updated_at: now }).eq('id', target)
  await supabase.from('stock_adjustments').insert({
    product_id: r.product_id, variant_id: r.variant_id, field: 'own_stock_quantity', delta: got,
    reason: 'received', note: `Lagerbestilling ${ref}`.trim(), created_by: by,
  })
  return null
}
