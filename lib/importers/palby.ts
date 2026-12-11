import { createServiceClient } from '@/lib/supabase/server'
import { XMLParser } from 'fast-xml-parser'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import * as ftp from 'basic-ftp'
import { Writable } from 'stream'
import { batchEanLookup } from './ean-lookup'
import { loadImportState, writeBatch, type WriteItem } from './batch-writer'
import { runPool } from './product-enrichment'
import { parseSupplierDate } from '@/lib/supplier-availability'
import { mergeSyncState, prepareImportItems, NO_CHUNKING, type ImportCursor, type RunContext, batchClock, stockQty } from '@/lib/import-run'

// Palby FTP fil-stier
const FILES = {
  productFull:      '/webcataloginventitems_flat_da_full.csv',
  stockFull:        '/web_stockstatus_newitemid.xml',
  stockDeltaDir:    '/delta/',
  stockDeltaPrefix: 'web_stockstatus_newitemid_delta_',
}

// Felt-indeks i CSV-headeren (0-baseret, sættes ved parsning)
type CsvFieldMap = Record<string, number>

type PalbyProduct = {
  ItemId:                   string
  SalesPrice:               string   // indkøbspris til forhandler
  RecommendedRetailPrice:   string   // vejledende salgspris
  Currency:                 string
  Productname:              string
  ImageUrls:                string   // space-separerede URLs
  Barcode:                  string   // EAN
  Caption:                  string
  ShortDescription:         string
  LongDescription:          string
  GrossWeight:              string
  GrossHeight:              string
  GrossWidth:               string
  GrossDepth:               string
  CatalogElementType:       string   // 'Single' | 'Master'
  MasterItemId:             string
  VariantName:              string
  DropshippingNotPossible:  string
  CatalogNodeIds:           string
  // Producentens eget varenummer (felt-navn varierer — prøver flere kendte navne)
  ManufacturerItemId:       string   // f.eks. "29097-1000" for Jabsco
  ProducerItemId:           string
  OriginalItemId:           string
  SupplierItemId:           string
}

type StockRow = {
  ItemId:              string
  OnHandAvailPhysical: number
  ItemBarcode:         string
  InStockConfirmed:    string
  InStockBestGuess:    string
}

export type PalbyImportProgress = {
  stage:    'connecting' | 'downloading' | 'parsing' | 'importing' | 'partial' | 'done' | 'error'
  total:    number
  processed: number
  matched:  number
  staged:   number
  updated:  number
  skipped:  number
  errors:   number
  message:  string
  cursor?:  ImportCursor     // kun ved 'partial': hvor næste del skal fortsætte
}

type ProgressCallback = (p: PalbyImportProgress) => void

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

async function listDeltaFiles(client: ftp.Client, dir: string, prefix: string): Promise<string[]> {
  const entries = await client.list(dir)
  return entries
    .filter(e => e.type === ftp.FileType.File && e.name.startsWith(prefix) && e.name.endsWith('.xml'))
    .map(e => e.name)
    .sort()
}

function parseDeltaTimestamp(filename: string, prefix: string): string {
  return filename.replace(prefix, '').replace('.xml', '')
}

// ── CSV parser (Windows-1252, komma-separeret, dobbelte anførselstegn) ──

function parseCsvRow(line: string): string[] {
  const fields: string[] = []
  let field = ''
  let inQuote = false

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuote) {
      if (ch === '"' && line[i + 1] === '"') {
        field += '"'
        i++
      } else if (ch === '"') {
        inQuote = false
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuote = true
    } else if (ch === ',') {
      fields.push(field)
      field = ''
    } else {
      field += ch
    }
  }
  fields.push(field)
  return fields
}

