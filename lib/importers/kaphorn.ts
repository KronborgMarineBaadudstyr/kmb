import { createServiceClient } from '@/lib/supabase/server'
import { parseSupplierDate } from '@/lib/supplier-availability'
import { stockQty, mergeSyncState, remainingAfterCursor, batchClock, NO_CHUNKING, type ImportCursor, type RunContext } from '@/lib/import-run'
import { XMLParser } from 'fast-xml-parser'
import * as ftp from 'basic-ftp'
import { Writable } from 'stream'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { batchEanLookup } from './ean-lookup'
import { loadImportState, writeBatch, type WriteItem } from './batch-writer'
import { runPool } from './product-enrichment'

const FILES = {
  products: '/productfeed.xml',
  stock:    '/ballag.xml',
}

// ── Types ────────────────────────────────────────────────────

type KapHornProduct = {
  'Baltic-Child-Vnr':         string   // primary SKU (e.g. "0125-000-1") — matches ArtNr in ballag
  'Baltic-Parent-Vnr-Pointer': string  // parent SKU for variant grouping
  'GrandParent':               string
  'KapHorn-Child-Vnr':        string
  'MPS-Child-Vnr':            string
  HeadLinePlain:               string
  ShortPlain:                  string
  LongPlain:                   string
  SpecPlain:                   string
  LongSpecPdfHtml:             string  // HTML incl. links — PDF URLs available separately via PDF1-3URL
  ean13:                       string | number
  'weight-kg':                 number | string
  category:                    string
  'category-sub2':             string
  Farve:                       string
  'Size1-2':                   string
  Size1:                       string
  Size2:                       string
  ImageURL:                    string
  ImageURL_MPS:                string
  PDF1URL:                     string
  PDF2URL:                     string
  PDF3URL:                     string
  'Accessories1BAL':           string
  'Accessories2BAL':           string
  'Accessories3BAL':           string
  'Related1BAL':               string
  'Related2BAL':               string
  'Related3BAL':               string
  Pack:                        number | string
  VejlInclMoms:                number | string
}

type KapHornStockRow = {
  ArtNr:          string
  LagerNU:        number | string
  'First-Free':   string
  'EAN-13':       string | number
  VejlInclMoms:   number | string
  status:         string
}

export type KapHornImportProgress = {
  stage:     'connecting' | 'downloading' | 'parsing' | 'importing' | 'partial' | 'done' | 'error'
  cursor?:   ImportCursor     // kun ved 'partial': hvor næste del skal fortsætte
  total:     number
  processed: number
  matched:   number
  staged:    number
  updated:   number
  skipped:   number
  errors:    number
  message:   string
}

export type KapHornStockProgress = {
  stage:     'connecting' | 'downloading' | 'parsing' | 'importing' | 'done' | 'error'
  total:     number
  processed: number
  updated:   number
  skipped:   number
  errors:    number
  message:   string
}

type ProgressCallback      = (p: KapHornImportProgress) => void
type StockProgressCallback = (p: KapHornStockProgress)  => void

type SupplierRow = {
  id:           string
  ftp_host:     string
  ftp_port:     number
  ftp_user:     string
  ftp_password: string
  sync_state:   Record<string, string>
}

// ── FTP helpers ──────────────────────────────────────────────

async function ftpConnect(s: SupplierRow): Promise<ftp.Client> {
  const client = new ftp.Client()
  client.ftp.verbose = false
  await client.access({
    host:     s.ftp_host,
    port:     s.ftp_port || 21,
    user:     s.ftp_user,
    password: s.ftp_password,
    secure:   false,
  })
  return client
}

async function downloadFile(client: ftp.Client, remotePath: string): Promise<Buffer> {
  const chunks: Buffer[] = []
  const writable = new Writable({
    write(chunk: Buffer, _enc: string, cb: () => void) { chunks.push(chunk); cb() },
  })
  await client.downloadTo(writable, remotePath)
  return Buffer.concat(chunks)
}

// ── XML parsers ──────────────────────────────────────────────

const PRODUCT_PARSER = new XMLParser({
  ignoreAttributes:    false,
  parseTagValue:       true,
  parseAttributeValue: true,
  processEntities:     false,
  isArray: (name) => name === 'products',
})

