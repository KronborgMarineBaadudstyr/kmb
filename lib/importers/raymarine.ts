/**
 * Raymarine importør
 *
 * Raymarine (raymarine.com) — chartplotters, AIS, autopilot, top 300 varer. Vejledende priser er inkl. moms — brug direkte som recommended_sales_price.
 *
 * Implementering:
 *   1. Udfyld fetchRaymarineFeed() nedenfor.
 *   2. Map hvert item til NormalizedItem (lib/importers/import-engine.ts).
 *   3. Skriv en migration med næste ledige nummer, der opretter leverandørrækken (active = true).
 *   4. Tilføj cron-rute i vercel.json + lib/cron-schedule.ts.
 */

import { createServiceClient } from '@/lib/supabase/server'
import { runSupplierImport, type NormalizedItem } from './import-engine'

const SUPPLIER_NAME = 'Raymarine'

export type RaymarineImportProgress = {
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

type ProgressCallback = (p: RaymarineImportProgress) => void

// TODO: implementer når format og adgang er aftalt
// async function fetchRaymarineFeed(): Promise<NormalizedItem[]> {
//   const rows = ... // hent fra FTP/HTTP/CSV/XML
//   return rows.map(row => ({
//     sku:                     row.ItemNo,
//     ean:                     row.EAN || null,
//     purchase_price:          row.NetPrice  > 0 ? row.NetPrice  : null,
//     recommended_sales_price: row.RetailPrice > 0 ? row.RetailPrice : null,
//     stock_quantity:          row.Stock ?? null,
//     name:                    row.Description,
//     categories:              [row.Category, row.SubCategory].filter(Boolean),
//     images:                  row.ImageURL ? [{ url: row.ImageURL, alt: row.Description, is_primary: true }] : [],
//     extra_data:              { raw: row },
//   }))
// }

export async function importRaymarine(onProgress: ProgressCallback): Promise<void> {
  const supabase = createServiceClient()

  const { data: supplier, error: supErr } = await supabase
    .from('suppliers')
    .select('id')
    .eq('name', SUPPLIER_NAME)
    .single()

  if (supErr || !supplier) throw new Error(`${SUPPLIER_NAME} leverandør ikke fundet: ${supErr?.message}`)

  onProgress({ stage: 'connecting', total: 0, processed: 0, matched: 0, staged: 0, updated: 0, skipped: 0, errors: 0, message: `Forbinder til ${SUPPLIER_NAME}...` })

  // TODO: const items = await fetchRaymarineFeed()
  throw new Error(`${SUPPLIER_NAME} importør ikke implementeret endnu — afventer datafil og format fra leverandøren`)

  // Når feed er klar, erstat throw med:
  // await runSupplierImport({
  //   supplierId:   supplier.id,
  //   items,
  //   source:     'raymarine',
  //   options,   // RunContext fra trackImport (opdelt kørsel)
  //   onProgress: p => onProgress({ ...p, stage: p.stage as RaymarineImportProgress['stage'] }),
  // })
}