function parsePalbyProductCsv(buf: Buffer): PalbyProduct[] {
  // Palby CSV er Windows-1252 encoded
  const text  = new TextDecoder('windows-1252').decode(buf)
  const lines = text.split('\n').map(l => l.replace(/\r$/, ''))

  if (lines.length < 2) return []

  const headers = parseCsvRow(lines[0])
  const fieldMap: CsvFieldMap = {}
  headers.forEach((h, i) => { fieldMap[h.trim()] = i })

  const get = (row: string[], field: string): string =>
    row[fieldMap[field] ?? -1]?.trim() ?? ''

  const products: PalbyProduct[] = []

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue

    const row = parseCsvRow(lines[i])

    const p: PalbyProduct = {
      ItemId:                  get(row, 'ItemId'),
      SalesPrice:              get(row, 'SalesPrice'),
      RecommendedRetailPrice:  get(row, 'RecommendedRetailPrice'),
      Currency:                get(row, 'Currency'),
      Productname:             get(row, 'Productname'),
      ImageUrls:               get(row, 'ImageUrls'),
      Barcode:                 get(row, 'Barcode'),
      Caption:                 get(row, 'Caption'),
      ShortDescription:        get(row, 'ShortDescription'),
      LongDescription:         get(row, 'LongDescription'),
      GrossWeight:             get(row, 'GrossWeight'),
      GrossHeight:             get(row, 'GrossHeight'),
      GrossWidth:              get(row, 'GrossWidth'),
      GrossDepth:              get(row, 'GrossDepth'),
      CatalogElementType:      get(row, 'CatalogElementType'),
      MasterItemId:            get(row, 'MasterItemId'),
      VariantName:             get(row, 'VariantName'),
      DropshippingNotPossible: get(row, 'DropshippingNotPossible'),
      CatalogNodeIds:          get(row, 'CatalogNodeIds'),
      // Producentens varenummer — prøver alle kendte feltnavne
      ManufacturerItemId:      get(row, 'ManufacturerItemId'),
      ProducerItemId:          get(row, 'ProducerItemId'),
      OriginalItemId:          get(row, 'OriginalItemId'),
      SupplierItemId:          get(row, 'SupplierItemId'),
    }

    if (p.ItemId) products.push(p)
  }

  return products
}

function parseImages(p: PalbyProduct): Array<{ url: string; alt: string; is_primary: boolean }> {
  if (!p.ImageUrls) return []
  const urls = p.ImageUrls.split(' ').map(u => u.trim()).filter(Boolean)
  return urls.map((url, idx) => ({
    url,
    alt:        p.Caption || p.Productname,
    is_primary: idx === 0,
  }))
}

function parseNumber(val: string): number | null {
  if (!val) return null
  const n = parseFloat(val.replace(',', '.'))
  return isNaN(n) ? null : n
}

// ── XML parser (bruges til lager-XML) ────────────────────────

const XML_PARSER = new XMLParser({
  ignoreAttributes:    false,
  parseTagValue:       true,
  parseAttributeValue: true,
  isArray: (name) => ['InventTable'].includes(name),
})

function parseStockXml(buf: Buffer): StockRow[] {
  const parsed = XML_PARSER.parse(buf.toString('utf-8'))
  return parsed?.Export?.Service?.Body?.InventTable ?? []
}

// ── Produktimport ────────────────────────────────────────────