const STOCK_PARSER = new XMLParser({
  ignoreAttributes:    false,
  parseTagValue:       true,
  parseAttributeValue: true,
  isArray: (name) => name === '_x0031_1-genericlagerliste',
})

function parseProductFeed(buf: Buffer): KapHornProduct[] {
  const parsed = PRODUCT_PARSER.parse(buf.toString('utf-8'))
  return parsed?.dataroot?.products ?? []
}

function parseStockFeed(buf: Buffer): KapHornStockRow[] {
  const parsed = STOCK_PARSER.parse(buf.toString('utf-8'))
  return parsed?.dataroot?.['_x0031_1-genericlagerliste'] ?? []
}

// ── Helpers ──────────────────────────────────────────────────

function toNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null
  const n = typeof val === 'number' ? val : parseFloat(String(val))
  return isNaN(n) ? null : n
}

function normalizeEan(val: string | number | undefined): string | null {
  if (!val) return null
  if (typeof val === 'number') {
    if (isNaN(val) || val === 0) return null
    return String(Math.round(val))
  }
  const s = String(val).trim().replace(/\.0+$/, '')
  return s && s !== '0' ? s : null
}

function strOrNull(val: unknown): string | null {
  const s = String(val ?? '').trim()
  return s || null
}

// Kap-Horns felt hedder "VejlInclMoms", men priserne står UDEN moms (bekræftet af butikken, dec. 2026).
// recommended_sales_price er i hele systemet vejledende udsalgspris INKL. moms (den bruges direkte som salgspris
// i shoppen), så der lægges 25 % moms på. Tidligere blev der fejlagtigt trukket moms fra (÷ 1,25).
const VAT = 1.25
function vejlInclVat(val: unknown): number | null {
  const n = toNum(val)
  return n != null && n > 0 ? Math.round(n * VAT * 100) / 100 : null
}

// ── PDF-links (direkte URL — ingen upload til Storage) ───────

function buildSupplierFiles(
  p: KapHornProduct
): Array<{ url: string; name: string; type: string }> {
  return [p.PDF1URL, p.PDF2URL, p.PDF3URL]
    .map(u => String(u ?? '').trim())
    .filter(Boolean)
    .map(url => ({
      url,
      name: url.split('/').pop()?.split('?')[0] ?? 'Dokument.pdf',
      type: 'spec',
    }))
}

// ── Product import ───────────────────────────────────────────

