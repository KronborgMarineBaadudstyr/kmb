/**
 * Seldén importør
 *
 * Seldén leverer en prisfil — format afklares (CSV/XML/FTP/URL).
 *
 * Når format og adgang er aftalt:
 *   1. Udfyld fetchSeldonFeed() nedenfor.
 *   2. Map hvert item til NormalizedItem (se type i import-engine.ts).
 *   3. Sæt active = true på leverandørrækken i databasen (migration 076).
 *   4. Tilføj cron-rute i vercel.json + lib/cron-schedule.ts.
 *
 * Priser: afklar om feedets vejledende pris er inkl. eller ekskl. moms.
 *   - Inkl. moms → brug direkte som recommended_sales_price
 *   - Ekskl. moms → gang med 1.25 (se kaphorn.ts for eksempel)
 *   - Indkøbspris er ALTID ekskl. moms
 */

import { createServiceClient } from '@/lib/supabase/server'
import { trackImport } from '@/lib/import-run'
import { runSupplierImport, type NormalizedItem } from './import-engine'

const SUPPLIER_NAME = 'Seldén'

export type SeldonImportProgress = {
  stage:     'connecting' | 'downloading' | 'parsing' | 'importing' | 'done' | 'error'
  total:     number
  processed: number
  matched:   number
  staged:    number
  updated:   number
  skipped:   number
  errors:    number
  message:   string
}

type ProgressCallback = (p: SeldonImportProgress) => void

// TODO: implementer når format og adgang er aftalt med Seldén
// async function fetchSeldonFeed(): Promise<NormalizedItem[]> {
//   const rows = ... // hent fra FTP/HTTP/CSV/XML
//   return rows.map(row => ({
//     sku:                     row.ItemNo,
//     ean:                     row.EAN || null,
//     purchase_price:          row.NetPrice > 0 ? row.NetPrice : null,
//     recommended_sales_price: row.RetailPrice > 0 ? row.RetailPrice : null,  // afklar moms
//     stock_quantity:          row.Stock ?? null,
//     name:                    row.Description,
//     description:             row.LongDescription || null,
//     manufacturer_sku:        row.PartNo || null,
//     brand:                   'Seldén',
//     categories:              [row.Category, row.SubCategory].filter(Boolean),
//     images:                  row.ImageURL ? [{ url: row.ImageURL, alt: row.Description, is_primary: true }] : [],
//     extra_data:              { raw: row },
//   }))
// }

export async function importSeldon(onProgress: ProgressCallback): Promise<void> {
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id')
    .eq('name', SUPPLIER_NAME)
    .single()

  if (supErr || !supplier) throw new Error(`${SUPPLIER_NAME} leverandør ikke fundet: ${supErr?.message}`)

  onProgress({ stage: 'connecting', total: 0, processed: 0, matched: 0, staged: 0, updated: 0, skipped: 0, errors: 0, message: `Forbinder til ${SUPPLIER_NAME}...` })

  // TODO: const items = await fetchSeldonFeed()
  throw new Error(`${SUPPLIER_NAME} importør ikke implementeret endnu — afventer datafil og format fra leverandøren`)

  // Når feed er klar, erstat throw med:
  // await runSupplierImport({
  //   supplierId:   supplier.id,
  //   supplierName: SUPPLIER_NAME,
  //   items,
  //   total: items.length,
  //   imageTag: 'seldon',
  //   onProgress: p => onProgress({ ...p, stage: p.stage as SeldonImportProgress['stage'] }),
  // })
}