export async function importPalby(
  onProgress: ProgressCallback,
  options: { delta?: boolean } & Partial<RunContext> = {}
): Promise<void> {
  const { resume, deadline } = { ...NO_CHUNKING, ...options }
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password, sync_state')
    .eq('name', 'Palby')
    .single()

  if (supErr || !supplier) throw new Error(`Palby ikke fundet: ${supErr?.message}`)
  if (!supplier.ftp_host) throw new Error('Palby FTP-legitimationsoplysninger mangler')

  const s           = supplier as SupplierRow
  const SUPPLIER_ID = s.id

  onProgress({
    stage: 'connecting', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, skipped: 0, errors: 0,
    message: 'Forbinder til Palby FTP...',
  })

  const client = await ftpConnect(s)

  try {
    onProgress({
      stage: 'downloading', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: `Henter produktfil fra Palby FTP (${FILES.productFull})...`,
    })

    const csvBuf = await downloadFile(client, FILES.productFull)

    onProgress({
      stage: 'parsing', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: 'Parser CSV...',
    })

    // Filtrer: kun Single-produkter (ikke Master/variant-grupperinger)
    let all = parsePalbyProductCsv(csvBuf)
      .filter(p => p.CatalogElementType === 'Single')


    // Sorteret efter varenummer — en fortsat kørsel springer dem over, der allerede er behandlet
    const { products, total } = await prepareImportItems(SUPPLIER_ID, all, p => p.ItemId, p => ({
      'Varenr.':     p.ItemId,
      'Navn':        p.Caption || p.Productname || null,
      'Indkøbspris': parseNumber(p.SalesPrice),
      'Vejl. pris':  parseNumber(p.RecommendedRetailPrice),
      'Variant':     p.VariantName || null,
      'Master':      p.MasterItemId || null,
      'EAN':         p.Barcode || null,
    }), { resume })

    onProgress({
      stage: 'importing', total, processed: resume?.processed ?? 0, matched: resume?.matched ?? 0,
      staged: resume?.staged ?? 0, updated: resume?.updated ?? 0, skipped: resume?.skipped ?? 0, errors: resume?.errors ?? 0,
      message: resume
        ? `Fortsætter (del ${resume.chunk + 1}) — ${products.length.toLocaleString('da-DK')} af ${total.toLocaleString('da-DK')} produkter tilbage...`
        : `${total.toLocaleString('da-DK')} Single-produkter — starter matching...`,
    })

    // Eksisterende rækker (leverandørvarer + Nye varer) med fingeraftryk
    const state = await loadImportState(supabase, SUPPLIER_ID)

    const BATCH = 200
    const importStart = resume ? new Date(resume.started_at) : new Date()
    let processed = resume?.processed ?? 0, matched = resume?.matched ?? 0, staged  = resume?.staged ?? 0
    let updated   = resume?.updated   ?? 0, skipped = resume?.skipped ?? 0, errors  = resume?.errors ?? 0
    let unchanged = resume?.unchanged ?? 0
    const errorLog: string[] = [...(resume?.error_log ?? [])]

    const clock = batchClock(deadline)
    for (let i = 0; i < products.length; i += BATCH) {
      // Tiden er ved at løbe ud — gem hvor vi er nået til, så næste del fortsætter herfra
      const timeUp = clock.timeUp()
      if (deadline && i > 0 && timeUp) {
        onProgress({
          stage: 'partial', total, processed, matched, staged, updated, skipped, errors,
          message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} behandlet — fortsætter i næste del...`,
          cursor: { after_sku: products[i - 1].ItemId, processed, matched, updated, staged, skipped, unchanged, errors, error_log: errorLog, started_at: '', chunk: 0 },
        })
        return
      }
      const batch = products.slice(i, i + BATCH)

      const eans = batch.map(p => p.Barcode).filter(Boolean)
      const productByEan = await batchEanLookup(supabase, eans, SUPPLIER_ID)

      const items: WriteItem[] = batch.map(p => {
        const ean    = p.Barcode || null
        const images = parseImages(p)
        const skuStr = p.ItemId

        // Producentens eget varenummer — hent det første der er udfyldt
        const manufacturerSku =
          p.ManufacturerItemId || p.ProducerItemId || p.OriginalItemId || p.SupplierItemId || null

        // Variant-attributter fra Palby feed
        const variantAttributes: Array<{ name: string; value: string }> = []
        if (p.VariantName) variantAttributes.push({ name: 'Variant', value: p.VariantName })

        const supplier = {
          supplier_id:             SUPPLIER_ID,
          supplier_sku:            skuStr,
          supplier_product_name:   p.Caption || p.Productname,
          purchase_price:          parseNumber(p.SalesPrice),
          recommended_sales_price: parseNumber(p.RecommendedRetailPrice),
          supplier_stock_quantity: 0,
          supplier_stock_reserved: 0,
          item_status:             'active',
          moq:                     1,
          supplier_images:         images,
          manufacturer_sku:        manufacturerSku,
          supplier_parent_sku:     p.MasterItemId || null,
          supplier_variant_attributes: variantAttributes.length > 0 ? variantAttributes : null,
          extra_data: {
            productname:               p.Productname,
            short_description:         p.ShortDescription || null,
            description:               p.LongDescription  || null,
            ean,
            weight:                    parseNumber(p.GrossWeight),
            height:                    parseNumber(p.GrossHeight),
            width:                     parseNumber(p.GrossWidth),
            depth:                     parseNumber(p.GrossDepth),
            currency:                  p.Currency         || null,
            catalog_element_type:      p.CatalogElementType,
            dropshipping_not_possible: p.DropshippingNotPossible === 'true',
            catalog_node_ids:          p.CatalogNodeIds   || null,
          },
          variant_id: null,
          is_active:  true,
        }

        return {
          sku:   skuStr,
          match: ean ? (productByEan[ean] ?? null) : null,
          supplier,
          // Produktfilen har ikke lager — lageret kommer fra lagerfilen og må ikke nulstilles af produktimporten
          onlyOnInsert: ['supplier_stock_quantity', 'supplier_stock_reserved', 'item_status'],
          images,
          enrich: {
            dimensions:      { weight: parseNumber(p.GrossWeight), height: parseNumber(p.GrossHeight), width: parseNumber(p.GrossWidth), length: parseNumber(p.GrossDepth) },
            descriptions:    { description: p.LongDescription || null, short_description: p.ShortDescription || null },
            manufacturerSku: manufacturerSku,
            variantAttributes,
          },
          staging: {
            raw: {
              supplier_sku:              skuStr,
              supplier_product_name:     supplier.supplier_product_name,
              purchase_price:            supplier.purchase_price,
              recommended_sales_price:   supplier.recommended_sales_price,
              manufacturer_sku:          manufacturerSku,
              supplier_parent_sku:       p.MasterItemId || null,
              supplier_variant_attributes: variantAttributes.length > 0 ? variantAttributes : null,
              supplier_images:           images,
              short_description:         p.ShortDescription || null,
              description:               p.LongDescription  || null,
              weight:                    parseNumber(p.GrossWeight),
              height:                    parseNumber(p.GrossHeight),
              width:                     parseNumber(p.GrossWidth),
              depth:                     parseNumber(p.GrossDepth),
              catalog_node_ids:          p.CatalogNodeIds   || null,
              dropshipping_not_possible: p.DropshippingNotPossible === 'true',
            },
            name: p.Caption || p.Productname, ean,
          },
        }
      })

      const r = await writeBatch(supabase, state, items, { supplierId: SUPPLIER_ID, source: 'palby' })
      processed += batch.length
      matched += r.matched; updated += r.updated; unchanged += r.unchanged; staged += r.staged; skipped += r.skipped; errors += r.errors
      errorLog.push(...r.errorLog)

      onProgress({
        stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret (${unchanged} uændrede), ${staged} til gennemgang`,
      })
    }
    // sync_state flettes med den nyeste version (import-run har skrevet i den undervejs)
    const { error: syncErr } = await supabase.from('suppliers')
      .update({ last_synced_at: new Date().toISOString() })
      .eq('id', SUPPLIER_ID)
    if (syncErr) {
      console.error('[palby] kunne ikke gemme sync-tidspunkt:', syncErr.message)
      errorLog.push(`Kunne ikke gemme "Sidst synkret": ${syncErr.message}`)
    }
    await mergeSyncState(SUPPLIER_ID, { last_full_product_sync: new Date().toISOString(), last_import_errors: errorLog.slice(0, 500) })

    await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

    onProgress({
      stage: 'done', total, processed, matched, staged, updated, skipped, errors,
      message: `Færdig! ${matched} matchet · ${updated} opdateret (${unchanged} uændrede) · ${staged} afventer gennemgang · ${errors} fejl`,
    })

  } finally {
    client.close()
  }
}

