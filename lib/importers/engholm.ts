import { createServiceClient } from '@/lib/supabase/server'
import { normalizeUnit, resolveUnit } from './unit-normalizer'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { syncImagesToProduct } from './image-sync'
import { enrichMatchedProduct } from './product-enrichment'
import { batchEanLookup, type EanMatch } from './ean-lookup'
import { mergeSyncState, prepareImportItems, NO_CHUNKING, type ImportCursor, type RunContext, sameProductCheapest, batchClock, stockQty } from '@/lib/import-run'

const SUPPLIER_ID = '37d879e5-c0f7-48ae-b514-168264c80f9f'
const API_URL     = 'https://www.engholm.dk/api/products'
// Nøglen ligger i miljøet (Vercel → Environment Variables), aldrig i koden
const apiKey = () => {
  const k = process.env.ENGHOLM_API_KEY?.trim()
  if (!k) throw new Error('ENGHOLM_API_KEY mangler i miljøet — sæt den i Vercel under Environment Variables')
  return k
}

type EngholmProduct = {
  sku:           string
  gtin:          string
  nautiskVarenr: string
  grouping:      string
  title:         string
  description:   string
  unit:          string
  stock:         number
  retail:        number
  price:         number
  lastUpdate:    string
  category:      string
  image:         string
  details:       Record<string, string>
}

export type EngholmImportProgress = {
  stage:         'fetching' | 'importing' | 'partial' | 'done' | 'error'
  total:         number
  processed:     number
  matched:       number  // tilknyttet eksisterende produkt
  staged:        number  // lagt i staging til gennemgang
  updated:       number  // opdateret eksisterende product_supplier
  errors:        number
  message:       string
  cursor?:       ImportCursor  // kun ved 'partial': hvor næste del skal fortsætte
}

type ProgressCallback = (p: EngholmImportProgress) => void

