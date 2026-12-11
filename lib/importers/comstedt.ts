/**
 * Comstedt importør (Alliance Marine-gruppen — samme partnerkanal som Plastimo, Kent, VDM og Intermer)
 *
 * Alliance Marine lægger én fil pr. datterselskab på en SFTP-server, der er dedikeret til os (Azure blob storage):
 *   /products/comstedt_products_<partner>.csv
 * - Pipe-separeret ("|"), punktum som decimaltegn, første linje = overskrifter. Fuld fil hver gang: står en vare der
 *   ikke, kan den ikke længere købes (bliver "udgået" via "sidst set")
 * - Produktdata og priser opdateres én gang i døgnet, lagertal hver halve time (lageropdateringen læser samme fil)
 * - Priser: "Public Price Ex VAT" = vejl. udsalgspris UDEN moms → ganges med 1,25 (Kåre 11/12 — undtagelse fra
 *   reglen om, at nye leverandører er inkl. moms; samme som Kap-Horn). "Net price Ex VAT" = vores indkøbspris
 * - Kategorier i tre niveauer: Universe › Family › Department (leverandørkategorier — læres til vores træ)
 * - Parent ID = overprodukt (varianter); Brand pr. vare; vægt i kg, mål i cm, op til 3 billeder
 * - Status: "Activ", "End of Life", "Dead" — Dead springes over (kan ikke købes)
 * - Ordrer (API med IP-whitelist) og ordrestatus (/orders) er ikke en del af importen
 *
 * Login: ftp_host/ftp_user/ftp_password på leverandørrækken (som Palby, Columbus og Kap-Horn — sættes med SQL i Supabase,
 * se migration 095), ellers COMSTEDT_SFTP_HOST / COMSTEDT_SFTP_USER / COMSTEDT_SFTP_PASSWORD. Aldrig i repoet.
 *
 * Kolonnerne findes ud fra overskrifterne (store/små bogstaver, mellemrum og tegn ignoreres), ikke placeringen.
 */
import SftpClient from 'ssh2-sftp-client'
import { createServiceClient } from '@/lib/supabase/server'
import { stockQty, mergeSyncState, type RunContext } from '@/lib/import-run'
import { runSupplierImport, type NormalizedItem, type ImportEngineProgress } from './import-engine'

export const SUPPLIER_NAME = 'Comstedt'
const PRODUCTS_DIR = '/products'
const FILE_PATTERN = /^comstedt_products_.*\.csv$/i
const VAT = 1.25

export type ComstedtImportProgress = Omit<ImportEngineProgress, 'stage'> & {
  stage: 'connecting' | 'downloading' | 'parsing' | ImportEngineProgress['stage']
}
export type ComstedtStockProgress = {
  stage:     'connecting' | 'downloading' | 'parsing' | 'importing' | 'done' | 'error'
  total:     number
  processed: number
  updated:   number
  skipped:   number
  errors:    number
  message:   string
}

// ── Læsning af filen (rene funktioner) ────────────────────────────────────────

const norm = (h: unknown) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

// Filens overskrifter → vores navne. Flere stavemåder pr. felt (dokumentationen staver fx "Lenght")
const COLUMNS = {
  partner:        ['partner', 'partnerid'],
  subsidiary:     ['subsidiary'],
  sku:            ['sku', 'itemcode', 'productsku'],
  barcode:        ['barcode', 'ean', 'ean14', 'gtin'],
  publicPrice:    ['publicpriceexvat', 'publicprice'],
  netPrice:       ['netpriceexvat', 'netprice'],
  stock:          ['availablestock', 'stock'],
  name:           ['itemdescription'],
  nameEn:         ['itemdescriptionen'],
  short:          ['shortdescription'],
  shortEn:        ['shortdescriptionen'],
  long:           ['longdescription'],
  longEn:         ['longdescriptionen'],
  universe:       ['universe'],
  universeEn:     ['universeen'],
  family:         ['family'],
  familyEn:       ['familyen'],
  department:     ['department'],
  departmentEn:   ['departmenten'],
  parentId:       ['parentid'],
  parentName:     ['parentdesignation'],
  parentNameEn:   ['parentdesignationen'],
  brand:          ['brand'],
  salesUnit:      ['salesunit'],
  packaging:      ['packaging'],
  minQty:         ['minimumsalesquantity', 'minimumquantity', 'moq'],
  multiple:       ['multiplesalesquantity', 'multiplequantity'],
  dangerous:      ['dangerous'],
  pyrotechnic:    ['pyrotechnic'],
  weight:         ['weight'],
  length:         ['length', 'lenght'],
  width:          ['width'],
  height:         ['height'],
  volume:         ['volume'],
  picture1:       ['picture1'],
  picture2:       ['picture2'],
  picture3:       ['picture3'],
  country:        ['countryorigin', 'countryoforigin'],
  hsCode:         ['customstariffcodehscode', 'hscode', 'customstariffcode'],
  status:         ['productstatus', 'status'],
} as const
export type ComstedtColumn = keyof typeof COLUMNS
const REQUIRED: ComstedtColumn[] = ['sku', 'name', 'publicPrice']