// ── Lagersync via delta-filer ────────────────────────────────
//
// Palby opdaterer delta-lagerfiler med timestampet filnavn:
//   web_stockstatus_newitemid_delta_<YYYYMMDDHHMMSS>.xml
// Fuld lagerfil: web_stockstatus_newitemid.xml (i roden)
// Delta-filer: /delta/web_stockstatus_newitemid_delta_*.xml

export async function syncPalbyStock(
  onProgress: ProgressCallback,
  options: { full?: boolean } = {}
): Promise<void> {
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password, sync_state')
    .eq('name', 'Palby')
    .single()

  if (supErr || !supplier) throw new Error(`Palby ikke fundet: ${supErr?.message}`)
  if (!supplier.ftp_host) throw new Error('Palby FTP-legitimationsoplysninger mangler')

  const s           = supplier as SupplierRow
  const SUPPLIER_ID = s.id
  const syncState   = s.sync_state ?? {}

  onProgress({
    stage: 'connecting', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, skipped: 0, errors: 0,
    message: 'Forbinder til Palby FTP...',
  })

  const client = await ftpConnect(s)

  try {
    const lastDeltaTs = syncState.last_stock_delta_ts ?? ''

    if (options.full || !lastDeltaTs) {
      onProgress({
        stage: 'downloading', total: 0, processed: 0, matched: 0,
        staged: 0, updated: 0, skipped: 0, errors: 0,
        message: 'Henter komplet lagerfil (fuld sync)...',
      })

      const buf  = await downloadFile(client, FILES.stockFull)
      const rows = parseStockXml(buf)
      const res  = await applyStockRows(rows, SUPPLIER_ID, supabase, onProgress)

      // Gem nyeste delta-timestamp som baseline
      const allDeltas = await listDeltaFiles(client, FILES.stockDeltaDir, FILES.stockDeltaPrefix)
      const newestTs  = allDeltas.length > 0
        ? parseDeltaTimestamp(allDeltas[allDeltas.length - 1], FILES.stockDeltaPrefix)
        : ''

      await supabase.from('suppliers').update({
        last_synced_at: new Date().toISOString(),
        sync_state: { ...syncState, last_stock_delta_ts: newestTs, last_full_stock_sync: new Date().toISOString() },
      }).eq('id', SUPPLIER_ID)

      onProgress({
        stage: 'done', total: rows.length, processed: rows.length,
        matched: 0, staged: 0, updated: res.updated, skipped: res.skipped, errors: res.errors,
        message: `Fuld lagersync færdig! ${res.updated} opdateret · ${res.errors} fejl`,
      })
      return
    }

    // Delta-kørsel
    onProgress({
      stage: 'downloading', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: 'Finder nye delta-lagerfiler på FTP...',
    })

    const allDeltas    = await listDeltaFiles(client, FILES.stockDeltaDir, FILES.stockDeltaPrefix)
    const filesToProcess = allDeltas.filter(f => {
      const ts = parseDeltaTimestamp(f, FILES.stockDeltaPrefix)
      return ts > lastDeltaTs
    })

    if (filesToProcess.length === 0) {
      onProgress({
        stage: 'done', total: 0, processed: 0, matched: 0,
        staged: 0, updated: 0, skipped: 0, errors: 0,
        message: 'Ingen nye delta-filer siden seneste sync.',
      })
      return
    }

    onProgress({
      stage: 'importing', total: filesToProcess.length, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: `${filesToProcess.length} nye delta-filer fundet — behandler...`,
    })

    let totalUpdated = 0, totalErrors = 0, processedFiles = 0

    for (const filename of filesToProcess) {
      const buf  = await downloadFile(client, `${FILES.stockDeltaDir}${filename}`)
      const rows = parseStockXml(buf)
      const res  = await applyStockRows(rows, SUPPLIER_ID, supabase, null)

      totalUpdated += res.updated
      totalErrors  += res.errors
      processedFiles++

      const ts = parseDeltaTimestamp(filename, FILES.stockDeltaPrefix)
      await supabase.from('suppliers').update({
        last_synced_at: new Date().toISOString(),
        sync_state: { ...syncState, last_stock_delta_ts: ts },
      }).eq('id', SUPPLIER_ID)

      onProgress({
        stage: 'importing', total: filesToProcess.length, processed: processedFiles,
        matched: 0, staged: 0, updated: totalUpdated, skipped: 0, errors: totalErrors,
        message: `${processedFiles}/${filesToProcess.length} delta-filer — ${rows.length} lager-poster i seneste fil`,
      })
    }

    onProgress({
      stage: 'done', total: filesToProcess.length, processed: processedFiles,
      matched: 0, staged: 0, updated: totalUpdated, skipped: 0, errors: totalErrors,
      message: `Lagersync færdig! ${filesToProcess.length} filer · ${totalUpdated} poster opdateret`,
    })

  } finally {
    client.close()
  }
}

