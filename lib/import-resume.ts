import type { SupabaseClient } from '@supabase/supabase-js'
import { importEngholm } from '@/lib/importers/engholm'
import { importPalby } from '@/lib/importers/palby'
import { importColumbus } from '@/lib/importers/columbus'
import { importKapHorn } from '@/lib/importers/kaphorn'
import { importComstedt } from '@/lib/importers/comstedt'
import type { PartRunner } from '@/lib/import-chain'

// Opdelte produktimporter og deres cron-ruter. Bruges af /api/cron/continue-imports til at fortsætte kørsler, der står
// stille — fx fordi Vercels løkkespærre (HTTP 508) stoppede kæden af dele efter 3–4 kald i træk.
export const RESUMABLE: Record<string, { path: string; run: PartRunner }> = {
  'Engholm':         { path: '/api/cron/sync-engholm',        run: (onP, ctx) => importEngholm(onP, ctx) },
  'Palby':           { path: '/api/cron/sync-palby-products', run: (onP, ctx) => importPalby(onP, { delta: false, ...ctx }) },
  'Columbus Marine': { path: '/api/cron/sync-columbus',       run: (onP, ctx) => importColumbus(onP, ctx) },
  'Kap-Horn':        { path: '/api/cron/sync-kaphorn',        run: (onP, ctx) => importKapHorn(onP, ctx) },
  'Comstedt':        { path: '/api/cron/sync-comstedt',       run: (onP, ctx) => importComstedt(onP, ctx) },
}

type State = {
  products_cursor?: unknown
  products_heartbeat?: { at?: string } | null
  last_products_summary?: { stage?: string; timestamp?: string } | null
}

// Står kørslen stille? Der er en cursor (ikke færdig), seneste del meldte 'partial' for over 2 min siden, og ingen
// del sender livstegn lige nu (> 90 sek gammelt). Ren funktion.
export function isStalled(st: State | null | undefined, now = Date.now()): boolean {
  if (!st?.products_cursor) return false
  const sum = st.last_products_summary
  if (sum?.stage !== 'partial' || !sum.timestamp || now - Date.parse(sum.timestamp) < 2 * 60_000) return false
  const hb = st.products_heartbeat?.at
  return !hb || now - Date.parse(hb) > 90_000
}

export async function findStalled(supabase: SupabaseClient): Promise<string[]> {
  const { data } = await supabase.from('suppliers').select('name, sync_state').in('name', Object.keys(RESUMABLE)).eq('active', true)
  return (data ?? []).filter(s => isStalled(s.sync_state as State)).map(s => s.name as string)
}