export function findColumns(header: string[]): Partial<Record<ComstedtColumn, number>> {
  const h = header.map(norm)
  const out: Partial<Record<ComstedtColumn, number>> = {}
  for (const [key, names] of Object.entries(COLUMNS) as [ComstedtColumn, readonly string[]][]) {
    const i = h.findIndex(c => names.includes(c))
    if (i >= 0) out[key] = i
  }
  // Uden "Item Description" bruges den engelske
  if (out.name == null && out.nameEn != null) out.name = out.nameEn
  const missing = REQUIRED.filter(k => out[k] == null)
  if (missing.length) throw new Error(`Comstedts fil mangler kolonnen ${missing.join(', ')} (fandt: ${header.join(' | ')})`)
  return out
}

// Én linje → felter. Felter kan stå i anførselstegn ("" = et anførselstegn); "|" inde i anførselstegn er tekst
export function splitLine(line: string, sep = '|'): string[] {
  return scanLine(line, sep).fields
}

function scanLine(line: string, sep = '|'): { fields: string[]; open: boolean } {
  const out: string[] = []
  let cur = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (c === '"') quoted = false
      else cur += c
    } else if (c === '"' && cur.trim() === '') { quoted = true; cur = '' }
    else if (c === sep) { out.push(cur); cur = '' }
    else cur += c
  }
  out.push(cur)
  return { fields: out.map(s => s.trim()), open: quoted }
}

// Linjer. Et linjeskift inde i et felt i anførselstegn (lange beskrivelser) hører til feltet. Anførselstegn midt i et
// felt (6" = tommer) åbner ikke et citat
export function splitRows(text: string): string[] {
  const rows: string[] = []
  let cur: string | null = null
  for (const line of text.split(/\r?\n/)) {
    cur = cur == null ? line : `${cur}\n${line}`
    if (!scanLine(cur).open) { if (cur.trim()) rows.push(cur); cur = null }
  }
  if (cur?.trim()) rows.push(cur)
  return rows
}

// Punktum som decimaltegn ifølge Alliance Marine — men eksemplerne har også komma ("10,5"); begge læses
export function num(v: string | undefined): number | null {
  const s = (v ?? '').trim().replace(/\s/g, '')
  if (!s) return null
  const n = Number(/^-?\d{1,3}(\.\d{3})+,\d+$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

// EAN-14 med indikator 0 er samme kode som EAN-13 — vi gemmer 13 cifre (som de andre leverandører)
export function ean(v: string | undefined): string | null {
  const s = (v ?? '').replace(/\s/g, '')
  if (!/^\d{8,14}$/.test(s) || /^0+$/.test(s)) return null
  return s.length === 14 && s.startsWith('0') ? s.slice(1) : s
}

const bool = (v: string | undefined) => /^(true|1|yes|y|ja|x)$/i.test((v ?? '').trim())
const text = (v: string | undefined) => { const s = (v ?? '').replace(/\s+/g, ' ').trim(); return s || null }
const url  = (v: string | undefined) => { const s = (v ?? '').trim(); return /^https?:\/\/\S+$/i.test(s) ? s : null }
const round2 = (n: number) => Math.round(n * 100) / 100

export function isDead(status: string | null): boolean {
  return !!status && /^dead$/i.test(status.trim())
}

export function decodeFile(buf: Buffer): string {
  // UTF-8 som standard; er filen ikke gyldig UTF-8, er den Windows-1252
  let s: string
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf) }
  catch { s = new TextDecoder('windows-1252').decode(buf) }
  return s.replace(/^﻿/, '')
}