// ── Anvend lager-rækker mod product_suppliers ────────────────

async function applyStockRows(
  rows: StockRow[],
  supplierId: string,
  supabase: ReturnType<typeof createServiceClient>,
  onProgress: ProgressCallback | null,
): Promise<{ updated: number; skipped: number; errors: number }> {
  const BATCH = 500
  let updated = 0, skipped = 0, errors = 0

  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
    const skus  = [...new Set(batch.map(r => String(r.ItemId)))]

    const existing: { id: string; supplier_sku: string; supplier_stock_quantity: number | null; item_status: string | null }[] = []
    for (let j = 0; j < skus.length; j += 250) {
      const { data, error } = await supabase
        .from('product_suppliers')
        .select('id, supplier_sku, supplier_stock_quantity, item_status')
        .eq('supplier_id', supplierId)
        .in('supplier_sku', skus.slice(j, j + 250))
      if (error) throw new Error(`Kunne ikke hente leverandørvarer: ${error.message}`)
      existing.push(...(data ?? []))
    }
    const bySku = new Map(existing.map(r => [r.supplier_sku, r]))

    // Samme lagertal og hjemkomstdato → samme UPDATE: én opdatering pr. kombination i stedet for én pr. vare
    const byQty = new Map<string, { qty: number; expected: string | null; ids: string[] }>()
    for (const row of batch) {
      const ex = bySku.get(String(row.ItemId))
      if (!ex) { skipped++; continue }
      const qty = stockQty(row.OnHandAvailPhysical)
      // Forventet hjemkomst (vises på Indkøb): bekræftet dato før Palbys bedste gæt
      const expected = parseSupplierDate(row.InStockConfirmed) ?? parseSupplierDate(row.InStockBestGuess)
      const k = `${qty}|${expected ?? ''}`
      const g = byQty.get(k); if (g) g.ids.push(ex.id); else byQty.set(k, { qty, expected, ids: [ex.id] })
    }
    const now = new Date().toISOString()
    const groups = [...byQty.values()].flatMap(({ qty, expected, ids }) => {
      const out: [number, string | null, string[]][] = []
      for (let j = 0; j < ids.length; j += 100) out.push([qty, expected, ids.slice(j, j + 100)])
      return out
    })
    await runPool(groups, 10, async ([qty, expected, ids]) => {
      const { error } = await supabase.from('product_suppliers')
        .update({
          supplier_stock_quantity:   qty,
          item_status:               qty > 0 ? 'active' : 'out_of_stock',
          supplier_stock_updated_at: now,
          in_stock_expected_date:    expected,
        })
        .in('id', ids)
      if (error) { errors += ids.length; console.error('[palby] lager:', error.message) } else updated += ids.length
    })

    onProgress?.({
      stage: 'importing', total: rows.length, processed: Math.min(i + BATCH, rows.length),
      matched: 0, staged: 0, updated, skipped, errors,
      message: `${Math.min(i + BATCH, rows.length).toLocaleString('da-DK')} / ${rows.length.toLocaleString('da-DK')} lager-poster...`,
    })
  }

  return { updated, skipped, errors }
}

