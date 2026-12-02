import { createServiceClient } from '@/lib/supabase/server'
import { XMLParser } from 'fast-xml-parser'
import * as ftp from 'basic-ftp'
import { Writable } from 'stream'
import { flagRecentlyImportedForReview } from '@/lib/review-checker'
import { syncImagesToProduct } from './image-sync'
import { enrichMatchedProduct } from './product-enrichment'
import { batchEanLookup, type EanMatch } from './ean-lookup'
import { mergeSyncState, prepareImportItems, NO_CHUNKING, type ImportCursor, type RunContext, batchClock, stockQty } from '@/lib/import-run'

// Columbus Marine bruger to XML-filer:
//   ColumbusCommonStock.xml — fælles sortiment (alle kunder)
//   ColumbusStock.xml       — fuldt sortiment inkl. kundespecifikke varer
// Vi bruger ColumbusStock.xml for at få hele katalogget.
const FILES = {
  stockFull: '/V30/ColumbusStock.xml',
}

type ColumbusProduct = {
  ItemId:               string
  ItemGroup:            string
  DiscGroup:            string
  Text:                 string
  InStock:              number
  InStockExpected:      string
  SalesPrice:           number    // indkøbspris
  GrossSalesPrice:      number    // vejledende salgspris
  EAN:                  string
  Height:               number
  Length:               number
  Width:                number
  NetWeight:            number
  PipedItemDetailsText: string    // pipe-separeret beskrivelse
  CatParent:            string
  CatChild:             string
}