// Kører i dele á ca. 3½ min (RunContext) — ~730 varer med billeder og berigelse når ikke igennem på Vercels 5 min
export async function importKapHorn(
  onProgress: ProgressCallback,
  options: Partial<RunContext> = {},
): Promise<void> {
  const { resume, deadline } = { ...NO_CHUNKING, ...options }
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password, sync_state')
    .eq('name', 'Kap-Horn')
    .single()

  if (supErr || !supplier) throw new Error(`Kap-Horn leverandør ikke fundet: ${supErr?.message}`)
  if (!supplier.ftp_host) throw new Error('Kap-Horn FTP-legitimationsoplysninger mangler')

  const s           = supplier as SupplierRow
  const SUPPLIER_ID = s.id

  onProgress({
    stage: 'connecting', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, skipped: 0, errors: 0,
    message: 'Forbinder til Kap-Horn FTP...',
  })

  const client = await ftpConnect(s)

  try {
    onProgress({
      stage: 'downloading', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: `Henter productfeed.xml fra Kap-Horn FTP...`,
    })

    const xmlBuf = await downloadFile(client, FILES.products)

    onProgress({
      stage: 'parsing', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: 'Parser productfeed.xml...',
    })

    // Sorteret efter varenummer (samme nummer kun én gang), så en opdelt kørsel kan fortsætte efter det sidste
    const skuOf = (p: KapHornProduct) => String(p['Baltic-Child-Vnr'] ?? '').trim()
    const all = parseProductFeed(xmlBuf).filter(p => skuOf(p))
    const total = new Set(all.map(skuOf)).size
    const products = remainingAfterCursor(all, skuOf, resume)

    onProgress({
      stage: 'importing', total, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: `${total.toLocaleString('da-DK')} produkter — starter matching...`,
    })

    // Eksisterende rækker (leverandørvarer + Nye varer) med fingeraftryk
    const state = await loadImportState(supabase, SUPPLIER_ID)

    // Før blev varerne skrevet én ad gangen (5–8 kald i træk pr. vare) — nu samlet pr. batch
    const BATCH = 200
    const importStart = resume ? new Date(resume.started_at) : new Date()
    let processed = resume?.processed ?? 0, matched = resume?.matched ?? 0, staged  = resume?.staged ?? 0
    let updated   = resume?.updated   ?? 0, skipped = resume?.skipped ?? 0, errors  = resume?.errors ?? 0
    let unchanged = resume?.unchanged ?? 0
    const errorLog: string[] = [...(resume?.error_log ?? [])]

    const clock = batchClock(deadline)
    for (let i = 0; i < products.length; i += BATCH) {
      // Tiden er ved at løbe ud — gem hvor vi er nået til, så næste del fortsætter herfra
      if (deadline && clock.timeUp() && i > 0) {
        onProgress({
          stage: 'partial', total, processed, matched, staged, updated, skipped, errors,
          message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} behandlet — fortsætter i næste del...`,
          cursor: { after_sku: skuOf(products[i - 1]), processed, matched, updated, staged, skipped, unchanged, errors, error_log: errorLog, started_at: '', chunk: 0 },
        })
        return
      }
      const batch = products.slice(i, i + BATCH)

      // Batch EAN lookup
      const eans = batch.map(p => normalizeEan(p.ean13)).filter((e): e is string => !!e)
      const productByEan = await batchEanLookup(supabase, eans, SUPPLIER_ID)

      const items: WriteItem[] = batch.map(p => {
        const sku      = skuOf(p)
        const ean      = normalizeEan(p.ean13)
        const vejlIncl = vejlInclVat(p.VejlInclMoms)

        const categories: string[] = []
        if (p.category)          categories.push(String(p.category).trim())
        if (p['category-sub2'])  categories.push(String(p['category-sub2']).trim())

        const accessories = [p['Accessories1BAL'], p['Accessories2BAL'], p['Accessories3BAL']]
          .map(v => strOrNull(v)).filter(Boolean)
        const related = [p['Related1BAL'], p['Related2BAL'], p['Related3BAL']]
          .map(v => strOrNull(v)).filter(Boolean)

        // Build supplier_files — direkte links til PDFs på khsport2.dk (offentlige)
        const supplierFiles = buildSupplierFiles(p)

        // Build supplier_images — både primær og MPS-billede
        const imageUrl    = String(p.ImageURL     ?? '').trim()
        const imageMpsUrl = String(p.ImageURL_MPS ?? '').trim()
        const headLine    = String(p.HeadLinePlain ?? '').trim()
        const supplierImages: Array<{ url: string; alt: string; is_primary: boolean }> = []
        if (imageUrl)    supplierImages.push({ url: imageUrl,    alt: headLine, is_primary: true  })
        if (imageMpsUrl && imageMpsUrl !== imageUrl)
                         supplierImages.push({ url: imageMpsUrl, alt: headLine, is_primary: false })

        // Variant-attributter fra Kap-Horn feed
        const khVariantAttributes: Array<{ name: string; value: string }> = []
        const farve = strOrNull(p.Farve)
        const size  = strOrNull(p['Size1-2']) || strOrNull(p.Size1)
        if (farve) khVariantAttributes.push({ name: 'Farve',     value: farve })
        if (size)  khVariantAttributes.push({ name: 'Størrelse', value: size  })

        // Specifikationer fra SpecPlain (struktureret tekst)
        const specFromFeed: Record<string, string> = {}
        const specText = strOrNull(p.SpecPlain)
        if (specText) specFromFeed['Specifikationer (KH)'] = specText

        const extraData = {
          ean,
          mps_sku:        strOrNull(p['MPS-Child-Vnr']),
          vejl_excl_moms: toNum(p.VejlInclMoms),   // Kap-Horns tal som det står i filen (uden moms)
          long_spec_html: strOrNull(p.LongSpecPdfHtml),
        }
        const supplier = {
          supplier_id:             SUPPLIER_ID,
          supplier_sku:            sku,
          supplier_product_name:   headLine || sku,
          purchase_price:          null,   // Not in feed
          recommended_sales_price: vejlIncl,
          moq:                     toNum(p.Pack) ?? 1,
          supplier_images:         supplierImages,
          supplier_files:          supplierFiles,
          manufacturer_sku:        strOrNull(p['KapHorn-Child-Vnr']) || strOrNull(p['MPS-Child-Vnr']),
          supplier_parent_sku:     strOrNull(p['Baltic-Parent-Vnr-Pointer']),
          supplier_grandparent_sku: strOrNull(p['GrandParent']),
          supplier_variant_attributes: khVariantAttributes.length > 0 ? khVariantAttributes : null,
          accessories_skus:        accessories.length > 0 ? accessories : null,
          related_skus:            related.length    > 0 ? related    : null,
          extra_data:              extraData,
          variant_id: null,
          is_active:  true,
        }

        return {
          sku,
          match: ean ? (productByEan[ean] ?? null) : null,
          supplier,
          images: supplierImages,
          enrich: {
            dimensions:       { weight: toNum(p['weight-kg']) },
            descriptions:     {
              description:       strOrNull(p.LongPlain),
              short_description: strOrNull(p.ShortPlain),
            },
            categories,
            manufacturerSku:  strOrNull(p['KapHorn-Child-Vnr']) || strOrNull(p['MPS-Child-Vnr']),
            specifications:   specFromFeed,
            variantAttributes: khVariantAttributes,
          },
          staging: {
            raw: {
              supplier_sku:            sku,
              supplier_product_name:   supplier.supplier_product_name,
              purchase_price:          null,
              recommended_sales_price: vejlIncl,
              manufacturer_sku:        supplier.manufacturer_sku,
              supplier_parent_sku:     supplier.supplier_parent_sku,
              supplier_grandparent_sku: supplier.supplier_grandparent_sku,
              supplier_variant_attributes: khVariantAttributes.length > 0 ? khVariantAttributes : null,
              accessories_skus:        accessories.length > 0 ? accessories : null,
              related_skus:            related.length    > 0 ? related    : null,
              supplier_images:         supplierImages,
              supplier_files:          supplierFiles,
              short_description:       strOrNull(p.ShortPlain),
              description:             strOrNull(p.LongPlain),
              spec:                    specText,
              weight_kg:               toNum(p['weight-kg']),
              categories,
              color:                   farve,
              size:                    size,
              ...extraData,
              vejl_excl_moms:          toNum(p.VejlInclMoms),
            },
            name: headLine || null, ean,
          },
        }
      })

      const r = await writeBatch(supabase, state, items, { supplierId: SUPPLIER_ID, source: 'kaphorn', stampStock: true })
      processed += batch.length
      matched += r.matched; updated += r.updated; unchanged += r.unchanged; staged += r.staged; skipped += r.skipped; errors += r.errors
      errorLog.push(...r.errorLog)

      onProgress({
        stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret (${unchanged} uændrede), ${staged} til gennemgang`,
      })
    }
    // Fletter ind i sync_state (før blev hele sync_state overskrevet med udgaven fra kørslens start)
    await supabase.from('suppliers').update({ last_synced_at: new Date().toISOString() }).eq('id', SUPPLIER_ID)
    await mergeSyncState(SUPPLIER_ID, { last_product_sync: new Date().toISOString(), last_import_errors: errorLog.slice(0, 500) })

    await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

    onProgress({
      stage: 'done', total, processed, matched, staged, updated, skipped, errors,
      message: `Færdig! ${matched} matchet · ${updated} opdateret (${unchanged} uændrede) · ${staged} afventer gennemgang · ${errors} fejl`,
    })

  } finally {
    client.close()
  }
}

