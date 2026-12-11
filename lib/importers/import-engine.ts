/**
 * import-engine.ts — fælles motor for nye leverandørers importer
 *
 * Hver leverandør leverer sit eget format og har sin egen importør (fx danbrit.ts), der henter og læser filen og
 * oversætter hver linje til `NormalizedItem`. Det er den eneste leverandørspecifikke del. Motoren gør resten
 * præcis som de eksisterende importører (Columbus, Engholm …):
 *   - dubletter og sortering efter varenummer (`prepareImportItems` — vises på Leverandører, admin kan vælge linje)
 *   - opdelt kørsel med `batchClock` + cursor, så store filer kan køre over flere dele á 3½ min
 *   - EAN-opslag pr. batch (`batchEanLookup`)
 *   - skrivning via `writeBatch()` (batch-writer.ts): vi tjekker SELV, hvilke varer der er ændret (fingeraftryk
 *     `import_hash`) — leverandørernes filer siger ikke, hvad der er nyt. Uændrede varer får kun "sidst set";
 *     berigelse og billeder kun for ændrede/nye varer
 *   - afslutning i sidste del: `last_synced_at`, fejlloggen og review-tjek fra kørslens start
 *
 * Tilføj aldrig leverandørspecifik logik her — brug `NormalizedItem.extra_data`.
 */

import { createServiceClient } from '@/lib/supabase/server'
import {
  stockQty, batchClock, mergeSyncState, prepareImportItems, NO_CHUNKING,
  type RunContext, type ImportCursor, type DuplicateEntry, type DuplicatePolicy,
} from '@/lib/import-run'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { batchEanLookup, type EanMatch } from './ean-lookup'
import { loadImportState, writeBatch, type WriteItem } from './batch-writer'
import { measuresFromText } from './measures-from-text'
import { extractBrand, type KnownBrand } from '@/lib/extract-brand'

// ── Fælles vareformat ─────────────────────────────────────────────────────────

/**
 * Priser (samme konvention som alle leverandører):
 *   purchase_price          — indkøbspris EKSKL. moms (null hvis ikke i filen)
 *   recommended_sales_price — vejl. udsalgspris INKL. moms (bruges direkte som salgspris).
 *                             Alle nye leverandører opgiver vejl. pris inkl. moms (Kåre, 4/12) — kun Kap-Horn er
 *                             ekskl. og ganges med 1,25 i sin egen importør.
 * Lager: rå tal fra filen (null = filen har intet lager) — motoren runder med stockQty().
 * Mål: har filen egne målfelter, angives de MED den enhed filen bruger (`Measure`) — motoren omregner til kg og cm
 *   (products.weight/length/width/height). Mangler de, udleder motoren selv mål fra varenavnet
 *   (`measuresFromText()`): vægt, mål med ord foran og L × B × H bliver til produktets felter; diameter og andre
 *   mål gemmes som fundne mål (`extra_data.measures`). Vi stiller ingen krav til leverandørens fil.
 * Brand: pr. vare. Har filen et brand, bruges det; ellers findes det i varenavnet ud fra kendte brands
 *   (`known_brands` + aliasser, `extractBrand()`). `extra_data.brand_source` = 'feed' | 'name'.
 * Minimumsordre (moq) hører til bestilling hos leverandøren: sæt den kun, når filen faktisk har den.
 * Kategorier: leverandørens egne, øverst først — gemmes som leverandørinfo og læres til vores træ i Saml ens varer.
 */
export type Measure = { value: number; unit: 'mm' | 'cm' | 'm' | 'in' }
export type Weight  = { value: number; unit: 'g' | 'kg' | 'lb' }

const TO_CM: Record<Measure['unit'], number> = { mm: 0.1, cm: 1, m: 100, in: 2.54 }
const TO_KG: Record<Weight['unit'], number>  = { g: 0.001, kg: 1, lb: 0.45359237 }
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d

