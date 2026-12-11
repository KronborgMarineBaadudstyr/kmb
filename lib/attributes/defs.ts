// Fælles egenskaber (tabellen variant_attributes, udvidet i migration 093). Ren kode — bruges på server og i browser.
//   kind:           'number' (tal med enhed — omregnes til egenskabens enhed), 'list' (faste værdier med synonymer), 'text'
//   aliases:        andre navne for egenskaben — leverandørernes feltnavne og ord foran tal i varenavne ("Ø", "diam.")
//   can_be_variant: må adskille varianter (Diameter, Farve). Vægt og Materiale: normalt nej — så er det data/filter
//   filterable:     foreslås som søgefilter
import type { AttrValue } from '@/lib/variant-attributes'

export type AttrKind = 'number' | 'list' | 'text'
export type AttributeDef = {
  name: string
  kind: AttrKind
  unit: string | null
  aliases: string[]
  values: AttrValue[]
  can_be_variant: boolean
  filterable: boolean
  sort_order: number
}

// Rækker fra databasen (før migration 093 mangler kind/aliases/can_be_variant/filterable)
export function normalizeDefs(rows: Array<Record<string, unknown>>): AttributeDef[] {
  return rows
    .filter(r => typeof r.name === 'string' && r.name.trim())
    .map(r => {
      const values = Array.isArray(r.values) ? (r.values as AttrValue[]) : []
      const unit = typeof r.unit === 'string' && r.unit.trim() ? r.unit.trim() : null
      const kind: AttrKind = r.kind === 'number' || r.kind === 'list' || r.kind === 'text' ? r.kind
        : unit ? 'number' : values.length ? 'list' : 'text'
      return {
        name: (r.name as string).trim(), kind, unit, values,
        aliases: Array.isArray(r.aliases) ? (r.aliases as unknown[]).filter((a): a is string => typeof a === 'string' && !!a.trim()) : [],
        can_be_variant: r.can_be_variant !== false,
        filterable: r.filterable !== false,
        sort_order: typeof r.sort_order === 'number' ? r.sort_order : 0,
      }
    })
    .sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'da'))
}

const key = (s: string) => s.trim().toLowerCase().replace(/[:.]+$/, '').replace(/\s+/g, ' ')

// Find egenskaben ud fra et feltnavn eller et ord ("Ø" → Diameter, "colour" → Farve)
export function findDef(label: string, defs: AttributeDef[]): AttributeDef | null {
  const k = key(label)
  if (!k) return null
  return defs.find(d => key(d.name) === k) ?? defs.find(d => d.aliases.some(a => key(a) === k)) ?? null
}

const v = (value: string, ...synonyms: string[]): AttrValue => ({ value, synonyms })