export type ColumbusImportProgress = {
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

type ProgressCallback = (p: ColumbusImportProgress) => void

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

// ── XML parser ───────────────────────────────────────────────

const XML_PARSER = new XMLParser({
  ignoreAttributes:    false,
  parseTagValue:       true,
  parseAttributeValue: true,
  isArray: (name) => ['Product'].includes(name),
})

function parseColumbusXml(buf: Buffer): ColumbusProduct[] {
  const text   = buf.toString('utf-8')
  const parsed = XML_PARSER.parse(text)
  return parsed?.ColumbusStock?.ProductList?.Product ?? []
}

// Konverter pipe-separeret tekst til beskrivelse
function formatDescription(piped: unknown): string | null {
  if (!piped) return null
  return String(piped).split('|').map(s => s.trim()).filter(Boolean).join('\n')
}

// ── Produktimport ────────────────────────────────────────────

export async function importColumbus(
  onProgress: ProgressCallback,
  options: Partial<RunContext> = {}
): Promise<void> {
  const { resume, deadline } = { ...NO_CHUNKING, ...options }
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password, sync_state')
    .eq('name', 'Columbus Marine')
    .single()

  if (supErr || !supplier) throw new Error(`Columbus Marine ikke fundet: ${supErr?.message}`)
  if (!supplier.ftp_host) throw new Error('Columbus Marine FTP-legitimationsoplysninger mangler')

  const s           = supplier as SupplierRow
  const SUPPLIER_ID = s.id


  onProgress({
    stage: 'connecting', total: 0, processed: 0, matched: 0,
    staged: 0, updated: 0, skipped: 0, errors: 0,
    message: 'Forbinder til Columbus Marine FTP...',
  })

  const client = await ftpConnect(s)

  try {
    onProgress({
      stage: 'downloading', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: `Henter produktfil fra Columbus Marine FTP (${FILES.stockFull})...`,
    })

    const xmlBuf = await downloadFile(client, FILES.stockFull)

    onProgress({
      stage: 'parsing', total: 0, processed: 0, matched: 0,
      staged: 0, updated: 0, skipped: 0, errors: 0,
      message: 'Parser XML...',
    })

    let all = parseColumbusXml(xmlBuf)

    // Sorteret efter varenummer — en fortsat kørsel springer dem over, der allerede er behandlet
    const { products, total } = await prepareImportItems(SUPPLIER_ID, all, p => String(p.ItemId), p => ({
      'Varenr.':     String(p.ItemId),
      'Navn':        p.Text || null,
      'Indkøbspris': p.SalesPrice      > 0 ? p.SalesPrice      : null,
      'Vejl. pris':  p.GrossSalesPrice > 0 ? p.GrossSalesPrice : null,
      'Lager':       Number(p.InStock) || 0,
      'Varegruppe':  p.ItemGroup || null,
      'EAN':         p.EAN && String(p.EAN) !== '0' ? String(p.EAN) : null,
    }), { resume })

    onProgress({
      stage: 'importing', total, processed: resume?.processed ?? 0, matched: resume?.matched ?? 0,
      staged: resume?.staged ?? 0, updated: resume?.updated ?? 0, skipped: resume?.skipped ?? 0, errors: resume?.errors ?? 0,
      message: resume
        ? `Fortsætter (del ${resume.chunk + 1}) — ${products.length.toLocaleString('da-DK')} af ${total.toLocaleString('da-DK')} produkter tilbage...`
        : `${total.toLocaleString('da-DK')} produkter — starter matching...`,
    })

    // Hent eksisterende product_suppliers og staging — pagineret for at undgå Supabase's 1000-rækkegrænse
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
    const existingBySku = Object.fromEntries(existingSpRows.map(r => [r.supplier_sku, r]))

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
    const existingStaging = Object.fromEntries(existingStagingRows.map(r => [r.normalized_sku, r]))

    const BATCH = 200
    const importStart = resume ? new Date(resume.started_at) : new Date()
    let processed = resume?.processed ?? 0, matched = resume?.matched ?? 0, staged  = resume?.staged ?? 0
    let updated   = resume?.updated   ?? 0, skipped = resume?.skipped ?? 0, errors  = resume?.errors ?? 0
    const errorLog: string[] = [...(resume?.error_log ?? [])]

    const clock = batchClock(deadline)
    for (let i = 0; i < products.length; i += BATCH) {
      // Tiden er ved at løbe ud — gem hvor vi er nået til, så næste del fortsætter herfra
      const timeUp = clock.timeUp()
      if (deadline && i > 0 && timeUp) {
        onProgress({
          stage: 'partial', total, processed, matched, staged, updated, skipped, errors,
          message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} behandlet — fortsætter i næste del...`,
          cursor: { after_sku: String(products[i - 1].ItemId), processed, matched, updated, staged, skipped, errors, error_log: errorLog, started_at: '', chunk: 0 },
        })
        return
      }
      const batch = products.slice(i, i + BATCH)

      const eans = batch.map(p => String(p.EAN || '')).filter(e => e && e !== '0')
      const productByEan = await batchEanLookup(supabase, eans, SUPPLIER_ID)

      // Byg alle DB-operationer for batchen parallelt
      const ops: Promise<void>[] = []

      for (const p of batch) {
        const ean    = (p.EAN && String(p.EAN) !== '0') ? String(p.EAN) : null
        const skuStr = String(p.ItemId)
        const qty    = stockQty(p.InStock)

        const description = formatDescription(p.PipedItemDetailsText)

        const categories: string[] = []
        if (p.CatParent) categories.push(String(p.CatParent))
        if (p.CatChild && p.CatChild !== p.CatParent) categories.push(String(p.CatChild))

        const columbusInStockExpected =
          p.InStockExpected && p.InStockExpected !== '1900-01-01' ? p.InStockExpected : null

        const supplierData = {
          supplier_id:             SUPPLIER_ID,
          supplier_sku:            skuStr,
          supplier_product_name:   p.Text || skuStr,
          purchase_price:          p.SalesPrice      > 0 ? p.SalesPrice      : null,
          recommended_sales_price: p.GrossSalesPrice > 0 ? p.GrossSalesPrice : null,
          supplier_stock_quantity: qty,
          supplier_stock_reserved: 0,
          item_status:             qty > 0 ? 'active' : 'out_of_stock',
          moq:                     1,
          supplier_images:         [],
          // Nye dedikerede kolonner
          in_stock_expected_date:  columbusInStockExpected,
          extra_data: {
            item_group:  p.ItemGroup || null,
            disc_group:  p.DiscGroup || null,
            ean,
          },
          variant_id: null,
          is_active:  true,
        }

        const match = ean ? (productByEan[ean] ?? null) : null
        processed++

        if (match) {
          const enrichData = {
            dimensions: {
              weight: p.NetWeight > 0 ? p.NetWeight : null,
              height: p.Height    > 0 ? p.Height    : null,
              length: p.Length    > 0 ? p.Length    : null,
              width:  p.Width     > 0 ? p.Width     : null,
            },
            descriptions: { description },
            categories,
          }

          const existing = existingBySku[skuStr]
          if (existing) {
            updated++
            ops.push(Promise.resolve(
              supabase.from('product_suppliers')
                .update({
                  ...supplierData,
                  priority:                  existing.priority,
                  supplier_stock_updated_at: new Date().toISOString(),
                })
                .eq('id', existing.id)
            ).then(async ({ error }) => {
              if (error) { const msg = `update ps sku=${skuStr}: ${error.message}`; console.error('[columbus]', msg); errorLog.push(msg); errors++; updated--; return }
              await enrichMatchedProduct(match.productId, enrichData, supabase)
              // Ryd op: marker staging-række som matched hvis den stadig afventer
              const stagingRow = existingStaging[skuStr]
              if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
                await supabase.from('supplier_product_staging')
                  .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                  .eq('id', stagingRow.id)
              }
            }))
          } else {
            matched++
            ops.push(Promise.resolve(
              supabase.from('product_suppliers')
                .insert({ ...supplierData, product_id: match.productId, variant_id: match.variantId, priority: 1 })
            ).then(async ({ error }) => {
              if (error) { const msg = `insert ps sku=${skuStr}: ${error.message}`; console.error('[columbus]', msg); errorLog.push(msg); errors++; matched--; return }
              await enrichMatchedProduct(match.productId, enrichData, supabase)
              // Ryd op: marker staging-række som matched hvis den stadig afventer
              const stagingRow = existingStaging[skuStr]
              if (stagingRow && ['pending_review', 'needs_review'].includes(stagingRow.status)) {
                await supabase.from('supplier_product_staging')
                  .update({ status: 'matched', matched_product_id: match.productId, updated_at: new Date().toISOString() })
                  .eq('id', stagingRow.id)
              }
            }))
          }
        } else {
          const stagingRow = existingStaging[skuStr]

          const rawData = {
            supplier_sku:             skuStr,
            supplier_product_name:    supplierData.supplier_product_name,
            purchase_price:           supplierData.purchase_price,
            recommended_sales_price:  supplierData.recommended_sales_price,
            supplier_stock_quantity:  qty,
            in_stock_expected_date:   columbusInStockExpected,
            description,
            height:  p.Height    > 0 ? p.Height    : null,
            length:  p.Length    > 0 ? p.Length    : null,
            width:   p.Width     > 0 ? p.Width     : null,
            weight:  p.NetWeight > 0 ? p.NetWeight : null,
            categories,
            item_group: p.ItemGroup || null,
            disc_group: p.DiscGroup || null,
            ean,
          }

          if (stagingRow && stagingRow.status !== 'pending_review') {
            skipped++
            ops.push(Promise.resolve(
              supabase.from('supplier_product_staging')
                .update({ raw_data: rawData, updated_at: new Date().toISOString() })
                .eq('id', stagingRow.id)
            ).then(({ error }) => { if (error) { const msg = `update staging sku=${skuStr}: ${error.message}`; console.error('[columbus]', msg); errorLog.push(msg); errors++; skipped-- } }))
          } else {
            const stagingUpsertRow = {
              supplier_id:          SUPPLIER_ID,
              raw_data:             rawData,
              normalized_name:      p.Text || skuStr,
              normalized_ean:       ean,
              normalized_sku:       skuStr,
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
            ).then(({ error }) => { if (error) { const msg = `upsert staging sku=${skuStr}: ${error.message}`; console.error('[columbus]', msg); errorLog.push(msg); errors++; staged-- } }))
          }
        }
      }

      // Vent på alle DB-operationer i batchen parallelt
      await Promise.all(ops)

      onProgress({
        stage: 'importing', total, processed, matched, staged, updated, skipped, errors,
        message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${matched} matchet, ${updated} opdateret, ${staged} til gennemgang`,
      })
    }

    // sync_state flettes med den nyeste version (import-run har skrevet i den undervejs)
    const { error: syncErr } = await supabase.from('suppliers')
      .update({ last_synced_at: new Date().toISOString() })
      .eq('id', SUPPLIER_ID)
    if (syncErr) {
      console.error('[columbus] kunne ikke gemme sync-tidspunkt:', syncErr.message)
      errorLog.push(`Kunne ikke gemme "Sidst synkret": ${syncErr.message}`)
    }
    await mergeSyncState(SUPPLIER_ID, { last_full_sync: new Date().toISOString(), last_import_errors: errorLog.slice(0, 500) })

    await flagRecentlyImportedForReview(SUPPLIER_ID, importStart, supabase)

    onProgress({
      stage: 'done', total, processed, matched, staged, updated, skipped, errors,
      message: `Færdig! ${matched} matchet · ${updated} opdateret · ${staged} afventer gennemgang · ${errors} fejl`
        + (syncErr ? ' — OBS: "Sidst synkret" kunne ikke gemmes' : ''),
    })

  } finally {
    client.close()
  }
}