export function toCm(m: Measure | null | undefined): number | null {
  return m && Number.isFinite(m.value) && m.value > 0 ? round(m.value * TO_CM[m.unit], 2) : null
}
export function toKg(w: Weight | null | undefined): number | null {
  return w && Number.isFinite(w.value) && w.value > 0 ? round(w.value * TO_KG[w.unit], 3) : null
}

export type NormalizedItem = {
  sku:  string                // leverandørens varenummer
  ean:  string | null         // EAN/GTIN — match mod products
  name: string                // leverandørens navn

  purchase_price:          number | null
  recommended_sales_price: number | null

  stock_quantity:          number | null
  in_stock_expected_date?: string | null   // ISO-dato (yyyy-mm-dd)

  description?:       string | null
  short_description?: string | null
  manufacturer_sku?:  string | null
  brand?:             string | null
  unit?:              string | null
  unit_size?:         number | null

  weight?: Weight | null
  length?: Measure | null
  width?:  Measure | null
  height?: Measure | null

  categories?: string[]

  parent_sku?:         string | null
  grandparent_sku?:    string | null
  variant_attributes?: Array<{ name: string; value: string }>

  images?: Array<{ url: string; alt?: string; is_primary?: boolean }>
  files?:  Array<{ url: string; name: string; type: string }>

  accessories_skus?: string[]
  related_skus?:     string[]
  moq?:              number | null        // kun hvis filen har den (bestilling hos leverandøren)

  extra_data?: Record<string, unknown>     // leverandørspecifikt — gemmes, tolkes ikke
}

export type ImportEngineProgress = {
  stage:     'importing' | 'partial' | 'done' | 'error'
  total:     number
  processed: number
  matched:   number
  staged:    number
  updated:   number
  skipped:   number
  errors:    number
  message:   string
  cursor?:   ImportCursor
}

// ── NormalizedItem → WriteItem (ren funktion) ─────────────────────────────────

const positive = (n: number | null | undefined) => (n != null && Number.isFinite(n) && n > 0 ? n : null)
const nonEmpty = <T,>(a: T[] | undefined) => (a && a.length ? a : null)