// Filens tekst → fælles format (ren funktion, testbar uden database)
export function parseComstedtCsv(content: string): { items: NormalizedItem[]; dead: number } {
  const rows = splitRows(content)
  if (!rows.length) return { items: [], dead: 0 }
  const col = findColumns(splitLine(rows[0]))
  const items: NormalizedItem[] = []
  let dead = 0

  for (const row of rows.slice(1)) {
    const f = splitLine(row)
    const get = (k: ComstedtColumn) => (col[k] != null ? f[col[k]!] : undefined)
    const sku  = text(get('sku'))
    const name = text(get('name')) ?? text(get('nameEn'))
    if (!sku || !name) continue
    const status = text(get('status'))
    if (isDead(status)) { dead++; continue }

    const publicEx = num(get('publicPrice'))
    const net      = num(get('netPrice'))
    const local = [text(get('universe')), text(get('family')), text(get('department'))]
    const en    = [text(get('universeEn')), text(get('familyEn')), text(get('departmentEn'))]
    const categories = (local.some(Boolean) ? local : en).filter((c): c is string => !!c)
    const images = (['picture1', 'picture2', 'picture3'] as const)
      .map(k => url(get(k))).filter((u): u is string => !!u)
      .map((u, i) => ({ url: u, alt: name, is_primary: i === 0 }))
    const cm = (k: ComstedtColumn) => { const n = num(get(k)); return n && n > 0 ? { value: n, unit: 'cm' as const } : null }
    const kg = num(get('weight'))
    const packaging = num(get('packaging'))
    const multiple  = num(get('multiple'))
    const minQty    = num(get('minQty'))

    items.push({
      sku, name,
      ean:                     ean(get('barcode')),
      purchase_price:          net != null && net > 0 ? round2(net) : null,
      recommended_sales_price: publicEx != null && publicEx > 0 ? round2(publicEx * VAT) : null,
      stock_quantity:          num(get('stock')),
      short_description:       text(get('short')) ?? text(get('shortEn')),
      description:             text(get('long')) ?? text(get('longEn')),
      brand:                   text(get('brand')),
      unit:                    text(get('salesUnit')),
      unit_size:               packaging && packaging > 1 ? packaging : null,
      weight:                  kg && kg > 0 ? { value: kg, unit: 'kg' } : null,
      length:                  cm('length'),
      width:                   cm('width'),
      height:                  cm('height'),
      categories,
      parent_sku:              text(get('parentId')),
      images,
      moq:                     minQty && minQty > 0 ? minQty : null,
      extra_data: {
        vejl_excl_moms:   publicEx,                        // tallet fra filen (uden moms)
        order_multiple:   multiple && multiple > 1 ? multiple : null,
        packaging:        packaging ?? null,
        dangerous:        bool(get('dangerous')),
        pyrotechnic:      bool(get('pyrotechnic')),
        volume_cm3:       num(get('volume')),
        country_origin:   text(get('country')),
        hs_code:          text(get('hsCode')),
        supplier_status:  status,
        parent_name:      text(get('parentName')) ?? text(get('parentNameEn')),
        name_en:          text(get('nameEn')),
        categories_en:    en.filter(Boolean),
        subsidiary:       text(get('subsidiary')),
      },
    })
  }
  return { items, dead }
}

// ── SFTP ──────────────────────────────────────────────────────────────────────

type SupplierRow = { id: string; ftp_host: string | null; ftp_port: number | null; ftp_user: string | null; ftp_password: string | null }

function credentials(s: SupplierRow) {
  const host     = s.ftp_host     || process.env.COMSTEDT_SFTP_HOST
  const username = s.ftp_user     || process.env.COMSTEDT_SFTP_USER
  const password = s.ftp_password || process.env.COMSTEDT_SFTP_PASSWORD
  const port     = Number(s.ftp_port || process.env.COMSTEDT_SFTP_PORT || 22)
  if (!host || !username || !password) {
    throw new Error('Comstedts SFTP-login mangler — sæt ftp_host, ftp_user og ftp_password på Comstedt-rækken i Supabase (se migration 095)')
  }
  // SFTP kører altid på port 22 hos Alliance Marine; FTP-standardporten 21 på leverandørrækken betyder "ikke sat"
  return { host, username, password, port: port === 21 ? 22 : port }
}

async function loadSupplier(): Promise<SupplierRow> {
  const supabase = createServiceClient()
  const { data, error } = await supabase.from('suppliers')
    .select('id, ftp_host, ftp_port, ftp_user, ftp_password').eq('name', SUPPLIER_NAME).single()
  if (error || !data) throw new Error(`${SUPPLIER_NAME} findes ikke som leverandør — kør migration 095 (${error?.message ?? 'ingen række'})`)
  return data as SupplierRow
}

