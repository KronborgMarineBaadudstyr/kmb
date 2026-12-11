// Henter egenskabslisten fra databasen (variant_attributes, migration 065 + 093).
// Før migration 093 mangler kind/aliases/can_be_variant/filterable — så læses de gamle kolonner, og
// normalizeDefs() udleder resten. Kan tabellen slet ikke læses, bruges startlisten.
import type { SupabaseClient } from '@supabase/supabase-js'
import { DEFAULT_ATTRIBUTE_DEFS, normalizeDefs, type AttributeDef } from './defs'

export async function loadAttributeDefs(supabase: SupabaseClient): Promise<AttributeDef[]> {
  const full = await supabase.from('variant_attributes')
    .select('name, unit, values, sort_order, kind, aliases, can_be_variant, filterable')
  if (!full.error && full.data?.length) return normalizeDefs(full.data)
  const old = await supabase.from('variant_attributes').select('name, unit, values, sort_order')
  if (!old.error && old.data?.length) return mergeWithDefaults(normalizeDefs(old.data))
  return DEFAULT_ATTRIBUTE_DEFS
}

// Før migration 093: butikkens egne egenskaber + startlistens aliaser og variant-regler for samme navn,
// og startlistens egenskaber, som butikken ikke har endnu
export function mergeWithDefaults(own: AttributeDef[]): AttributeDef[] {
  const byName = new Map(own.map(d => [d.name.toLowerCase(), d]))
  const merged = own.map(d => {
    const def = DEFAULT_ATTRIBUTE_DEFS.find(x => x.name.toLowerCase() === d.name.toLowerCase())
    return def ? { ...d, aliases: def.aliases, can_be_variant: def.can_be_variant, kind: d.unit ? 'number' as const : def.kind,
      values: d.values.length ? d.values : def.values } : d
  })
  for (const def of DEFAULT_ATTRIBUTE_DEFS) if (!byName.has(def.name.toLowerCase())) merged.push(def)
  return merged.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'da'))
}
