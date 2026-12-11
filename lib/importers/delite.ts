/**
 * Delite importør (delite.dk — lamper, barometre, ure, skibsklokker, reservedele)
 *
 * Delite sender en årlig forhandlerprisliste som Excel, fx "DKK dealer price list 2027.xlsx", der uploades på
 * Leverandører (/api/import/delite). Ét ark med kolonnerne:
 *   Varenr. | <titel, fx "DKK forhandlerprisliste - 2027"> = varenavn | Indkøbspris | Vejl. udsalgspris | Stregkode
 * Nederst står Delites adresse i navnekolonnen (rækker uden varenr. springes over).
 *
 * - Varenr. er tekst med foranstillede nuller ("0065") og mellemrum ("480 HT") — bruges uændret
 * - Indkøbspris er ekskl. moms, Vejl. udsalgspris inkl. moms (alle nye leverandører, Kåre 4/12) — begge hele kroner
 * - Stregkode = EAN; ca. 55 varer har ingen
 * - Ingen lager, kategorier, billeder, beskrivelser eller minimumsordre i filen
 * - Mål står kun i varenavnet ("300 mm", "ø50x240mm", "6''", "1,65kg") — motoren læser dem selv ud (measures-from-text.ts)
 * - Brand pr. vare: filen har intet brand-felt, så motoren finder det i navnet ud fra kendte brands
 *   (listen blander Delites egne varer med fx "VION", "Altitude", "E.S. Sørensen")
 *
 * Kolonnerne findes ud fra overskrifterne, ikke placeringen, så en ny årgang med flyttede kolonner stadig læses.
 */
import * as XLSX from 'xlsx'
import { createServiceClient } from '@/lib/supabase/server'
import { runSupplierImport, type NormalizedItem, type ImportEngineProgress } from './import-engine'

export const SUPPLIER_NAME = 'Delite'

export type DeliteImportProgress = Omit<ImportEngineProgress, 'stage'> & {
  stage: 'parsing' | ImportEngineProgress['stage']
}

const norm = (h: unknown) => String(h ?? '').toLowerCase().replace(/[^a-zæøå0-9]/g, '')

function num(v: unknown): number | null {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).trim().replace(/\s|kr\.?/gi, '')
  // Dansk talformat "1.234,50" → 1234.5; "1234.5" bevares
  const n = Number(/,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''))
  return Number.isFinite(n) ? n : null
}

function ean(v: unknown): string | null {
  if (v == null) return null
  const s = (typeof v === 'number' ? String(Math.round(v)) : String(v)).trim()
  return /^\d{8,14}$/.test(s) && !/^0+$/.test(s) ? s : null
}

export type DeliteColumns = { sku: number; name: number; purchase: number; retail: number; ean: number }

// Finder kolonnerne ud fra overskriftsrækken. Navnekolonnen har ingen fast overskrift (årets titel) —
// den er kolonnen med "prisliste"/"price list"/"navn"/"beskrivelse", ellers den første kolonne uden anden betydning.
export function findColumns(header: unknown[]): DeliteColumns {
  const h = header.map(norm)
  const find = (...keys: string[]) => h.findIndex(c => keys.some(k => c.includes(k)))
  const sku      = find('varenr', 'itemno', 'artnr')
  const retail   = find('vejl', 'udsalg', 'retail', 'rrp')
  const purchase = h.findIndex((c, i) => i !== retail && ['indkøb', 'indkob', 'netto', 'dealer', 'forhandlerpris'].some(k => c.includes(k)) && !c.includes('prisliste') && !c.includes('pricelist'))
  const eanCol   = find('stregkode', 'ean', 'barcode', 'gtin')
  const used = new Set([sku, retail, purchase, eanCol])
  let name = h.findIndex((c, i) => !used.has(i) && ['prisliste', 'pricelist', 'navn', 'beskrivelse', 'description', 'tekst'].some(k => c.includes(k)))
  if (name < 0) name = h.findIndex((_, i) => !used.has(i))
  const missing = Object.entries({ 'Varenr.': sku, 'Indkøbspris': purchase, 'Vejl. udsalgspris': retail, 'Stregkode': eanCol, 'varenavn': name })
    .filter(([, i]) => i < 0).map(([k]) => k)
  if (missing.length) throw new Error(`Delites prisliste mangler kolonnen ${missing.join(', ')} (fandt: ${header.map(String).join(' | ')})`)
  return { sku, name, purchase, retail, ean: eanCol }
}

// Rækker → fælles format (ren funktion, testbar uden database)
export function parseDeliteRows(rows: unknown[][]): NormalizedItem[] {
  const headerAt = rows.findIndex(r => r.some(c => norm(c).includes('varenr')))
  if (headerAt < 0) throw new Error('Kunne ikke finde overskriftsrækken (kolonnen "Varenr.") i Delites prisliste')
  const col = findColumns(rows[headerAt])
  const out: NormalizedItem[] = []
  for (const r of rows.slice(headerAt + 1)) {
    const sku  = String(r[col.sku] ?? '').trim()
    const name = String(r[col.name] ?? '').replace(/\s+/g, ' ').trim()
    if (!sku || !name) continue                       // tomme rækker og Delites adresse nederst
    out.push({
      sku, name,
      ean:                     ean(r[col.ean]),
      purchase_price:          num(r[col.purchase]),
      recommended_sales_price: num(r[col.retail]),   // inkl. moms — bruges direkte
      stock_quantity:          null,                  // filen har intet lager
    })
  }
  return out
}

export function parseDeliteXlsx(buffer: Buffer): NormalizedItem[] {
  const wb = XLSX.read(buffer, { type: 'buffer' })
  const ws = wb.Sheets[wb.SheetNames[0]]
  if (!ws) throw new Error('Delites prisliste har intet ark')
  // raw: tal som tal; tekstceller (varenr. med foranstillede nuller, EAN) forbliver tekst
  return parseDeliteRows(XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: null }))
}

export async function importDelite(buffer: Buffer, onProgress: (p: DeliteImportProgress) => void): Promise<void> {
  const supabase = createServiceClient()
  const { data: supplier, error } = await supabase.from('suppliers').select('id').eq('name', SUPPLIER_NAME).single()
  if (error || !supplier) throw new Error(`${SUPPLIER_NAME} findes ikke som leverandør — kør migration 092 (${error?.message ?? 'ingen række'})`)

  onProgress({ stage: 'parsing', total: 0, processed: 0, matched: 0, staged: 0, updated: 0, skipped: 0, errors: 0, message: 'Læser prislisten...' })
  const items = parseDeliteXlsx(buffer)
  if (!items.length) throw new Error('Ingen varer fundet i filen — er det Delites forhandlerprisliste?')

  // ~700 varer: kører i én del (ingen opdeling nødvendig)
  await runSupplierImport({ supplierId: supplier.id, source: 'delite', items, onProgress })
}
