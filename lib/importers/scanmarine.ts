import { createServiceClient } from '@/lib/supabase/server'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { batchEanLookup } from './ean-lookup'
import { loadImportState, writeBatch, type WriteItem } from './batch-writer'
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

  // Eksisterende rækker (leverandørvarer + Nye varer) med fingeraftryk
  const state = await loadImportState(supabase, SUPPLIER_ID)

  const BATCH = 200
  const importStart = new Date()
  let processed = 0, matched = 0, staged = 0, updated = 0, errors = 0, unchanged = 0
  const errorLog: string[] = []

  for (let i = 0; i < products.length; i += BATCH) {
    const batch = products.slice(i, i + BATCH)

    // Batch EAN-opslag
    const eans = batch.map(p => p.ean_number).filter(Boolean)
    const productByEan = await batchEanLookup(supabase, eans, SUPPLIER_ID)

    const items: WriteItem[] = batch.map(p => {
      const ean    = p.ean_number || null
      const images = p.product_photo
        ? [{ url: p.product_photo, alt: p.product_name, is_primary: true }]
        : []

      return {
        sku:   p.product_number,
        match: ean ? (productByEan[ean] ?? null) : null,
        supplier: {
          supplier_id:             SUPPLIER_ID,
          supplier_sku:            p.product_number,
          supplier_product_name:   p.product_name,
          purchase_price:          null,                   // Scanmarine opgiver ikke indkøbspris
          recommended_sales_price: p.product_price,
          supplier_stock_quantity: p.stock,
          supplier_stock_reserved: 0,
          item_status:             p.stock > 0 ? 'active' : 'out_of_stock',
          supplier_images:         images,
          supplier_discount_pct:   p.product_discount ?? null,
          extra_data: {
            ean,
            short_description: p.product_s_desc || null,
            description:       p.product_desc   || null,
            weight:            p.weight,
          },
          variant_id: null,
          is_active:  true,
        },
        images,
        enrich: {
          dimensions:   { weight: p.weight ?? null },
          descriptions: {
            description:       p.product_desc   || null,
            short_description: p.product_s_desc || null,
          },
        },
        staging: {
          raw: {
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
          },
          name: p.product_name, ean,
        },
      }
    })

    const r = await writeBatch(supabase, state, items, { supplierId: SUPPLIER_ID, source: 'scanmarine' })
    processed += batch.length
    matched += r.matched; updated += r.updated; unchanged += r.unchanged; staged += r.staged; errors += r.errors
    errorLog.push(...r.errorLog)

    onProgress({
      stage: 'importing', total, processed, matched, staged, updated, errors,
      message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret (${unchanged} uændrede), ${staged} til gennemgang`,
    })
  }
  // Opdater last_synced_at + gem fejllog
  await supabase.from('suppliers').update({ last_synced_at: new Date().toISOString() }).eq('id', SUPPLIER_ID)
  await mergeSyncState(SUPPLIER_ID, { last_import_errors: errorLog.slice(0, 500) })

  await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

  onProgress({
    stage: 'done', total, processed, matched, staged, updated, errors,
    message: `Færdig! ${matched} matchet · ${updated} opdateret (${unchanged} uændrede) · ${staged} afventer gennemgang · ${errors} fejl`,
  })
}
