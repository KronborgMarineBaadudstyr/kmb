// Variant eller data? (ren funktion) — for en gruppe varer, der skal blive ét produkt (Saml ens varer).
//
//   Egenskaber, der er ens for alle varerne            → produktets egenskaber (data, kan filtreres)
//   Egenskaber, der er forskellige og kan være variant  → variant-egenskaber (det kunden vælger imellem)
//   Egenskaber, der er forskellige, men ikke kan være variant (Vægt, Materiale, Brudstyrke …)
//                                                       → data på den enkelte variant — ikke et valg i shoppen
//
// Tal sammenlignes som tal i egenskabens enhed (1 m = 100 cm), lister og tekst uden forskel på store/små bogstaver.
// Varer, som de valgte variant-egenskaber ikke kan skelne (samme kombination), meldes i `clashes`, så admin kan se dem.
import type { AttributeDef } from './defs'
import type { FoundAttribute } from './extract'

export type NameValue = { name: string; value: string }
export type VariantSplit = {
  variantNames: string[]                   // i egenskabslistens rækkefølge
  shared: NameValue[]                      // produktets egenskaber
  perMember: NameValue[][]                 // pr. vare: variant-egenskaber (værdier i variantNames' rækkefølge)
  memberData: NameValue[][]                // pr. vare: forskellige egenskaber, der ikke kan være variant
  missing: { name: string; members: number[] }[]   // variant-egenskab, som nogle varer ikke har en værdi for
  clashes: number[][]                      // grupper af varer (index) med samme variant-kombination
}

const sameKey = (a: FoundAttribute) =>
  a.number != null && a.unit ? `#${a.number}${a.unit.toLowerCase()}` : a.value.trim().toLowerCase()

export function splitVariantAttributes(members: FoundAttribute[][], defs: AttributeDef[]): VariantSplit {
  const n = members.length
  const defOf = (name: string) => defs.find(d => d.name.toLowerCase() === name.toLowerCase())
  const order = (name: string) => defOf(name)?.sort_order ?? Number.MAX_SAFE_INTEGER

  // Alle egenskabsnavne i gruppen (første stavemåde vinder)
  const names: string[] = []
  for (const attrs of members) for (const a of attrs) {
    if (!names.some(x => x.toLowerCase() === a.name.toLowerCase())) names.push(a.name)
  }
  names.sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'da'))
  const get = (i: number, name: string) => members[i].find(a => a.name.toLowerCase() === name.toLowerCase())

  const out: VariantSplit = {
    variantNames: [], shared: [], perMember: members.map(() => []), memberData: members.map(() => []), missing: [], clashes: [],
  }

  for (const name of names) {
    const found = members.map((_, i) => get(i, name))
    const keys = new Set(found.filter(Boolean).map(a => sameKey(a!)))
    const all = found.every(Boolean)
    if (all && keys.size === 1) { out.shared.push({ name, value: found[0]!.value }); continue }
    if (n < 2) continue
    // Kun én vare har egenskaben — den er data for den vare, ikke noget at vælge imellem
    const def = defOf(name)
    const canVary = (def?.can_be_variant ?? true) && keys.size > 1
    if (canVary) {
      out.variantNames.push(name)
      const without = found.map((a, i) => (a ? -1 : i)).filter(i => i >= 0)
      if (without.length) out.missing.push({ name, members: without })
    } else {
      found.forEach((a, i) => { if (a) out.memberData[i].push({ name, value: a.value }) })
    }
  }

  // Varianternes værdier + varer, der ikke kan skelnes
  const combos = new Map<string, number[]>()
  members.forEach((_, i) => {
    const vals = out.variantNames.map(name => get(i, name))
    out.perMember[i] = vals.flatMap((a, k) => (a ? [{ name: out.variantNames[k], value: a.value }] : []))
    const key = vals.map(a => (a ? sameKey(a) : '')).join('|')
    combos.set(key, [...(combos.get(key) ?? []), i])
  })
  if (n > 1) out.clashes = [...combos.values()].filter(g => g.length > 1)
  return out
}