export function toWriteItem(item: NormalizedItem, supplierId: string, match: EanMatch | null, brands: KnownBrand[] = []): WriteItem {
  const qty    = item.stock_quantity != null ? stockQty(item.stock_quantity) : null
  const images = (item.images ?? []).map((img, i) => ({
    url: img.url, alt: img.alt ?? item.name, is_primary: img.is_primary ?? i === 0,
  }))
  const categories = item.categories ?? []
  // Filens egne mål først; ellers dem vi selv kan læse ud af navnet
  const fromName = measuresFromText(item.name)
  const dims = {
    weight: toKg(item.weight) ?? fromName.weight, length: toCm(item.length) ?? fromName.length,
    width:  toCm(item.width)  ?? fromName.width,  height: toCm(item.height) ?? fromName.height,
  }
  const measures = fromName.measures.length ? fromName.measures : null
  const feedBrand = item.brand?.trim() || null
  const brand = feedBrand ?? extractBrand(item.name, brands)
  const brandSource = feedBrand ? 'feed' : brand ? 'name' : null

  const supplier: Record<string, unknown> = {
    supplier_id:                 supplierId,
    supplier_sku:                item.sku,
    supplier_product_name:       item.name || item.sku,
    purchase_price:              positive(item.purchase_price),
    recommended_sales_price:     positive(item.recommended_sales_price),
    ...(qty != null ? { supplier_stock_quantity: qty, item_status: qty > 0 ? 'active' : 'out_of_stock' } : { item_status: 'active' }),
    in_stock_expected_date:      item.in_stock_expected_date ?? null,
    supplier_images:             images,
    supplier_files:              item.files ?? [],
    manufacturer_sku:            item.manufacturer_sku ?? null,
    supplier_parent_sku:         item.parent_sku ?? null,
    supplier_grandparent_sku:    item.grandparent_sku ?? null,
    supplier_variant_attributes: nonEmpty(item.variant_attributes),
    accessories_skus:            nonEmpty(item.accessories_skus),
    related_skus:                nonEmpty(item.related_skus),
    unit:                        item.unit ?? null,
    // moq er NOT NULL (standard 1) — sendes kun, når filen har en minimumsordre
    ...(item.moq && item.moq > 0 ? { moq: Math.round(item.moq) } : {}),
    extra_data: {
      ean:        item.ean,
      brand,
      brand_source: brandSource,
      measures,
      unit_size:  item.unit_size ?? null,
      categories,
      ...item.extra_data,
    },
    variant_id: null,
    is_active:  true,
  }

  return {
    sku: item.sku,
    match,
    supplier,
    images: images.length ? images : undefined,
    enrich: {
      dimensions:        dims,
      descriptions:      { description: item.description ?? null, short_description: item.short_description ?? null },
      categories,
      manufacturerSku:   item.manufacturer_sku ?? null,
      variantAttributes: item.variant_attributes ?? [],
    },
    staging: {
      raw: {
        supplier_sku:                item.sku,
        supplier_product_name:       supplier.supplier_product_name,
        purchase_price:              supplier.purchase_price,
        recommended_sales_price:     supplier.recommended_sales_price,
        supplier_stock_quantity:     qty,
        in_stock_expected_date:      supplier.in_stock_expected_date,
        manufacturer_sku:            supplier.manufacturer_sku,
        supplier_parent_sku:         supplier.supplier_parent_sku,
        supplier_grandparent_sku:    supplier.supplier_grandparent_sku,
        supplier_variant_attributes: supplier.supplier_variant_attributes,
        accessories_skus:            supplier.accessories_skus,
        related_skus:                supplier.related_skus,
        supplier_images:             images,
        supplier_files:              supplier.supplier_files,
        description:                 item.description ?? null,
        short_description:           item.short_description ?? null,
        ...dims,                     // weight (kg), length/width/height (cm) — som Nye varer og Saml ens varer læser dem
        ...(item.moq && item.moq > 0 ? { moq: Math.round(item.moq) } : {}),
        categories,
        brand,
        brand_source:                brandSource,
        measures,                    // alle mål fundet i navnet (cm/kg) — også dem, der ikke blev til felter
        unit:                        item.unit ?? null,
        unit_size:                   item.unit_size ?? null,
        ean:                         item.ean,
        ...item.extra_data,
      },
      name: item.name || item.sku,
      ean:  item.ean,
    },
  }
}

// Felter der vises, når et varenummer står flere gange i filen (Leverandører → "Vis og vælg")
export const describeItem = (it: NormalizedItem): DuplicateEntry => ({
  'Varenr.':     it.sku,
  'Navn':        it.name || null,
  'Indkøbspris': positive(it.purchase_price),
  'Vejl. pris':  positive(it.recommended_sales_price),
  'Lager':       it.stock_quantity ?? null,
  'EAN':         it.ean,
})

// ── Motoren ───────────────────────────────────────────────────────────────────

export type RunSupplierImportOptions = {
  supplierId: string
  source:     string                    // 'danbrit' … — billedkilde og logpræfiks
  items:      NormalizedItem[]          // HELE filen — motoren sorterer, fjerner dubletter og springer behandlede over
  options?:   Partial<RunContext>
  policy?:    DuplicatePolicy           // standard: kun helt ens linjer løses af sig selv
  stampStock?: boolean                  // filen har lagertal → supplier_stock_updated_at sættes (standard: ja, hvis nogen vare har lager)
  onProgress: (p: ImportEngineProgress) => void
}

const BATCH = 200

