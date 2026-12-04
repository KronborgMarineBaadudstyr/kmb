// Faste filtre og opslag af en kategoris filtre (Sortiment → Søgefiltre). Rene funktioner — bruges både af
// shoppen (lib/shop/facets.ts) og admin-fanen (klientkode).

export const BUILTIN = { brand: '@brand', price: '@price', stock: '@stock' } as const
export const BUILTIN_LABEL: Record<string, string> = { '@brand': 'Brand', '@price': 'Pris', '@stock': 'På lager' }
export const isBuiltin = (name: string) => name.startsWith('@')

export type FilterConfigRow = { category: string; attribute_name: string; filter_label: string | null; use_for_search: boolean; position: number }
export type FilterDef = { key: string; label: string }   // key = egenskabens navn eller @brand/@price/@stock

// Filtrene for en side: underkategoriens egne rækker, ellers kategoriens. Faste filtre er med, medmindre de er slået fra.
export function resolveFilterDefs(rows: FilterConfigRow[], keys: string[]): FilterDef[] {
  const own = keys.map(k => rows.filter(r => r.category === k)).find(r => r.length > 0) ?? []
  const byKey = new Map(own.map(r => [r.attribute_name, r]))
  const out: (FilterDef & { pos: number })[] = []
  for (const r of own) {
    if (!r.use_for_search) continue
    out.push({ key: r.attribute_name, label: r.filter_label || BUILTIN_LABEL[r.attribute_name] || r.attribute_name, pos: r.position })
  }
  // Faste filtre uden række: med, efter de valgte (Brand, Pris, På lager)
  Object.values(BUILTIN).forEach((k, i) => {
    if (!byKey.has(k)) out.push({ key: k, label: BUILTIN_LABEL[k], pos: 1000 + i })
  })
  return out.sort((a, b) => a.pos - b.pos).map(({ pos: _pos, ...d }) => d)
}