// ── Stock sync ───────────────────────────────────────────────

export async function syncKapHornStock(
  onProgress: StockProgressCallback,
): Promise<void> {
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password, sync_state')
    .eq('name', 'Kap-Horn')
    .single()

  if (supErr || !supplier) throw new Error(`Kap-Horn leverandør ikke fundet: ${supErr?.message}`)
  if (!supplier.ftp_host) throw new Error('Kap-Horn FTP-legitimationsoplysninger mangler')

  const s           = supplier as SupplierRow
  const SUPPLIER_ID = s.id

  onProgress({
    stage: 'connecting', total: 0, processed: 0,
    updated: 0, skipped: 0, errors: 0,
    message: 'Forbinder til Kap-Horn FTP...',
  })

  const client = await ftpConnect(s)

  try {
    onProgress({
      stage: 'downloading', total: 0, processed: 0,
      updated: 0, skipped: 0, errors: 0,
      message: 'Henter ballag.xml fra Kap-Horn FTP...',
    })

    const xmlBuf = await downloadFile(client, FILES.stock)

    onProgress({
      stage: 'parsing', total: 0, processed: 0,
      updated: 0, skipped: 0, errors: 0,
      message: 'Parser ballag.xml...',
    })

    let rows = parseStockFeed(xmlBuf)

    const total = rows.length

    onProgress({
      stage: 'importing', total, processed: 0,
      updated: 0, skipped: 0, errors: 0,
      message: `${total.toLocaleString('da-DK')} lagerrækker — opdaterer...`,
    })

    // Alle Kap-Horns leverandørvarer i ét opslag (før: ét opslag + én opdatering pr. lagerrække, én ad gangen)
    const existing = new Map<string, { id: string; extra_data: Record<string, unknown> | null }>()
    for (let p = 0; ; p++) {
      const { data, error } = await supabase.from('product_suppliers')
        .select('id, supplier_sku, extra_data')
        .eq('supplier_id', SUPPLIER_ID).order('id').range(p * 1000, p * 1000 + 999)
      if (error) throw new Error(`Kunne ikke hente leverandørvarer: ${error.message}`)
      for (const r of (data ?? []) as { id: string; supplier_sku: string; extra_data: Record<string, unknown> | null }[]) existing.set(r.supplier_sku, r)
      if (!data || data.length < 1000) break
    }

    const BATCH = 200
    let processed = 0, updated = 0, skipped = 0, errors = 0
    const now = new Date().toISOString()

    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH)
      const updates: { id: string; row: Record<string, unknown> }[] = []

      for (const row of batch) {
        processed++
        const sku = String(row.ArtNr ?? '').trim()
        if (!sku) continue
        const ex = existing.get(sku)
        if (!ex) { skipped++; continue }

        const qty = stockQty(row.LagerNU)
        updates.push({ id: ex.id, row: {
          supplier_stock_quantity:   qty,
          supplier_stock_reserved:   0,
          supplier_stock_updated_at: now,
          item_status:               qty > 0 ? 'active' : 'out_of_stock',
          in_stock_expected_date:    parseSupplierDate(row['First-Free']),   // vises på Indkøb (lib/supplier-availability.ts)
          // Flettes ind — før blev extra_data overskrevet, så produktimportens felter (EAN, pris uden moms …) forsvandt hver morgen
          extra_data: { ...(ex.extra_data ?? {}), first_free: strOrNull(row['First-Free']), supplier_status: String(row.status ?? '').trim() },
        } })
      }
      await runPool(updates, 20, async u => {
        const { error } = await supabase.from('product_suppliers').update(u.row).eq('id', u.id)
        if (error) errors++; else updated++
      })

      onProgress({
        stage: 'importing', total, processed,
        updated, skipped, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${updated} opdateret`,
      })
    }

    // Flettes ind (før blev hele sync_state overskrevet med udgaven fra kørslens start — også livstegn og sammendrag)
    await supabase.from('suppliers').update({ last_synced_at: new Date().toISOString() }).eq('id', SUPPLIER_ID)
    await mergeSyncState(SUPPLIER_ID, { last_stock_sync: new Date().toISOString() })

    onProgress({
      stage: 'done', total, processed,
      updated, skipped, errors,
      message: `Lager opdateret! ${updated} rækker · ${skipped} ikke fundet · ${errors} fejl`,
    })

  } finally {
    client.close()
  }
}