export async function runSupplierImport({
  supplierId, source, items, options = {}, policy, stampStock, onProgress,
}: RunSupplierImportOptions): Promise<void> {
  const supabase = createServiceClient()
  const { resume, deadline } = { ...NO_CHUNKING, ...options }

  const clean = items.filter(it => it.sku && it.sku.trim())
  const { products, total } = await prepareImportItems(supplierId, clean, it => it.sku, describeItem, { resume, policy })
  const stamp = stampStock ?? clean.some(it => it.stock_quantity != null)

  const importStart = resume ? new Date(resume.started_at) : new Date()
  let processed = resume?.processed ?? 0, matched = resume?.matched ?? 0, staged  = resume?.staged ?? 0
  let updated   = resume?.updated   ?? 0, skipped = resume?.skipped ?? 0, errors  = resume?.errors ?? 0
  let unchanged = resume?.unchanged ?? 0
  const errorLog: string[] = [...(resume?.error_log ?? [])]
  const fmt = (n: number) => n.toLocaleString('da-DK')

  onProgress({
    stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
    message: resume
      ? `Fortsætter (del ${resume.chunk + 1}) — ${fmt(products.length)} af ${fmt(total)} varer tilbage...`
      : `${fmt(total)} varer — starter matching...`,
  })

  const state = await loadImportState(supabase, supplierId)
  // Kendte brands (til brand pr. vare ud fra navnet) — mangler tabellen, sættes brand kun fra filen
  const { data: brandRows, error: brandErr } = await supabase.from('known_brands').select('id, name, aliases')
  if (brandErr) console.warn(`[${source}] kendte brands kunne ikke hentes: ${brandErr.message}`)
  const brands = ((brandRows ?? []) as KnownBrand[]).map(b => ({ ...b, aliases: b.aliases ?? [] }))
  const clock = batchClock(deadline)

  for (let i = 0; i < products.length; i += BATCH) {
    if (deadline && i > 0 && clock.timeUp()) {
      onProgress({
        stage: 'partial', total, processed, matched, staged, updated, skipped, errors,
        message: `${fmt(processed)} / ${fmt(total)} behandlet — fortsætter i næste del...`,
        cursor: { after_sku: products[i - 1].sku, processed, matched, updated, staged, skipped, unchanged, errors, error_log: errorLog, started_at: '', chunk: 0 },
      })
      return
    }
    const batch = products.slice(i, i + BATCH)
    const productByEan = await batchEanLookup(supabase, batch.flatMap(it => (it.ean ? [it.ean] : [])), supplierId)
    const writeItems = batch.map(it => toWriteItem(it, supplierId, it.ean ? (productByEan[it.ean] ?? null) : null, brands))

    const r = await writeBatch(supabase, state, writeItems, { supplierId, source, stampStock: stamp })
    processed += batch.length
    matched += r.matched; updated += r.updated; unchanged += r.unchanged; staged += r.staged; skipped += r.skipped; errors += r.errors
    errorLog.push(...r.errorLog)

    onProgress({
      stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
      message: `${fmt(processed)} / ${fmt(total)} — ${matched} matchet, ${updated} opdateret (${unchanged} uændrede), ${staged} til gennemgang`,
    })
  }

  // Sidste del: kørslen er nået alle varer
  const { error: syncErr } = await supabase.from('suppliers').update({ last_synced_at: new Date().toISOString() }).eq('id', supplierId)
  if (syncErr) {
    console.error(`[${source}] kunne ikke gemme sync-tidspunkt:`, syncErr.message)
    errorLog.push(`Kunne ikke gemme "Sidst synkret": ${syncErr.message}`)
  }
  await mergeSyncState(supplierId, { last_full_sync: new Date().toISOString(), last_import_errors: errorLog.slice(0, 500) })
  await flagRecentlyImportedForReview(supplierId, importStart, supabase)

  onProgress({
    stage: 'done', total, processed, matched, staged, updated, skipped, errors,
    message: `Færdig! ${matched} matchet · ${updated} opdateret (${unchanged} uændrede) · ${staged} afventer gennemgang · ${errors} fejl`
      + (syncErr ? ' — OBS: "Sidst synkret" kunne ikke gemmes' : ''),
  })
}