// Henter den nyeste comstedt_products_*.csv i /products
export async function downloadComstedtFile(s: SupplierRow): Promise<{ name: string; buffer: Buffer }> {
  const sftp = new SftpClient('comstedt')
  try {
    await sftp.connect({ ...credentials(s), readyTimeout: 30_000 })
    const files = (await sftp.list(PRODUCTS_DIR)).filter(f => f.type === '-' && FILE_PATTERN.test(f.name))
    if (!files.length) throw new Error(`Ingen comstedt_products_*.csv i ${PRODUCTS_DIR} på Comstedts SFTP`)
    const file = files.sort((a, b) => b.modifyTime - a.modifyTime)[0]
    const buffer = await sftp.get(`${PRODUCTS_DIR}/${file.name}`) as Buffer
    return { name: file.name, buffer }
  } finally {
    await sftp.end().catch(() => {})
  }
}

// ── Produktimport ─────────────────────────────────────────────────────────────

// Kører i dele á ca. 3½ min (RunContext) — som Columbus og Kap-Horn
export async function importComstedt(
  onProgress: (p: ComstedtImportProgress) => void,
  options: Partial<RunContext> = {},
): Promise<void> {
  const supplier = await loadSupplier()
  const zero = { total: 0, processed: 0, matched: 0, staged: 0, updated: 0, skipped: 0, errors: 0 }

  onProgress({ stage: 'connecting', ...zero, message: 'Forbinder til Comstedts SFTP...' })
  const { name, buffer } = await downloadComstedtFile(supplier)
  onProgress({ stage: 'parsing', ...zero, message: `Læser ${name}...` })
  const { items, dead } = parseComstedtCsv(decodeFile(buffer))
  if (!items.length) throw new Error(`Ingen varer fundet i ${name}`)
  if (dead) console.log(`[comstedt] ${dead} varer med status Dead sprunget over`)

  await runSupplierImport({ supplierId: supplier.id, source: 'comstedt', items, options, onProgress })
}

// ── Lageropdatering ───────────────────────────────────────────────────────────

// Samme fil — kun lagertallet på kendte leverandørvarer. Samles pr. lagertal (som Palby), så ~10.000 varer klares
// med få kald. Nye varer kommer først med produktimporten.
export async function syncComstedtStock(onProgress: (p: ComstedtStockProgress) => void): Promise<void> {
  const supabase = createServiceClient()
  const supplier = await loadSupplier()
  const zero = { total: 0, processed: 0, updated: 0, skipped: 0, errors: 0 }

  onProgress({ stage: 'connecting', ...zero, message: 'Forbinder til Comstedts SFTP...' })
  const { name, buffer } = await downloadComstedtFile(supplier)
  onProgress({ stage: 'parsing', ...zero, message: `Læser ${name}...` })
  const { items } = parseComstedtCsv(decodeFile(buffer))
  const total = items.length

  const existing = new Map<string, string>()
  for (let p = 0; ; p++) {
    const { data, error } = await supabase.from('product_suppliers')
      .select('id, supplier_sku').eq('supplier_id', supplier.id).order('id').range(p * 1000, p * 1000 + 999)
    if (error) throw new Error(`Kunne ikke hente Comstedts leverandørvarer: ${error.message}`)
    for (const r of (data ?? []) as { id: string; supplier_sku: string }[]) existing.set(r.supplier_sku, r.id)
    if (!data || data.length < 1000) break
  }

  const byQty = new Map<number, string[]>()
  let skipped = 0
  for (const it of items) {
    const id = existing.get(it.sku)
    if (!id || it.stock_quantity == null) { skipped++; continue }
    const q = stockQty(it.stock_quantity)
    byQty.set(q, [...(byQty.get(q) ?? []), id])
  }

  onProgress({ stage: 'importing', total, processed: 0, updated: 0, skipped, errors: 0, message: `${total.toLocaleString('da-DK')} varer — opdaterer lager...` })
  const now = new Date().toISOString()
  let processed = 0, updated = 0, errors = 0
  for (const [qty, ids] of byQty) {
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200)
      const { error } = await supabase.from('product_suppliers').update({
        supplier_stock_quantity: qty, supplier_stock_updated_at: now, item_status: qty > 0 ? 'active' : 'out_of_stock',
      }).in('id', chunk)
      if (error) { errors += chunk.length; console.error('[comstedt] lager:', error.message) } else updated += chunk.length
      processed += chunk.length
    }
    onProgress({ stage: 'importing', total, processed, updated, skipped, errors, message: `${processed.toLocaleString('da-DK')} / ${total.toLocaleString('da-DK')} — ${updated} opdateret` })
  }

  await mergeSyncState(supplier.id, { last_stock_sync: now })
  onProgress({ stage: 'done', total, processed, updated, skipped, errors, message: `Lager opdateret! ${updated} varer · ${skipped} ikke kendt endnu · ${errors} fejl` })
}
