import { createServiceClient } from '@/lib/supabase/server'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { syncImagesToProduct } from './image-sync'
import { enrichMatchedProduct } from './product-enrichment'
import { batchEanLookup, type EanMatch } from './ean-lookup'
import { mergeSyncState } from '@/lib/import-run'

const API_URL = 'https://scanmarine.dk/api/produkter'

type ScanmarineProduct = {
  product_number:   string
  product_name:     string
  product_price:    number | null   // dansk format: "355,00" → 355
  product_s_desc:   string
  product_desc:     string
  product_photo:    string
  product_discount: number | null
  ean_number:       string
  weight:           number | null
  stock:            number
  categories:       string[]        // fra en evt. kategori-kolonne (se CATEGORY_COLUMN)
}

// Scanmarines CSV har (pr. december 2026) ikke vist en kategori-kolonne. Kommer der en, bruges den automatisk:
// kolonner hvis navn ligner kategori/varegruppe, samlet til en sti ("Fortøjning > Fendere"). Filens kolonner
// gemmes i sync_state.feed_columns og vises på Leverandørkategorier.
const CATEGORY_COLUMN = /categor|kategori|gruppe|group/i

export type ScanmarineImportProgress = {
  stage:     'fetching' | 'parsing' | 'importing' | 'done' | 'error'
  total:     number
  processed: number
  matched:   number
  staged:    number
  updated:   number
  errors:    number
  message:   string
}

type ProgressCallback = (p: ScanmarineImportProgress) => void

// Dansk talformat → number: "355,00" → 355, "1.234,56" → 1234.56
function parseDanishNumber(val: string): number | null {
  if (!val || val.trim() === '') return null
  const cleaned = val.trim().replace(/\./g, '').replace(',', '.')
  const n = parseFloat(cleaned)
  return isNaN(n) ? null : n
}

// Parse semikolon-separeret CSV med multi-linje felter i anførselstegn
function parseCsv(text: string): { products: ScanmarineProduct[]; columns: string[] } {
  const results: ScanmarineProduct[] = []

  // Fjern Windows line endings
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

  // Manuel CSV-parser der håndterer quoted multi-linje felter
  let pos = 0
  const len = normalized.length

  function readField(): string {
    if (pos >= len) return ''

    if (normalized[pos] === '"') {
      // Quoted field
      pos++ // skip opening quote
      let field = ''
      while (pos < len) {
        if (normalized[pos] === '"') {
          if (normalized[pos + 1] === '"') {
            // Escaped quote
            field += '"'
            pos += 2
          } else {
            // End of quoted field
            pos++ // skip closing quote
            break
          }
        } else {
          field += normalized[pos]
          pos++
        }
      }
      return field
    } else {
      // Unquoted field — læs til ; eller newline
      let field = ''
      while (pos < len && normalized[pos] !== ';' && normalized[pos] !== '\n') {
        field += normalized[pos]
        pos++
      }
      return field
    }
  }

  function readRow(): string[] | null {
    if (pos >= len) return null
    const fields: string[] = []
    while (pos < len) {
      fields.push(readField())
      if (pos < len && normalized[pos] === ';') {
        pos++ // skip separator
      } else {
        // Newline eller end of file
        if (pos < len && normalized[pos] === '\n') pos++
        break
      }
    }
    return fields.length > 0 ? fields : null
  }

  // Læs header-række
  const header = readRow()
  if (!header) return { products: results, columns: [] }

  const idx: Record<string, number> = {}
  header.forEach((h, i) => { idx[h.trim()] = i })
  const catCols = header.map(h => h.trim()).filter(h => CATEGORY_COLUMN.test(h) && !/discount|price/i.test(h))

  // Læs data-rækker
  while (pos < len) {
    // Skip tomme linjer
    if (normalized[pos] === '\n') { pos++; continue }

    const row = readRow()
    if (!row || row.length < 2) continue

    const get = (key: string) => (row[idx[key]] ?? '').trim()

    const ean = get('ean_number')
    const sku = get('product_number')
    if (!sku) continue  // Skip rækker uden varenummer

    results.push({
      product_number:   sku,
      product_name:     get('product_name'),
      product_price:    parseDanishNumber(get('product_price')),
      product_s_desc:   get('product_s_desc'),
      product_desc:     get('product_desc'),
      product_photo:    get('product_photo'),
      product_discount: parseDanishNumber(get('product_discount')),
      ean_number:       ean,
      weight:           parseDanishNumber(get('weight')),
      stock:            parseInt(get('stock') || '0', 10) || 0,
      categories:       catCols.flatMap(c => get(c).split(/\s*(?:>|\/|\|)\s*/)).map(x => x.trim()).filter(Boolean),
    })
  }

  return { products: results, columns: header.map(h => h.trim()) }
}

