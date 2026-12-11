// extractAttributes() — fælles motor: finder en vares egenskaber ens for alle leverandører (ren funktion)
//
// Kilder i prioriteret rækkefølge (første fund pr. egenskab vinder):
//   1. feed    — leverandørens egne felter (Kap-Horn Farve/Size, Palby Variant, Columbus' målkolonner …)
//   2. details — leverandørens specifikationer som nøgle/værdi (Engholms details: "Ø": "3 mm")
//   3. name    — varenavnet: "Brudstyrke 800 kg", mål (measuresFromText), 12V/100Ah/5 l, gevind M8, farver, form, materiale
// Tal omregnes til egenskabens enhed (Diameter i mm, Længde i cm …) og skrives ens ("2,5 mm"). Et tal uden enhed
// omregnes aldrig — det gemmes som teksten fra leverandøren. Ukendte feltnavne bevares (known: false).
import { measuresFromText, type MeasureKind } from '@/lib/importers/measures-from-text'
import { findDef, type AttributeDef } from './defs'
import { convertUnit, formatNumber, formatNumbers, parseNum, unitInfo, unitSpellings, type Dimension } from './units'

export type AttrSource = 'feed' | 'details' | 'name'
export type FoundAttribute = {
  name: string
  value: string
  number?: number        // i egenskabens enhed (kun tal-egenskaber med kendt enhed)
  unit?: string
  source: AttrSource
  raw: string            // det der stod hos leverandøren
  known: boolean         // findes i vores liste over egenskaber
}
export type AttributeInput = {
  name?: string | null
  fields?: Array<{ name: string; value: string | number | null | undefined; unit?: string | null }> | null
  details?: Record<string, string | number | null | undefined> | null
}

const NUM = String.raw`(\d+(?:[.,]\d+)?)`
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const B = String.raw`(?<![\p{L}\d])`             // ordgrænse der også virker for æøå
const E = String.raw`(?![\p{L}\d])`
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// Mål fra measuresFromText → vores egenskaber
const MEASURE_ATTR: Record<MeasureKind, string> = {
  weight: 'Vægt', length: 'Længde', width: 'Bredde', height: 'Højde', depth: 'Dybde', diameter: 'Diameter', size: 'Mål',
}

function numberValue(def: AttributeDef, n: number, fromUnit: string | null | undefined): { value: string; number?: number; unit?: string } | null {
  if (!(n >= 0) || !Number.isFinite(n)) return null
  if (def.unit && fromUnit) {
    const c = convertUnit(n, fromUnit, def.unit)
    if (c != null) return { value: formatNumber(c, def.unit), number: Math.round(c * 1000) / 1000, unit: def.unit }
  }
  return null
}

// Én værdi fra et felt (feed/details) oversat til egenskabens form
function normalizeValue(def: AttributeDef, raw: string, unitHint?: string | null): { value: string; number?: number; unit?: string } {
  const text = raw.trim()
  if (def.kind === 'number') {
    const m = text.replace(/^ø\s*/i, '').match(new RegExp(String.raw`^${NUM}\s*([a-zæøå"']+)?`, 'i'))
    if (m) {
      const unit = m[2] && unitInfo(m[2]) ? m[2] : unitHint
      const nv = numberValue(def, parseNum(m[1]), unit)
      if (nv) return nv
    }
    return { value: text }
  }
  if (def.kind === 'list') {
    const one = (s: string) => canonical(def, s) ?? cap(s.trim())
    const parts = text.split(/\s*[\/,]\s*/).filter(Boolean)
    return { value: canonical(def, text) ?? parts.map(one).join('/') }
  }
  return { value: text }
}

function canonical(def: AttributeDef, s: string): string | null {
  const w = s.trim().toLowerCase()
  const hit = def.values.find(v => v.value.toLowerCase() === w || v.synonyms.some(x => x.toLowerCase() === w))
  return hit?.value ?? null
}

export function extractAttributes(input: AttributeInput, defs: AttributeDef[]): FoundAttribute[] {
  const out: FoundAttribute[] = []
  const has = (name: string) => out.some(a => a.name.toLowerCase() === name.toLowerCase())
  const add = (a: FoundAttribute) => { if (a.value && !has(a.name)) out.push(a) }

  const fromField = (label: string, rawValue: unknown, source: AttrSource, unit?: string | null) => {
    if (rawValue == null) return
    const raw = String(rawValue).trim()
    if (!raw || !label.trim()) return
    const def = findDef(label, defs)
    if (!def) return add({ name: label.trim(), value: raw, source, raw, known: false })
    add({ name: def.name, ...normalizeValue(def, raw, unit), source, raw, known: true })
  }
  for (const f of input.fields ?? []) fromField(f.name, f.value, 'feed', f.unit)
  for (const [k, val] of Object.entries(input.details ?? {})) fromField(k, val, 'details')

  const name = input.name?.trim()
  if (name) fromName(name, defs, add)
  return out
}