// Startlisten — samme som migration 093 indsætter. Bruges i tests og hvis tabellen ikke kan læses.
export const DEFAULT_ATTRIBUTE_DEFS: AttributeDef[] = normalizeDefs([
  { name: 'Størrelse', kind: 'list', sort_order: 1, aliases: ['str', 'size', 'size1', 'size1-2'], values: [
    v('XXS', '2xs'), v('XS', 'x-small', 'extra small'), v('S', 'small'), v('M', 'medium'), v('L', 'large'),
    v('XL', 'x-large', 'extra large'), v('XXL', '2xl', 'xx-large'), v('XXXL', '3xl', 'xxx-large')] },
  { name: 'Farve', kind: 'list', sort_order: 2, aliases: ['color', 'colour', 'farver'], values: [
    v('Hvid', 'white', 'hvide', 'hvidt'), v('Sort', 'black', 'sorte'), v('Grå', 'grey', 'gray'), v('Sølv', 'silver'),
    v('Blå', 'blue', 'blåt'), v('Marineblå', 'navy', 'marine', 'mørkeblå'), v('Lyseblå', 'light blue', 'lightblue'),
    v('Turkis', 'turquoise'), v('Grøn', 'green', 'grønt'), v('Gul', 'yellow', 'gule'), v('Orange'),
    v('Rød', 'red', 'røde', 'rødt'), v('Pink', 'rosa'), v('Lilla', 'purple'), v('Brun', 'brown'), v('Beige', 'sand'),
    v('Guld', 'gold'), v('Bordeaux', 'wine red', 'vinrød', 'burgundy'), v('Transparent', 'klar', 'clear')] },
  { name: 'Længde', kind: 'number', unit: 'cm', sort_order: 3, aliases: ['length', 'lgd', 'l'] },
  { name: 'Bredde', kind: 'number', unit: 'cm', sort_order: 4, aliases: ['width', 'b', 'w'] },
  { name: 'Højde', kind: 'number', unit: 'cm', sort_order: 5, aliases: ['height', 'h'] },
  { name: 'Dybde', kind: 'number', unit: 'cm', sort_order: 6, aliases: ['depth', 'd'] },
  { name: 'Diameter', kind: 'number', unit: 'mm', sort_order: 7, aliases: ['ø', 'diam', 'dia', 'Ø (mm)'] },
  { name: 'Mål', kind: 'number', unit: 'mm', sort_order: 8, aliases: ['dimension', 'dimensioner'] },
  { name: 'Godstykkelse', kind: 'number', unit: 'mm', sort_order: 9, aliases: ['godstyklelse', 'tykkelse', 'thickness'] },
  { name: 'Vægt', kind: 'number', unit: 'kg', sort_order: 10, can_be_variant: false, aliases: ['weight', 'netweight', 'grossweight', 'weight-kg', 'vaegt'] },
  { name: 'Volumen', kind: 'number', unit: 'l', sort_order: 11, aliases: ['volume', 'indhold', 'rumfang', 'kapacitet (l)'] },
  { name: 'Effekt', kind: 'number', unit: 'W', sort_order: 12, aliases: ['power', 'watt'] },
  { name: 'Spænding', kind: 'number', unit: 'V', sort_order: 13, aliases: ['voltage', 'volt'] },
  { name: 'Kapacitet', kind: 'number', unit: 'Ah', sort_order: 14, aliases: ['capacity'] },
  { name: 'Strøm', kind: 'number', unit: 'A', sort_order: 15, aliases: ['current', 'ampere'] },
  { name: 'Brudstyrke', kind: 'number', unit: 'kg', sort_order: 16, can_be_variant: false, aliases: ['breaking strength', 'breaking load', 'mbl', 'brudbelastning'] },
  { name: 'Gevind', kind: 'text', sort_order: 17, aliases: ['thread'] },
  { name: 'Form', kind: 'list', sort_order: 18, aliases: ['shape'], values: [
    v('Rund', 'round', 'runde', 'rundt'), v('Firkantet', 'square', 'kvadratisk'), v('Rektangulær', 'rectangular'),
    v('Oval', 'ovale'), v('Trekantet', 'triangular'), v('Sekskantet', 'hexagonal', 'hex'), v('Flad', 'flat', 'flade'),
    v('Lige', 'straight'), v('Vinkel', 'angled', 'vinklet', '90°')] },
  { name: 'Materiale', kind: 'list', sort_order: 19, can_be_variant: false, aliases: ['material', 'materiel'], values: [
    v('Rustfrit stål', 'rustfri', 'rustfrit', 'stainless', 'stainless steel', 'inox', 'aisi 316', 'aisi316', 'a4', 'aisi 304', 'a2'),
    v('Galvaniseret', 'galv', 'galv.', 'galvanized', 'galvanised', 'varmgalvaniseret'), v('Messing', 'brass'),
    v('Bronze'), v('Kobber', 'copper'), v('Aluminium', 'alu', 'aluminum'), v('Krom', 'forkromet', 'chrome', 'chromed'),
    v('Plast', 'plastic', 'plastik'), v('Nylon', 'polyamid'), v('Gummi', 'rubber'), v('Træ', 'wood'), v('Teak'),
    v('Polyester'), v('Dyneema', 'dyneema®'), v('Glasfiber', 'fiberglass', 'glasfiberarmeret'), v('Glas', 'glass')] },
])
