// Forhåndsvisning af det produkt, et kort i Saml ens varer bliver til — samme regler som oprettelsen
// (lib/bulk-product-creator.ts): produktfelter fra den mest komplette leverandørvare, pris = dens vejl. pris
// (varianter får ingen egen pris og sælges til produktets pris), billeder fra alle varerne i rækkefølge,
// én variant pr. forskellig egenskabs-kombination. Ren funktion, bruges i browseren.

export type PreviewMember = {
  id: string; supplier_id: string; supplierName: string
  normalized_name: string; normalized_ean: string | null; raw_data: Record<string, unknown>
}
export type PreviewVariant = { label: string; attrs: { name: string; value: string }[]; ean: string | null; suppliers: string[]; supplierPrices: number[] }
export type PreviewIssue = { level: 'fejl' | 'mangler' | 'obs'; text: string }
export type ProductPreview = {
  name: string; brand: string | null; price: number | null
  category: string | null; subcategory: string | null
  images: string[]; description: string | null; shortDescription: string | null
  ean: string | null; variants: PreviewVariant[]; suppliers: string[]
  issues: PreviewIssue[]; ready: number   // 0–100: hvor komplet produktet er
}

const FIELDS = ['description', 'short_description', 'purchase_price', 'recommended_sales_price',
  'supplier_images', 'supplier_files', 'brand', 'weight', 'length', 'width', 'height']
function completeness(raw: Record<string, unknown>): number {
  let n = 0
  for (const f of FIELDS) {
    const v = raw[f]
    if (v == null) continue
    if ((typeof v === 'string' && v.trim()) || typeof v === 'number' || (Array.isArray(v) && v.length) || (typeof v === 'object' && !Array.isArray(v))) n++
  }
  return n
}
const num = (v: unknown) => typeof v === 'number' && isFinite(v) && v > 0 ? v : null
const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : null
export const stripHtml = (h: string) => h.replace(/<br\s*\/?>/gi, '\n').replace(/<\/p>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\n{3,}/g, '\n\n').trim()

export function planPreview(input: {
  members: PreviewMember[]; name: string; mode: 'same' | 'variants'
  attrsOf: (memberId: string) => { name: string; value: string }[]
  category: string | null; subcategory: string | null
}): ProductPreview {
  const { members, mode } = input
  const sorted = [...members].sort((a, b) => completeness(b.raw_data) - completeness(a.raw_data))
  const primary = sorted[0]
  const raw = primary?.raw_data ?? {}
  const images: string[] = []
  for (const m of members) for (const img of (Array.isArray(m.raw_data.supplier_images) ? m.raw_data.supplier_images : []) as { url?: string }[])
    if (img?.url && !images.includes(img.url)) images.push(img.url)

  const variants: PreviewVariant[] = []
  if (mode === 'variants') {
    for (const m of members) {
      const attrs = input.attrsOf(m.id)
      const key = attrs.length ? JSON.stringify(attrs.map(a => [a.name.toLowerCase(), a.value.toLowerCase()]).sort()) : `m:${m.id}`
      let v = variants.find(x => (x as PreviewVariant & { key?: string }).key === key) as (PreviewVariant & { key?: string }) | undefined
      if (!v) { v = { key, label: attrs.map(a => a.value).join(' / ') || m.normalized_name, attrs, ean: null, suppliers: [], supplierPrices: [] }; variants.push(v) }
      if (!v.ean && m.normalized_ean) v.ean = m.normalized_ean
      if (!v.suppliers.includes(m.supplierName)) v.suppliers.push(m.supplierName)
      const p = num(m.raw_data.recommended_sales_price); if (p) v.supplierPrices.push(p)
    }
  }

  const price = num(raw.recommended_sales_price)
  const description = str(raw.description)
  const brand = str(raw.brand)
  const name = input.name.trim()
  const issues: PreviewIssue[] = []
  if (!name) issues.push({ level: 'fejl', text: 'Produktnavn mangler' })
  if (!input.category) issues.push({ level: 'fejl', text: 'Kategori mangler — varen kan ikke findes i shoppens menu' })
  if (!price) issues.push({ level: 'fejl', text: 'Ingen vejl. pris hos leverandøren — produktet får ingen salgspris' })
  if (!images.length) issues.push({ level: 'mangler', text: 'Intet billede' })
  if (!description || stripHtml(description).length < 20) issues.push({ level: 'mangler', text: 'Ingen (eller meget kort) beskrivelse' })
  if (!brand) issues.push({ level: 'mangler', text: 'Brand mangler' })
  if (mode === 'same' && !members.some(m => m.normalized_ean)) issues.push({ level: 'obs', text: 'Ingen EAN — varen kan ikke findes ved scanning' })
  if (/\b[A-ZÆØÅ]{4,}\b.*\b[A-ZÆØÅ]{4,}\b/.test(name) && name === name.toUpperCase()) issues.push({ level: 'obs', text: 'Navnet står med VERSALER' })
  if (/\b\d{5,}\b/.test(name)) issues.push({ level: 'obs', text: 'Navnet indeholder et varenummer' })
  if (mode === 'variants') {
    if (variants.some(v => !v.attrs.length)) issues.push({ level: 'fejl', text: 'En variant har ingen egenskaber — kan ikke skelnes i shoppen' })
    const prices = variants.flatMap(v => v.supplierPrices)
    if (prices.length && Math.max(...prices) - Math.min(...prices) > 0.5)
      issues.push({ level: 'obs', text: `Leverandørpriserne er forskellige (${Math.min(...prices)}–${Math.max(...prices)} kr) — alle varianter sælges til ${price ?? '?'} kr, indtil du giver dem egen pris` })
    if (variants.length < 2) issues.push({ level: 'obs', text: 'Kun én variant — brug "Samme vare", hvis egenskaberne er ens' })
  }
  const checks = [!!name, !!input.category, !!price, images.length > 0, !!description, !!brand]
  return {
    name, brand, price, category: input.category, subcategory: input.subcategory,
    images, description, shortDescription: str(raw.short_description),
    ean: mode === 'same' ? (members.find(m => m.normalized_ean)?.normalized_ean ?? null) : null,
    variants: variants.map(v => { const { key: _k, ...rest } = v as PreviewVariant & { key?: string }; void _k; return rest }),
    suppliers: [...new Set(members.map(m => m.supplierName))],
    issues, ready: Math.round(checks.filter(Boolean).length / checks.length * 100),
  }
}