function fromName(name: string, defs: AttributeDef[], add: (a: FoundAttribute) => void) {
  let s = ` ${name} `
  const blank = (i: number, len: number) => { s = s.slice(0, i) + ' '.repeat(len) + s.slice(i + len) }
  const numberDefs = defs.filter(d => d.kind === 'number' && unitInfo(d.unit))

  // 1. Tal med egenskabens navn foran: "Brudstyrke 800 kg", "Effekt: 25W"
  for (const def of numberDefs) {
    const dim = unitInfo(def.unit)!.dim
    const words = [def.name, ...def.aliases].filter(w => w.length > 2).map(esc).join('|')
    const re = new RegExp(String.raw`${B}(?:${words})\.?\s*[:=]?\s*${NUM}\s*(${unitSpellings(dim).map(esc).join('|')})${E}`, 'giu')
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) {
      const nv = numberValue(def, parseNum(m[1]), m[2])
      if (nv) { add({ name: def.name, ...nv, source: 'name', raw: m[0].trim(), known: true }); blank(m.index, m[0].length) }
    }
  }

  // 2. Gevind (M8, M10x1,25) — før målene, som ignorerer gevind
  const gevind = defs.find(d => d.name.toLowerCase() === 'gevind')
  if (gevind) {
    const m = s.match(new RegExp(String.raw`${B}M(\d+(?:[.,]\d+)?)(?:\s*x\s*(\d+(?:[.,]\d+)?))?${E}`, 'u'))
    if (m) add({ name: gevind.name, value: `M${m[1].replace('.', ',')}`, source: 'name', raw: m[0], known: true })
  }

  // 3. Længde/vægt (measuresFromText): vægt, L×B×H, diameter, ord foran — og hvad der er tilbage som "Mål"
  // Flere mål uden kendt led fra samme sted ("15x58 cm") bliver ét "Mål": 150 x 580 mm
  const measures = measuresFromText(s).measures
  for (const found of measures) {
    const def = defs.find(d => d.name === MEASURE_ATTR[found.kind] && d.kind === 'number')
    if (!def) continue
    const nv = found.kg != null ? numberValue(def, found.kg, 'kg') : found.cm != null ? numberValue(def, found.cm, 'cm') : null
    if (!nv) continue
    if (found.kind === 'size' && def.unit) {
      const same = measures.filter(x => x.kind === 'size' && x.text === found.text && x.cm != null)
      if (same.length > 1) {
        const nums = same.map(x => convertUnit(x.cm!, 'cm', def.unit!)!)
        nv.value = formatNumbers(nums, def.unit)
      }
    }
    add({ name: def.name, ...nv, source: 'name', raw: found.text, known: true })
  }

  // 4. Andre tal med enhed: 12V, 100 Ah, 5 l, 25W, 10A — første egenskab med den dimension
  const seenDim = new Set<Dimension>(['length', 'weight'])
  for (const def of numberDefs) {
    const dim = unitInfo(def.unit)!.dim
    if (seenDim.has(dim)) continue
    seenDim.add(dim)
    const m = s.match(new RegExp(String.raw`${B}${NUM}\s*(${unitSpellings(dim).map(esc).join('|')})${E}`, 'iu'))
    if (!m) continue
    const nv = numberValue(def, parseNum(m[1]), m[2])
    if (nv) add({ name: def.name, ...nv, source: 'name', raw: m[0].trim(), known: true })
  }

  // 5. Liste-egenskaber: farve, form, materiale, størrelse — ord og udtryk fra værdierne og synonymerne
  for (const def of defs.filter(d => d.kind === 'list')) {
    const isSize = def.name.toLowerCase() === 'størrelse'
    // Alle fund — det længste udtryk vinder, så "wine red" ikke også giver Rød
    const cands: { at: number; end: number; value: string; raw: string }[] = []
    for (const val of def.values) {
      for (const word of [val.value, ...val.synonyms]) {
        if (!word.trim()) continue
        const re = new RegExp(String.raw`${B}${esc(word.trim())}${E}`, 'giu')
        let m: RegExpExecArray | null
        while ((m = re.exec(s))) {
          // Størrelse i et navn kun med "str."/"size" foran, eller som sidste ord — "medium size miner's lamp" og
          // "small porthole" er ikke tøjstørrelser. Korte koder (S, M, XL) som sidste ord skal stå med versaler
          if (isSize) {
            const before = s.slice(0, m.index)
            const labelled = /(?:str|størrelse|size)\.?\s*:?\s*$/i.test(before)
            const last = !s.slice(m.index + m[0].length).trim() && (word.trim().length > 4 || m[0] === m[0].toUpperCase())
            if (!labelled && !last) continue
          }
          cands.push({ at: m.index, end: m.index + m[0].length, value: val.value, raw: m[0] })
        }
      }
    }
    cands.sort((a, b) => (b.end - b.at) - (a.end - a.at) || a.at - b.at)
    const hits: typeof cands = []
    for (const c of cands) {
      if (hits.some(h => c.at < h.end && h.at < c.end)) continue
      if (!hits.some(h => h.value === c.value)) hits.push(c)
    }
    if (hits.length) {
      hits.sort((a, b) => a.at - b.at)
      add({ name: def.name, value: hits.map(h => h.value).join('/'), source: 'name', raw: hits.map(h => h.raw).join(' '), known: true })
    }
  }
}

// Til produktets felter (kg/cm) — fra de fundne egenskaber
export function measureFields(attrs: FoundAttribute[]): { weight: number | null; length: number | null; width: number | null; height: number | null } {
  const get = (name: string, to: string) => {
    const a = attrs.find(x => x.name === name && x.number != null && x.unit)
    if (!a) return null
    const c = convertUnit(a.number!, a.unit!, to)
    return c == null ? null : Math.round(c * 1000) / 1000
  }
  return { weight: get('Vægt', 'kg'), length: get('Længde', 'cm'), width: get('Bredde', 'cm'), height: get('Højde', 'cm') }
}