// Decode HTML entities (&#229; → å osv.)
function decode(str: string): string {
  if (!str) return ''
  return str
    .replace(/&#229;/g, 'å').replace(/&#230;/g, 'æ').replace(/&#248;/g, 'ø')
    .replace(/&#197;/g, 'Å').replace(/&#198;/g, 'Æ').replace(/&#216;/g, 'Ø')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&#\d+;/g, '')
    .trim()
}

function decodeDetails(details: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(details ?? {})) out[decode(k)] = decode(String(v))
  return out
}

function parseCategories(cat: string): string[] {
  if (!cat) return []
  return cat.split('>').map(c => c.trim()).filter(Boolean)
}

// ── Fuzzy match mod eksisterende produkter via pg_trgm ──
async function findFuzzyMatches(
  supabase: ReturnType<typeof createServiceClient>,
  name: string,
  ean: string | null,
): Promise<{ product_id: string; product_name: string; score: number; match_field: string }[]> {
  const suggestions: { product_id: string; product_name: string; score: number; match_field: string }[] = []

  // Eksakt EAN-match (høj tillid)
  if (ean) {
    const { data } = await supabase
      .from('products')
      .select('id, name')
      .eq('ean', ean)
      .limit(1)
    if (data && data.length > 0) {
      suggestions.push({ product_id: data[0].id, product_name: data[0].name, score: 1.0, match_field: 'ean' })
      return suggestions // EAN-match er definitivt — ingen grund til fuzzy
    }
  }

  // Fuzzy navn-match via PostgreSQL trigram similarity
  // Kræver pg_trgm extension + idx_products_name_trgm index (migration 002)
  const { data: fuzzy } = await supabase.rpc('fuzzy_product_search', { search_name: name, min_score: 0.35 })

  if (fuzzy && fuzzy.length > 0) {
    for (const row of fuzzy.slice(0, 5)) {
      suggestions.push({
        product_id:   row.id,
        product_name: row.name,
        score:        parseFloat(row.score),
        match_field:  'name',
      })
    }
  }

  return suggestions
}

export async function importEngholm(
  onProgress: ProgressCallback,
  options: Partial<RunContext> = {}
): Promise<void> {
  const supabase = createServiceClient()
  const { resume, deadline } = { ...NO_CHUNKING, ...options }

  onProgress({
    stage: 'fetching', total: 0, processed: 0, matched: 0, staged: 0, updated: 0, errors: 0,
    message: 'Henter produkter fra Engholm API...',
  })

  // ── 1. Hent alle produkter fra Engholm ──
  const resp = await fetch(API_URL, {
    headers: { 'ApiKey': apiKey() },
    signal:  AbortSignal.timeout(60_000),
  })
  if (!resp.ok) throw new Error(`Engholm API fejl: ${resp.status}`)

  const json = await resp.json() as { success: boolean; products: EngholmProduct[] }
  if (!json.success) throw new Error('Engholm API returnerede success: false')

  // Med og uden H (bagkort/hænger) er samme vare for butikken: findes både "20645100" og "20645100H",
  // behandles H-linjen under nummeret uden H (dublet-reglen nedenfor vælger den billigste).
  // Findes kun H-nummeret, beholdes det — det er så det nummer, Engholm sælger varen under.
  const plain = new Set(json.products.map(p => p.sku))
  const all = json.products.map(p => {
    const base = /^(\d+)H$/i.exec(p.sku)?.[1]
    return base && plain.has(base) ? { ...p, sku: base, origSku: p.sku } : p
  })

  // Sorteret efter varenummer, hvert varenummer én gang — en fortsat kørsel springer de behandlede over
  const { products, total } = await prepareImportItems(SUPPLIER_ID, all, p => p.sku, p => ({
    'Varenr.':      (p as EngholmProduct & { origSku?: string }).origSku ?? p.sku,   // Engholms eget nr. (med H, hvis linjen er lagt sammen)
    'Navn':         decode(p.title),
    'Indkøbspris':  p.price  > 0 ? p.price  : null,
    'Vejl. pris':   p.retail > 0 ? p.retail : null,
    'Enhed':        p.unit || null,
    'Lager':        p.stock ?? null,
    'Sidst ændret': p.lastUpdate || null,
    'EAN':          p.gtin || null,
  }), { resume, policy: sameProductCheapest('Indkøbspris',
    'Med/uden bagkort (H) er samme vare — den billigste indkøbspris bruges', { mustMatch: ['EAN'], stockKey: 'Lager' }) })
  onProgress({
    stage: 'importing', total, processed: resume?.processed ?? 0, matched: resume?.matched ?? 0,
    staged: resume?.staged ?? 0, updated: resume?.updated ?? 0, errors: resume?.errors ?? 0,
    message: resume
      ? `Fortsætter (del ${resume.chunk + 1}) — ${products.length.toLocaleString('da-DK')} af ${total.toLocaleString('da-DK')} produkter tilbage...`
      : `${total.toLocaleString('da-DK')} produkter hentet — starter matching...`,
  })

  // ── 2. Hent eksisterende product_suppliers for Engholm (til priority-bevarelse) ──
  const existingSupplierRows: { id: string; supplier_sku: string; product_id: string; priority: number }[] = []
  for (let p = 0; ; p++) {
    const { data } = await supabase.from('product_suppliers')
      .select('id, supplier_sku, product_id, priority')
      .eq('supplier_id', SUPPLIER_ID)
      .range(p * 1000, p * 1000 + 999)
    if (!data || data.length === 0) break
    existingSupplierRows.push(...data)
    if (data.length < 1000) break
  }

  const existingBySku = Object.fromEntries(
    existingSupplierRows.map(r => [r.supplier_sku, r])
  )

  // ── 3. Hent eksisterende staging-rækker (til idempotens) ──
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

  // ── 4. Importer i batches ──
  const BATCH = 50   // mange parallelle databasekald pr. vare — mindre batches holder hver del under Vercels 5 min
  const importStart = resume ? new Date(resume.started_at) : new Date()
  let processed = resume?.processed ?? 0, matched = resume?.matched ?? 0, staged = resume?.staged ?? 0
  let updated   = resume?.updated   ?? 0, errors  = resume?.errors  ?? 0
  const errorLog: string[] = [...(resume?.error_log ?? [])]

  const clock = batchClock(deadline)
  for (let i = 0; i < products.length; i += BATCH) {
    // Tiden er ved at løbe ud — gem hvor vi er nået til, så næste del fortsætter herfra
    const timeUp = clock.timeUp()
    if (deadline && i > 0 && timeUp) {
      onProgress({
        stage: 'partial', total, processed, matched, staged, updated, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} behandlet — fortsætter i næste del...`,
        cursor: { after_sku: products[i - 1].sku, processed, matched, updated, staged, skipped: 0, errors, error_log: errorLog, started_at: '', chunk: 0 },
      })
      return
    }
    const batch = products.slice(i, i + BATCH)

    // Hent Supabase-produkter via EAN for hele batchen på én gang
    const gtins = batch.map(p => p.gtin).filter(Boolean)
    const productByEan = await batchEanLookup(supabase, gtins, SUPPLIER_ID)

    const ops: Promise<void>[] = []

    for (const p of batch) {
      const decodedTitle   = decode(p.title)
      const decodedDetails = decodeDetails(p.details)
      const { unit, unit_size } = resolveUnit(p.unit, decodedDetails)

      const engholmImages = p.image ? [{ url: p.image, alt: decodedTitle, is_primary: true }] : []
      const engholmCategories = parseCategories(decode(p.category || ''))
      const engholmDescription = decode(p.description || '') || null

      const supplierData = {
        supplier_id:             SUPPLIER_ID,
        supplier_sku:            p.sku,
        supplier_product_name:   decodedTitle,
        purchase_price:          p.price  > 0 ? p.price  : null,
        recommended_sales_price: p.retail > 0 ? p.retail : null,
        supplier_stock_quantity: stockQty(p.stock),
        supplier_stock_reserved: 0,
        item_status:             stockQty(p.stock) > 0 ? 'active' : 'out_of_stock',
        supplier_images:         engholmImages,
        // Nye dedikerede kolonner
        manufacturer_sku:        p.nautiskVarenr || null,
        unit:                    unit || null,
        extra_data: {
          gtin:            p.gtin          || null,
          grouping:        p.grouping      || null,
          unit_raw:        p.unit          || null,
          unit_size,
          category:        decode(p.category || ''),
          lastUpdate:      p.lastUpdate    || null,
          details:         decodedDetails,
        },
        variant_id: null,
        is_active:  true,
      }

      // ── Forsøg hård EAN-match ──
      const match = p.gtin ? (productByEan[p.gtin] ?? null) : null

      processed++

      if (match) {
        // MATCH FUNDET — opdater/opret product_suppliers
        const existing = existingBySku[p.sku]

        // Engholm's details-objekt er key-value specifikationer → products.specifications
        const specsFromDetails: Record<string, string> = {}
        for (const [k, v] of Object.entries(decodedDetails)) {
          if (k && v && !['antal', 'enhed', 'pakke'].includes(k.toLowerCase())) {
            specsFromDetails[k] = String(v)
          }
        }

        const enrichData = {
          descriptions:    { description: engholmDescription },
          categories:      engholmCategories,
          manufacturerSku: p.nautiskVarenr || null,
          specifications:  specsFromDetails,
        }

        if (existing) {
          // Bevar priority (intern indstilling) — overskriv ALT andet
          updated++
          ops.push(Promise.resolve(
            supabase.from('product_suppliers').update({ ...supplierData, priority: existing.priority }).eq('id', existing.id)
          ).then(async ({ error }) => {
            if (error) { const msg = `update ps sku=${p.sku}: ${error.message}`; console.error('[engholm]', msg); errorLog.push(msg); errors++; updated--; return }
            await Promise.all([
              engholmImages.length > 0 ? syncImagesToProduct(match.productId, engholmImages, 'engholm', supabase) : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            // Ryd op: marker staging-række som matched hvis den stadig afventer
            const stagingRow = existingStaging[p.sku]
            if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', stagingRow.id)
            }
          }))
        } else {
          // Ny tilknytning — sæt priority til 1 som default
          matched++
          ops.push(Promise.resolve(
            supabase.from('product_suppliers').insert({ ...supplierData, product_id: match.productId, variant_id: match.variantId, priority: 1 })
          ).then(async ({ error }) => {
            if (error) { const msg = `insert ps sku=${p.sku}: ${error.message}`; console.error('[engholm]', msg); errorLog.push(msg); errors++; matched--; return }
            await Promise.all([
              engholmImages.length > 0 ? syncImagesToProduct(match.productId, engholmImages, 'engholm', supabase) : Promise.resolve(),
              enrichMatchedProduct(match.productId, enrichData, supabase),
            ])
            // Ryd op: marker staging-række som matched hvis den stadig afventer
            const stagingRow = existingStaging[p.sku]
            if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
              await supabase.from('supplier_product_staging')
                .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                .eq('id', stagingRow.id)
            }
          }))
        }
      } else {
        // INGEN HÅRD MATCH — send til staging
        const stagingRow = existingStaging[p.sku]
        const engholmRawData = {
          supplier_sku:            p.sku,
          supplier_product_name:   decodedTitle,
          purchase_price:          supplierData.purchase_price,
          recommended_sales_price: supplierData.recommended_sales_price,
          supplier_stock_quantity: supplierData.supplier_stock_quantity,
          supplier_images:         engholmImages,
          manufacturer_sku:        p.nautiskVarenr || null,
          unit,
          unit_size,
          description:             engholmDescription,
          category:                decode(p.category || ''),
          categories:              engholmCategories,
          gtin:                    p.gtin || null,
          grouping:                p.grouping || null,
          lastUpdate:              p.lastUpdate || null,
          details:                 decodedDetails,
        }

        if (stagingRow && stagingRow.status !== 'pending_review') {
          // Allerede behandlet manuelt — opdater kun rådata, rør ikke status
          ops.push(Promise.resolve(
            supabase.from('supplier_product_staging')
              .update({ raw_data: engholmRawData, normalized_unit: unit, normalized_unit_size: unit_size })
              .eq('id', stagingRow.id)
          ).then(({ error }) => { if (error) { const msg = `update staging sku=${p.sku}: ${error.message}`; console.error('[engholm]', msg); errorLog.push(msg); errors++ } }))
        } else {
          const stagingUpsertRow = {
            supplier_id:         SUPPLIER_ID,
            raw_data:            engholmRawData,
            normalized_name:      decodedTitle,
            normalized_ean:       p.gtin  || null,
            normalized_sku:       p.sku,
            normalized_unit:      unit,
            normalized_unit_size: unit_size,
            match_suggestions:    [],  // udfyldes af baggrundsjob / on-demand
            status:               stagingRow ? stagingRow.status : 'pending_review',
            updated_at:           new Date().toISOString(),
          }

          staged++
          ops.push(Promise.resolve(
            stagingRow
              ? supabase.from('supplier_product_staging').update(stagingUpsertRow).eq('id', stagingRow.id)
              : supabase.from('supplier_product_staging').insert(stagingUpsertRow)
          ).then(({ error }) => { if (error) { const msg = `upsert staging sku=${p.sku}: ${error.message}`; console.error('[engholm]', msg); errorLog.push(msg); errors++; staged-- } }))
        }
      }
    }

    await Promise.all(ops)

    onProgress({
      stage: 'importing', total, processed, matched, staged, updated, errors,
      message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret, ${staged} til gennemgang`,
    })
  }

  // Opdater last_synced_at + gem fejllog i sync_state
  const { error: syncErr } = await supabase
    .from('suppliers')
    .update({ last_synced_at: new Date().toISOString() })
    .eq('id', SUPPLIER_ID)
  if (syncErr) console.error('[engholm] kunne ikke gemme sync-tidspunkt:', syncErr.message)
  await mergeSyncState(SUPPLIER_ID, { last_import_errors: errorLog.slice(0, 500) })

  await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

  onProgress({
    stage: 'done', total, processed, matched, staged, updated, errors,
    message: `Færdig! ${matched} matchet · ${updated} opdateret · ${staged} afventer gennemgang · ${errors} fejl`
      + (syncErr ? ' — OBS: "Sidst synkret" kunne ikke gemmes' : ''),
  })
}