export async function importScanmarine(
  onProgress: ProgressCallback,
): Promise<void> {
  const supabase = createServiceClient()

  // Hent leverandør-ID
  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id')
    .eq('name', 'Scanmarine')
    .single()

  if (supErr || !supplier) throw new Error(`Scanmarine leverandør ikke fundet: ${supErr?.message}`)
  const SUPPLIER_ID = supplier.id as string

  onProgress({
    stage: 'fetching', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, errors: 0,
    message: 'Henter CSV fra Scanmarine...',
  })

  const resp = await fetch(API_URL, { signal: AbortSignal.timeout(30_000) })
  if (!resp.ok) throw new Error(`Scanmarine HTTP fejl: ${resp.status}`)

  const csvText = await resp.text()

  onProgress({
    stage: 'parsing', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, errors: 0,
    message: 'Parser CSV...',
  })

  const parsed = parseCsv(csvText)
  let products = parsed.products
  await mergeSyncState(SUPPLIER_ID, { feed_columns: parsed.columns, feed_columns_at: new Date().toISOString() })

  const total = products.length

  onProgress({
    stage: 'importing', total, processed: 0, matched: 0,
    staged: 0, updated: 0, errors: 0,
    message: `${total.toLocaleString('da-DK')} produkter fundet — starter matching...`,
  })

  // Hent eksisterende product_suppliers for Scanmarine
  const existingSpRows: { id: string; supplier_sku: string; product_id: string; priority: number }[] = []
  for (let p = 0; ; p++) {
    const { data } = await supabase.from('product_suppliers')
      .select('id, supplier_sku, product_id, priority')
      .eq('supplier_id', SUPPLIER_ID)
      .range(p * 1000, p * 1000 + 999)
    if (!data || data.length === 0) break
    existingSpRows.push(...data)
    if (data.length < 1000) break
  }

  const existingBySku = Object.fromEntries(
    existingSpRows.map(r => [r.supplier_sku, r])
  )

  // Hent eksisterende staging-rækker
  const existingStagingRows: { id: string; normalized_sku: string; status: string }[] = []
  for (let p = 0; ; p++) {
    const { data } = await supabase.from('supplier_product_staging')
      .select('id, normalized_sku, status')
      .eq('supplier_id', SUPPLIER_ID)
      .range(p * 1000, p * 1000 + 999)
    if (!data || data.length === 0) break
    existingStagingRows.push(...data)
    if (data.length < 1000) break
  }

  const existingStaging = Object.fromEntries(
    existingStagingRows.map(r => [r.normalized_sku, r])
  )

  const BATCH = 100
  const importStart = new Date()
  let processed = 0, matched = 0, staged = 0, updated = 0, errors = 0
  const errorLog: string[] = []

  for (let i = 0; i < products.length; i += BATCH) {
    const batch = products.slice(i, i + BATCH)

    // Batch EAN-opslag
    const eans = batch.map(p => p.ean_number).filter(Boolean)
    const productByEan = await batchEanLookup(supabase, eans, SUPPLIER_ID)

    const ops: Promise<void>[] = []

    for (const p of batch) {
      const ean    = p.ean_number || null
      const images = p.product_photo
        ? [{ url: p.product_photo, alt: p.product_name, is_primary: true }]
        : []

      const supplierData = {
        supplier_id:             SUPPLIER_ID,
        supplier_sku:            p.product_number,
        supplier_product_name:   p.product_name,
        purchase_price:          null,                   // Scanmarine opgiver ikke indkøbspris
        recommended_sales_price: p.product_price,
        supplier_stock_quantity: p.stock,
        supplier_stock_reserved: 0,
        item_status:             p.stock > 0 ? 'active' : 'out_of_stock',
        supplier_images:         images,
        // Nye dedikerede kolonner
        supplier_discount_pct:   p.product_discount ?? null,
        extra_data: {
          ean,
          short_description: p.product_s_desc || null,
          description:       p.product_desc   || null,
          weight:            p.weight,
        },
        variant_id: null,
        is_active:  true,
      }

      const match = ean ? (productByEan[ean] ?? null) : null

      processed++

      if (match) {
        const existing = existingBySku[p.product_number]

        const enrichData = {
          dimensions:   { weight: p.weight ?? null },
          descriptions: {
            description:       p.product_desc   || null,
            short_description: p.product_s_desc || null,
          },
        }

        if (existing) {
          updated++
          ops.push(Promise.resolve(
            supabase.from('product_suppliers').update({ ...supplierData, priority: existing.priority }).eq('id', existing.id)
          ).then(async ({ error }) => {
            if (error) { const msg = `update ps sku=${p.product_number}: ${error.message}`; console.error('[scanmarine]', msg); errorLog.push(msg); errors++; updated--; return }
            await Promise.all([
              images.length > 0 ? syncImagesToProduct(match.productId, images, 'scanmarine', supabase) : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            // Ryd op: marker staging-række som matched hvis den stadig afventer
            const stagingRow = existingStaging[p.product_number]
            if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', stagingRow.id)
            }
          }))
        } else {
          matched++
          ops.push(Promise.resolve(
            supabase.from('product_suppliers').insert({ ...supplierData, product_id: match.productId, variant_id: match.variantId, priority: 1 })
          ).then(async ({ error }) => {
            if (error) { const msg = `insert ps sku=${p.product_number}: ${error.message}`; console.error('[scanmarine]', msg); errorLog.push(msg); errors++; matched--; return }
            await Promise.all([
              images.length > 0 ? syncImagesToProduct(match.productId, images, 'scanmarine', supabase) : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            // Ryd op: marker staging-række som matched hvis den stadig afventer
            const stagingRow = existingStaging[p.product_number]
            if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', stagingRow.id)
            }
          }))
        }
      } else {
        // Ingen match → staging
        const stagingRow = existingStaging[p.product_number]

        const scanRawData = {
          supplier_sku:            p.product_number,
          supplier_product_name:   p.product_name,
          purchase_price:          null,
          recommended_sales_price: p.product_price,
          supplier_stock_quantity: p.stock,
          supplier_discount_pct:   p.product_discount ?? null,
          supplier_images:         images,
          short_description:       p.product_s_desc || null,
          description:             p.product_desc   || null,
          weight:                  p.weight,
          ean,
          ...(p.categories.length ? { categories: p.categories } : {}),
        }

        if (stagingRow && stagingRow.status !== 'pending_review') {
          // Allerede behandlet — opdater kun rådata
          ops.push(Promise.resolve(
            supabase.from('supplier_product_staging')
              .update({ raw_data: scanRawData, updated_at: new Date().toISOString() })
              .eq('id', stagingRow.id)
          ).then(({ error }) => { if (error) { const msg = `update staging sku=${p.product_number}: ${error.message}`; console.error('[scanmarine]', msg); errorLog.push(msg); errors++ } }))
        } else {
          const stagingUpsertRow = {
            supplier_id:          SUPPLIER_ID,
            raw_data:             scanRawData,
            normalized_name:      p.product_name,
            normalized_ean:       ean,
            normalized_sku:       p.product_number,
            normalized_unit:      null,
            normalized_unit_size: null,
            match_suggestions:    [],
            status:               stagingRow ? stagingRow.status : 'pending_review',
            updated_at:           new Date().toISOString(),
          }

          staged++
          ops.push(Promise.resolve(
            stagingRow
              ? supabase.from('supplier_product_staging').update(stagingUpsertRow).eq('id', stagingRow.id)
              : supabase.from('supplier_product_staging').insert(stagingUpsertRow)
          ).then(({ error }) => { if (error) { const msg = `upsert staging sku=${p.product_number}: ${error.message}`; console.error('[scanmarine]', msg); errorLog.push(msg); errors++; staged-- } }))
        }
      }
    }

    await Promise.all(ops)

    onProgress({
      stage: 'importing', total, processed, matched, staged, updated, errors,
      message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret, ${staged} til gennemgang`,
    })
  }

  // Opdater last_synced_at + gem fejllog
  const { data: supRow } = await supabase.from('suppliers').select('sync_state').eq('id', SUPPLIER_ID).single()
  const existingState = (supRow?.sync_state ?? {}) as Record<string, unknown>
  await supabase
    .from('suppliers')
    .update({ last_synced_at: new Date().toISOString(), sync_state: { ...existingState, last_import_errors: errorLog.slice(0, 500) } })
    .eq('id', SUPPLIER_ID)

  await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

  onProgress({
    stage: 'done', total, processed, matched, staged, updated, errors,
    message: `Færdig! ${matched} matchet · ${updated} opdateret · ${staged} afventer gennemgang · ${errors} fejl`,
  })
}
