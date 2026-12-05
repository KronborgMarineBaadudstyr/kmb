/**
 * batch-writer.ts
 *
 * Fælles skrivning af én batch leverandørvarer — bruges af Engholm, Palby, Columbus, Kap-Horn og Scanmarine.
 *
 * Hvorfor: før skrev hver import ALLE varer hver nat — én UPDATE pr. vare plus 5–6 kald til berigelse og
 * billeder, også når intet var ændret. Det var det, der gjorde hver del langsom.
 *
 * Nu:
 *  - Hver vare får et fingeraftryk (`import_hash`) af det, importen ville skrive. Det gemmes i
 *    product_suppliers.extra_data / supplier_product_staging.raw_data og hentes pr. batch på id (de store
 *    jsonb-felter for alle rækker på én gang gav "statement timeout"). Er det uændret siden sidst, røres kun
 *    `updated_at` (i samlede kald á 100) — "sidst set" bruges til udgåede varer og review-tjekket.
 *    Berigelse og billeder springes over for uændrede varer (de blev lavet, da varen sidst ændrede sig).
 *  - Nye rækker indsættes samlet (falder tilbage til én ad gangen ved fejl, så fejlloggen stadig siger hvilken vare)
 *  - Berigelse og billeder for hele batchen: ét opslag i stedet for 5–6 pr. vare (`enrichProductsBatch`)
 *  - Ændrede rækker opdateres med højst 20 samtidige kald
 *  - variant_id røres ikke på eksisterende rækker (før blev en kobling til en variant nulstillet hver nat)
 *
 * Første kørsel efter denne ændring skriver alt (ingen fingeraftryk endnu); derefter kun det ændrede.
 */
import { createHash } from 'crypto'
import type { createServiceClient } from '@/lib/supabase/server'
import type { EanMatch } from './ean-lookup'
import type { SupplierImage } from './image-sync'
import { enrichProductsBatch, runPool, type ProductEnrichmentData } from './product-enrichment'

type Supabase = ReturnType<typeof createServiceClient>

export const HASH_KEY = 'import_hash'
// Hæv tallet, hvis importens regler ændres uden at de skrevne data ændres (så alt skrives igen én gang)
const HASH_VERSION = 1

export type PsRef      = { id: string; product_id: string; priority: number }   // fingeraftrykket hentes pr. batch (hashesFor)
export type StagingRef = { id: string; status: string }
export type ImportState = { ps: Map<string, PsRef>; staging: Map<string, StagingRef> }

export type WriteItem = {
  sku:       string
  match:     EanMatch | null
  supplier:  Record<string, unknown>     // product_suppliers-kolonnerne (uden product_id/variant_id/priority)
  onlyOnInsert?: string[]                // kolonner der kun sættes på nye rækker (Palby: lager kommer fra lagerfilen)
  images?:   SupplierImage[]
  enrich?:   ProductEnrichmentData
  staging: {                             // bruges, når varen ikke matcher et produkt på EAN
    raw:   Record<string, unknown>
    name:  string | null
    ean:   string | null
    unit?: string | null                 // Engholm: normaliseret enhed (opdateres også på behandlede rækker)
    unitSize?: number | null
  }
}

export type WriteOptions = {
  supplierId: string
  source:     string        // 'engholm', 'palby' … — billedkilde og logpræfiks
  stampStock?: boolean      // sæt supplier_stock_updated_at ved opdatering (filen har lagertal)
}

export type WriteResult = {
  matched: number; updated: number; unchanged: number; staged: number; skipped: number; errors: number
  errorLog: string[]
}

export function digest(v: unknown): string {
  return createHash('sha1').update(JSON.stringify(v)).digest('base64').slice(0, 22)
}

// Alle rækker for leverandøren, side for side efter id (keyset — ikke "spring N over", som bliver langsommere for
// hver side). Kun lette kolonner: fingeraftrykket hentes pr. batch (hashesFor), fordi det ligger i store jsonb-felter
// med beskrivelser — at læse det for alle rækker på én gang gav "statement timeout" for Palby.
async function allRows<T extends { id: string }>(
  fetchPage: (afterId: string | null) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  let after: string | null = null
  for (;;) {
    const { data, error } = await fetchPage(after)
    // Fejl midt i opslaget må ikke ignoreres — så ville kendte varer blive indsat som nye
    if (error) throw new Error(`Kunne ikke hente eksisterende rækker: ${error.message}`)
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < 1000) return out
    after = rows[rows.length - 1].id
  }
}

