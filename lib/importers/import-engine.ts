/**
 * import-engine.ts — Fælles import-motor til alle leverandørers datafeed
 *
 * Leverandørens feed-parser leverer en liste af `NormalizedItem`.
 * Motoren håndterer al databaselogik:
 *   - preload eksisterende product_suppliers + staging (pagineret, undgår 1000-rækkegrænsen)
 *   - batch EAN-opslag mod products
 *   - upsert product_suppliers (match) eller supplier_product_staging (ingen match)
 *   - enrichment af matchede produkter (beskrivelser, dimensioner, kategorier, billeder)
 *   - opdelt kørsel med batchClock (deadline)
 *   - markering af staging-rækker som matched
 *   - flagRecentlyImportedForReview efter kørsel
 *
 * Leverandørens importer behøver kun:
 *   1. Hente + parse filen
 *   2. Mappe hvert item til NormalizedItem
 *   3. Kalde runSupplierImport()
 *
 * Tilføj aldrig hardkodet supplier-specifik logik her — brug NormalizedItem.extra_data til det.
 */

import { createServiceClient } from '@/lib/supabase/server'
import { stockQty, batchClock, type RunContext, NO_CHUNKING, type ImportCursor } from '@/lib/import-run'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { syncImagesToProduct } from './image-sync'
import { enrichMatchedProduct, type ProductEnrichmentData } from './product-enrichment'
import { batchEanLookup } from './ean-lookup'

type Supabase = ReturnType<typeof createServiceClient>

// ── Normaliseret vare-format ──────────────────────────────────────────────────

/**
 * Det format alle leverandørers feed-parsere leverer til motoren.
 *
 * Priser:
 *   purchase_price          — indkøbspris EKSKL. moms (null hvis ikke i feed)
 *   recommended_sales_price — vejl. udsalgspris INKL. moms (bruges direkte som salgspris)
 *
 * Lager:
 *   stock_quantity — brug stockQty() fra lib/import-run til at normalisere leverandørens tal
 *
 * Kategorier:
 *   categories — leverandørens egne kategorier, gemmes i raw_data.categories (liste, øverst først).
 *   Bruges til kategori-læring (supplier_category_map) og Saml ens varer.
 *   Placering i vores træ sker ALDRIG automatisk — kun via Saml ens varer.
 */
export type NormalizedItem = {
  // Identifikation
  sku:           string               // leverandørens varenummer (bruges som normalized_sku)
  ean:           string | null        // EAN/GTIN til match mod products

  // Priser
  purchase_price:          number | null  // ekskl. moms
  recommended_sales_price: number | null  // inkl. moms

  // Lager (null = ikke i feed, brug stockQty() til at normalisere)
  stock_quantity:  number | null
  stock_reserved?: number

  // Produktdata
  name:          string               // leverandørens produktnavn
  description?:  string | null
  short_description?: string | null
  manufacturer_sku?: string | null    // producentens varenummer
  brand?:        string | null
  unit?:         string | null
  unit_size?:    number | null

  // Dimensioner
  weight_kg?:    number | null
  length_mm?:    number | null
  width_mm?:     number | null
  height_mm?:    number | null

  // Kategorier (leverandørens egne — gemmes i raw_data, lært til vores træ)
  categories?:   string[]

  // Varianter
  parent_sku?:   string | null
  grandparent_sku?: string | null
  variant_attributes?: Array<{ name: string; value: string }>

  // Billeder og filer
  images?: Array<{ url: string; alt?: string; is_primary?: boolean }>
  files?:  Array<{ url: string; name: string; type: string }>

  // Tilbehør / relaterede varer (leverandørers SKUs)
  accessories_skus?: string[]
  related_skus?:     string[]

  // Minimum-ordrekvantum
  moq?: number | null

  // Leverandørspecifikt — gemmes i extra_data, tolkes ikke af motoren
  extra_data?: Record<string, unknown>
}

// ── Progress-format ───────────────────────────────────────────────────────────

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

type ProgressCallback = (p: ImportEngineProgress) => void

// ── Hjælpefunktioner ──────────────────────────────────────────────────────────

async function preloadSupplierRows(supabase: Supabase, supplierId: string) {
  const rows: { id: string; supplier_sku: string; product_id: string; priority: number; supplier_files: unknown }[] = []
  for (let page = 0; ; page++) {
    const { data } = await supabase.from('product_suppliers')
      .select('id, supplier_sku, product_id, priority, supplier_files')
      .eq('supplier_id', supplierId)
      .range(page * 1000, page * 1000 + 999)
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < 1000) break
  }
  return Object.fromEntries(rows.map(r => [r.supplier_sku, r]))
}

async function preloadStagingRows(supabase: Supabase, supplierId: string) {
  const rows: { id: string; normalized_sku: string; status: string }[] = []
  for (let page = 0; ; page++) {
    const { data } = await supabase.from('supplier_product_staging')
      .select('id, normalized_sku, status')
      .eq('supplier_id', supplierId)
      .range(page * 1000, page * 1000 + 999)
    if (!data || data.length === 0) break
    rows.push(...data)
    if (data.length < 1000) break
  }
  return Object.fromEntries(rows.map(r => [r.normalized_sku, r]))
}

