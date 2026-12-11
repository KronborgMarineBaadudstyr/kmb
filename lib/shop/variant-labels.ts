// Varianter, som egenskaberne ikke kan skelne (ingen egenskaber, eller flere med præcis de samme værdier),
// vælges i stedet på et navn: egenskaberne, ellers det leverandørens navn har ud over produktets navn, ellers varenummeret.
// Før viste produktsiden ingen valg for dem, mens kortet sagde "Vælg variant".

type Attr = { name: string; value: string }
type V = { id: string; internal_variant_sku: string; attributes: Attr[] | null }

const attrsOf = (v: V) => (Array.isArray(v.attributes) ? v.attributes : []).filter(a => a?.name && a?.value)

// Kan egenskaberne skelne alle varianterne fra hinanden?
export function attributesDistinguish(variants: V[], attrNames: string[]): boolean {
  if (!attrNames.length || variants.some(v => attrsOf(v).length === 0)) return false
  const key = (v: V) => attrNames.map(n => attrsOf(v).find(a => a.name === n)?.value ?? '').join('\u0001')
  return new Set(variants.map(key)).size === variants.length
}

// Det leverandørens navn har ud over produktets navn ("Rapallo m/øje 10mm" vs "Rapallo m/øje" → "10mm")
export function nameRemainder(supplierName: string | null | undefined, productName: string): string | null {
  const s = (supplierName ?? '').trim()
  if (!s) return null
  const sw = s.split(/\s+/), pw = productName.trim().toLowerCase().split(/\s+/)
  let i = 0
  while (i < sw.length && i < pw.length && sw[i].toLowerCase() === pw[i]) i++
  const rest = sw.slice(i).join(' ').replace(/^[\s,.\-–:/]+/, '').trim()
  return i === 0 ? s : rest || null
}

// Navn pr. variant til valget — unikt (varenummer tilføjes ved ens navne)
export function variantLabels(variants: (V & { supplier_name?: string | null })[], productName: string): Record<string, string> {
  const base = variants.map(v => {
    const a = attrsOf(v).map(x => x.value).join(' / ')
    return a || nameRemainder(v.supplier_name, productName) || v.internal_variant_sku
  })
  const count = new Map<string, number>()
  for (const b of base) count.set(b, (count.get(b) ?? 0) + 1)
  return Object.fromEntries(variants.map((v, i) =>
    [v.id, (count.get(base[i]) ?? 0) > 1 && base[i] !== v.internal_variant_sku ? `${base[i]} (${v.internal_variant_sku})` : base[i]]))
}