// Leverandørens eksisterende rækker — hentes én gang pr. del
export async function loadImportState(supabase: Supabase, supplierId: string): Promise<ImportState> {
  const [ps, staging] = await Promise.all([
    allRows<{ id: string; supplier_sku: string; product_id: string; priority: number }>(after => {
      let q = supabase.from('product_suppliers').select('id, supplier_sku, product_id, priority').eq('supplier_id', supplierId)
      if (after) q = q.gt('id', after)
      return q.order('id').limit(1000)
    }),
    allRows<{ id: string; normalized_sku: string; status: string }>(after => {
      let q = supabase.from('supplier_product_staging').select('id, normalized_sku, status').eq('supplier_id', supplierId)
      if (after) q = q.gt('id', after)
      return q.order('id').limit(1000)
    }),
  ])
  return {
    ps:      new Map(ps.map(r => [r.supplier_sku, { id: r.id, product_id: r.product_id, priority: r.priority }])),
    staging: new Map(staging.map(r => [r.normalized_sku, { id: r.id, status: r.status }])),
  }
}

// Fingeraftryk for batchens eksisterende rækker (opslag på id = primærnøglen, 100 ad gangen).
// Fejler det, skrives varerne bare fuldt ud som før.
async function hashesFor(supabase: Supabase, table: 'product_suppliers' | 'supplier_product_staging', ids: string[]): Promise<Map<string, string | null>> {
  const col = table === 'product_suppliers' ? 'extra_data' : 'raw_data'
  const out = new Map<string, string | null>()
  await runPool(Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) => ids.slice(i * 100, i * 100 + 100)), 4, async chunk => {
    const { data, error } = await supabase.from(table).select(`id, hash:${col}->>${HASH_KEY}`).in('id', chunk)
    if (error) { console.error('[batch-writer] fingeraftryk:', error.message); return }
    for (const r of (data ?? []) as { id: string; hash: string | null }[]) out.set(r.id, r.hash ?? null)
  })
  return out
}

const omit = (o: Record<string, unknown>, keys: string[]) => {
  if (!keys.length) return o
  const c = { ...o }; for (const k of keys) delete c[k]; return c
}