// ── Hoved-motor ───────────────────────────────────────────────────────────────

export type RunSupplierImportOptions = {
  supplierId:    string
  supplierName:  string   // til fejlbeskeder og image-sync
  items:         NormalizedItem[]
  total:         number   // det totale antal (kan afvige fra items.length ved opdelt kørsel)
  options?:      Partial<RunContext>
  imageTag?:     string   // tag til syncImagesToProduct (fx 'kaphorn', 'seldon') — standard: leverandørens navn i lowercase
  onProgress:    ProgressCallback
}

/**
 * Kør import af en normaliseret item-liste mod databasen.
 *
 * Opdelt kørsel: sæt options.deadline og options.resume (fra RunContext).
 * Når deadline nærmer sig, sendes 'partial' med en cursor, og funktionen returnerer.
 * Næste kørsel starter med den samme items-liste og resume-cursor.
 */
export async function runSupplierImport({
  supplierId,
  supplierName,
  items,
  total,
  options = {},
  imageTag,
  onProgress,
}: RunSupplierImportOptions): Promise<void> {
  const supabase = createServiceClient()
  const { resume, deadline } = { ...NO_CHUNKING, ...options }

  const tag = imageTag ?? supplierName.toLowerCase().replace(/[^a-z0-9]/g, '')

  const importStart = resume ? new Date(resume.started_at) : new Date()
  let processed = resume?.processed ?? 0
  let matched   = resume?.matched   ?? 0
  let staged    = resume?.staged    ?? 0
  let updated   = resume?.updated   ?? 0
  let skipped   = resume?.skipped   ?? 0
  let errors    = resume?.errors    ?? 0
  const errorLog: string[] = [...(resume?.error_log ?? [])]

  // Preload eksisterende rækker (kræves for idempotens + priority-bevarelse)
  const existingBySku     = await preloadSupplierRows(supabase, supplierId)
  const existingStaging   = await preloadStagingRows(supabase, supplierId)

  const BATCH = 50
  const clock = batchClock(deadline)

  for (let i = 0; i < items.length; i += BATCH) {
    // Opdelt kørsel: tid ved at løbe ud
    if (deadline && i > 0 && clock.timeUp()) {
      onProgress({
        stage: 'partial', total, processed, matched, staged, updated, skipped, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} behandlet — fortsætter i næste del...`,
        cursor: {
          after_sku:  items[i - 1].sku,
          processed, matched, updated, staged, skipped, errors,
          error_log:  errorLog,
          started_at: '',   // sættes af trackImport
          chunk:      0,    // sættes af trackImport
        },
      })
      return
    }

    const batch = items.slice(i, i + BATCH)

    // Batch EAN-opslag
    const eans = batch.map(item => item.ean).filter((e): e is string => !!e)
    const productByEan = await batchEanLookup(supabase, eans, supplierId)

    for (const item of batch) {
      if (!item.sku) { processed++; continue }

      const match    = item.ean ? (productByEan[item.ean] ?? null) : null
      const existing = existingBySku[item.sku]

      const supplierData = {
        supplier_id:             supplierId,
        supplier_sku:            item.sku,
        supplier_product_name:   item.name,
        purchase_price:          item.purchase_price          ?? null,
        recommended_sales_price: item.recommended_sales_price ?? null,
        supplier_stock_quantity: item.stock_quantity != null ? stockQty(item.stock_quantity) : null,
        supplier_stock_reserved: item.stock_reserved ?? 0,
        item_status:             item.stock_quantity != null
                                   ? (stockQty(item.stock_quantity) > 0 ? 'active' : 'out_of_stock')
                                   : 'active',
        supplier_images:         item.images ?? [],
        supplier_files:          item.files  ?? [],
        manufacturer_sku:        item.manufacturer_sku        ?? null,
        supplier_parent_sku:     item.parent_sku              ?? null,
        supplier_grandparent_sku: item.grandparent_sku        ?? null,
        supplier_variant_attributes: item.variant_attributes?.length ? item.variant_attributes : null,
        accessories_skus:        item.accessories_skus?.length ? item.accessories_skus : null,
        related_skus:            item.related_skus?.length    ? item.related_skus    : null,
        unit:                    item.unit                    ?? null,
        moq:                     item.moq                     ?? null,
        extra_data: {
          ean:        item.ean,
          unit_size:  item.unit_size ?? null,
          brand:      item.brand     ?? null,
          categories: item.categories ?? [],
          ...item.extra_data,
        },
        variant_id: null,
        is_active:  true,
      }

      const enrichData: ProductEnrichmentData = {
        dimensions: {
          weight: item.weight_kg ?? null,
          length: item.length_mm != null ? item.length_mm / 1000 : null,
          width:  item.width_mm  != null ? item.width_mm  / 1000 : null,
          height: item.height_mm != null ? item.height_mm / 1000 : null,
        },
        descriptions: {
          description:       item.description       ?? null,
          short_description: item.short_description ?? null,
        },
        categories:        item.categories ?? [],
        manufacturerSku:   item.manufacturer_sku    ?? null,
        variantAttributes: item.variant_attributes  ?? [],
      }

      if (match) {
        // ── Match: opdatér product_suppliers ──
        if (existing) {
          const { error } = await supabase.from('product_suppliers')
            .update({
              ...supplierData,
              priority: existing.priority,
              supplier_stock_updated_at: new Date().toISOString(),
            })
            .eq('id', existing.id)

          if (error) {
            errors++
            errorLog.push(`update ${item.sku}: ${error.message}`)
          } else {
            updated++
            await Promise.all([
              item.images?.length
                ? syncImagesToProduct(match.productId, item.images.map(img => ({ url: img.url, alt: img.alt ?? item.name, is_primary: img.is_primary ?? false })), tag, supabase)
                : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            const sRow = existingStaging[item.sku]
            if (sRow && ['pending_review', 'needs_review'].includes(sRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', sRow.id)
            }
          }
        } else {
          const { error } = await supabase.from('product_suppliers')
            .insert({ ...supplierData, product_id: match.productId, variant_id: match.variantId, priority: 1 })

          if (error) {
            errors++
            errorLog.push(`insert ${item.sku}: ${error.message}`)
          } else {
            matched++
            await Promise.all([
              item.images?.length
                ? syncImagesToProduct(match.productId, item.images.map(img => ({ url: img.url, alt: img.alt ?? item.name, is_primary: img.is_primary ?? false })), tag, supabase)
                : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            const sRow = existingStaging[item.sku]
            if (sRow && ['pending_review', 'needs_review'].includes(sRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', sRow.id)
            }
          }
        }
      } else {
        // ── Ingen match: upsert staging ──
        const stagingRow = existingStaging[item.sku]

        // Varer der allerede er håndteret (matched/dismissed/approved) opdateres kun med nye data
        if (stagingRow && stagingRow.status !== 'pending_review') {
          await supabase.from('supplier_product_staging')
            .update({ raw_data: { ...supplierData, ...item, supplier_data: supplierData }, updated_at: new Date().toISOString() })
            .eq('id', stagingRow.id)
          skipped++
          processed++
          continue
        }

        const stagingUpsert = {
          supplier_id:          supplierId,
          raw_data: {
            supplier_sku:            item.sku,
            supplier_product_name:   item.name,
            purchase_price:          item.purchase_price,
            recommended_sales_price: item.recommended_sales_price,
            manufacturer_sku:        item.manufacturer_sku,
            supplier_parent_sku:     item.parent_sku,
            supplier_grandparent_sku: item.grandparent_sku,
            supplier_variant_attributes: item.variant_attributes?.length ? item.variant_attributes : null,
            accessories_skus:        item.accessories_skus,
            related_skus:            item.related_skus,
            supplier_images:         item.images,
            supplier_files:          item.files,
            short_description:       item.short_description,
            description:             item.description,
            weight_kg:               item.weight_kg,
            categories:              item.categories ?? [],
            brand:                   item.brand,
            unit:                    item.unit,
            unit_size:               item.unit_size,
            ean:                     item.ean,
            ...item.extra_data,
          },
          normalized_name:      item.name || null,
          normalized_ean:       item.ean  || null,
          normalized_sku:       item.sku,
          normalized_unit:      item.unit        ?? null,
          normalized_unit_size: item.unit_size   ?? null,
          match_suggestions:    [],
          status:               stagingRow ? stagingRow.status : 'pending_review',
          updated_at:           new Date().toISOString(),
        }

        const { error } = stagingRow
          ? await supabase.from('supplier_product_staging').update(stagingUpsert).eq('id', stagingRow.id)
          : await supabase.from('supplier_product_staging').insert(stagingUpsert)

        if (error) {
          errors++
          errorLog.push(`staging ${item.sku}: ${error.message}`)
        } else {
          staged++
        }
      }

      processed++
    }

    onProgress({
      stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
      message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet · ${updated} opdateret · ${staged} til gennemgang`,
    })
  }

  // Kørsel færdig — opdatér last_synced_at og kør review-tjek
  const { data: supplier } = await supabase.from('suppliers').select('sync_state').eq('id', supplierId).single()
  await supabase.from('suppliers')
    .update({
      last_synced_at: new Date().toISOString(),
      sync_state: { ...(supplier?.sync_state ?? {}), last_product_sync: new Date().toISOString() },
    })
    .eq('id', supplierId)

  await flagRecentlyImportedForReview(supplierId, importStart, supabase)

  onProgress({
    stage: 'done', total, processed, matched, staged, updated, skipped, errors,
    message: `Færdig! ${matched} matchet · ${updated} opdateret · ${staged} afventer gennemgang · ${errors} fejl`,
  })
}