export async function writeBatch(supabase: Supabase, state: ImportState, items: WriteItem[], opts: WriteOptions): Promise<WriteResult> {
  const res: WriteResult = { matched: 0, updated: 0, unchanged: 0, staged: 0, skipped: 0, errors: 0, errorLog: [] }
  const fail = (msg: string) => { console.error(`[${opts.source}]`, msg); res.errorLog.push(msg); res.errors++ }
  const now = new Date().toISOString()
  const stamp = { updated_at: now, ...(opts.stampStock ? { supplier_stock_updated_at: now } : {}) }

  // ── Fingeraftryk for de eksisterende rækker i batchen ──
  const psIds = items.flatMap(it => { const r = it.match ? state.ps.get(it.sku) : undefined; return r ? [r.id] : [] })
  const stIds = items.flatMap(it => { const r = it.match ? undefined : state.staging.get(it.sku); return r ? [r.id] : [] })
  const [psHash, stHash] = await Promise.all([
    psIds.length ? hashesFor(supabase, 'product_suppliers', psIds) : new Map<string, string | null>(),
    stIds.length ? hashesFor(supabase, 'supplier_product_staging', stIds) : new Map<string, string | null>(),
  ])

  // ── Fordel varerne ──
  type PsWrite = { item: WriteItem; match: EanMatch; row: Record<string, unknown>; id?: string }
  const psTouch: { item: WriteItem; match: EanMatch; id: string }[] = []
  const psUpdate: PsWrite[] = []
  const psInsert: PsWrite[] = []
  const stTouch: { id: string; handled: boolean }[] = []
  const stUpdate: { sku: string; id: string; row: Record<string, unknown>; handled: boolean }[] = []
  const stInsert: { sku: string; row: Record<string, unknown> }[] = []

  for (const item of items) {
    if (item.match) {
      const match = item.match
      const hash = digest({ v: HASH_VERSION, s: item.supplier, o: item.onlyOnInsert ?? [], m: [match.productId, match.variantId], i: item.images ?? [], e: item.enrich ?? {} })
      const supplier = { ...item.supplier, extra_data: { ...((item.supplier.extra_data ?? {}) as Record<string, unknown>), [HASH_KEY]: hash } }
      const ex = state.ps.get(item.sku)
      if (ex && psHash.get(ex.id) === hash) psTouch.push({ item, match, id: ex.id })
      else if (ex) psUpdate.push({ item, match, id: ex.id, row: { ...omit(supplier, [...(item.onlyOnInsert ?? []), 'variant_id']), priority: ex.priority, ...stamp } })
      else psInsert.push({ item, match, row: { ...supplier, product_id: match.productId, variant_id: match.variantId, priority: 1 } })
    } else {
      const s = item.staging
      const withUnit = s.unit !== undefined
      const hash = digest({ v: HASH_VERSION, r: s.raw, n: s.name, e: s.ean, u: withUnit ? [s.unit, s.unitSize ?? null] : null })
      const raw = { ...s.raw, [HASH_KEY]: hash }
      const st = state.staging.get(item.sku)
      const handled = !!st && st.status !== 'pending_review'   // behandlet af admin — kun rådata opdateres, status røres ikke
      if (st && stHash.get(st.id) === hash) stTouch.push({ id: st.id, handled })
      else if (st && handled) stUpdate.push({ sku: item.sku, id: st.id, handled, row: {
        raw_data: raw, ...(withUnit ? { normalized_unit: s.unit ?? null, normalized_unit_size: s.unitSize ?? null } : {}), updated_at: now,
      } })
      else {
        const row = {
          supplier_id: opts.supplierId, raw_data: raw,
          normalized_name: s.name, normalized_ean: s.ean, normalized_sku: item.sku,
          normalized_unit: s.unit ?? null, normalized_unit_size: s.unitSize ?? null,
          match_suggestions: [], status: st ? st.status : 'pending_review', updated_at: now,
        }
        if (st) stUpdate.push({ sku: item.sku, id: st.id, row, handled: false }); else stInsert.push({ sku: item.sku, row })
      }
    }
  }

  const written: { item: WriteItem; match: EanMatch; changed: boolean }[] = []

  const productSuppliers = async () => {
    // Uændrede: kun "sidst set"
    for (let i = 0; i < psTouch.length; i += 100) {
      const chunk = psTouch.slice(i, i + 100)
      const { error } = await supabase.from('product_suppliers').update(stamp).in('id', chunk.map(c => c.id))
      if (error) { fail(`opdatér sidst set (${chunk.length} varer, fx sku=${chunk[0].item.sku}): ${error.message}`); continue }
      res.updated += chunk.length; res.unchanged += chunk.length
      for (const c of chunk) written.push({ item: c.item, match: c.match, changed: false })
    }
    await runPool(psUpdate, 20, async w => {
      const { error } = await supabase.from('product_suppliers').update(w.row).eq('id', w.id!)
      if (error) return fail(`update ps sku=${w.item.sku}: ${error.message}`)
      res.updated++; written.push({ item: w.item, match: w.match, changed: true })
    })
    if (psInsert.length) {
      const { error } = await supabase.from('product_suppliers').insert(psInsert.map(w => w.row))
      if (!error) { res.matched += psInsert.length; for (const w of psInsert) written.push({ item: w.item, match: w.match, changed: true }) }
      else await runPool(psInsert, 10, async w => {
        const { error: e } = await supabase.from('product_suppliers').insert(w.row)
        if (e) return fail(`insert ps sku=${w.item.sku}: ${e.message}`)
        res.matched++; written.push({ item: w.item, match: w.match, changed: true })
      })
    }

    // Varen er matchet nu — afventer den stadig i Nye varer, markeres den som matchet
    const toMark = written.flatMap(w => {
      const st = state.staging.get(w.item.sku)
      return st && (st.status === 'pending_review' || st.status === 'needs_review') ? [{ id: st.id, productId: w.match.productId }] : []
    })
    await runPool(toMark, 10, async m => {
      const { error } = await supabase.from('supplier_product_staging')
        .update({ status: 'matched', matched_product_id: m.productId, updated_at: now }).eq('id', m.id)
      if (error) fail(`marker staging som matchet: ${error.message}`)
    })

    // Berigelse og billeder kun for ændrede/nye — uændrede blev beriget, da de sidst ændrede sig
    const enrichErrors = await enrichProductsBatch(supabase, written.filter(w => w.changed).map(w => ({
      productId: w.match.productId, data: w.item.enrich ?? {}, images: w.item.images, source: opts.source,
    })))
    for (const e of enrichErrors) { console.error(`[${opts.source}]`, e); res.errorLog.push(e) }   // berigelse er best effort — tæller ikke som fejl
  }

  const stagingRows = async () => {
    for (let i = 0; i < stTouch.length; i += 100) {
      const chunk = stTouch.slice(i, i + 100)
      const { error } = await supabase.from('supplier_product_staging').update({ updated_at: now }).in('id', chunk.map(c => c.id))
      if (error) { fail(`opdatér sidst set i Nye varer (${chunk.length} varer): ${error.message}`); continue }
      for (const c of chunk) { if (c.handled) res.skipped++; else res.staged++ }
    }
    await runPool(stUpdate, 20, async u => {
      const { error } = await supabase.from('supplier_product_staging').update(u.row).eq('id', u.id)
      if (error) return fail(`update staging sku=${u.sku}: ${error.message}`)
      if (u.handled) res.skipped++; else res.staged++
    })
    if (stInsert.length) {
      const { error } = await supabase.from('supplier_product_staging').insert(stInsert.map(s => s.row))
      if (!error) res.staged += stInsert.length
      else await runPool(stInsert, 10, async s => {
        const { error: e } = await supabase.from('supplier_product_staging').insert(s.row)
        if (e) return fail(`insert staging sku=${s.sku}: ${e.message}`)
        res.staged++
      })
    }
  }

  await Promise.all([productSuppliers(), stagingRows()])
  return res
}
