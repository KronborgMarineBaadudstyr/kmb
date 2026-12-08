import { after, NextResponse } from 'next/server'
import { trackImport, mergeSyncState, STARTED_BY, type RunContext, type StartedBy } from '@/lib/import-run'
import { createServiceClient } from '@/lib/supabase/server'
import { verifyCronRequest } from '@/lib/cron-auth'

// Automatisk import i flere dele (Engholm, Palby, Columbus, Kap-Horn): cron-ruten svarer med det samme og kører én del
// i baggrunden (after). Når delen melder 'partial', kalder ruten sig selv med ?continue=1, og næste del
// fortsætter fra det gemte varenummer. Hver del er sit eget kald og får sine egne 5 minutter hos Vercel.
// Kæden kan højst være 3–4 kald lang (Vercels løkkespærre, HTTP 508); /api/cron/continue-imports starter en ny.

type Progress = { stage: string; processed?: number; total?: number; message?: string }

// Næste del kaldes på samme adresse som denne del kom ind på (samme deployment), ellers projektets produktionsdomæne.
// Vercel stopper en funktion, der kalder sig selv mange gange i træk (HTTP 508 "INFINITE_LOOP_DETECTED", typisk ved
// 4.–5. kald) — derfor samler /api/cron/continue-imports om natten op og starter en ny kæde (lib/import-resume.ts).
function continueUrls(base: string, path: string): string[] {
  const own = new URL(path, base)
  own.searchParams.set('continue', '1')
  own.searchParams.set('by', 'chain')
  const urls = [own.toString()]
  const prod = process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL : undefined
  if (prod && prod !== own.host) {
    const alt = new URL(own); alt.protocol = 'https:'; alt.host = prod
    urls.push(alt.toString())
  }
  return urls
}

export type PartRunner = (onProgress: (p: Progress) => void, ctx: RunContext) => Promise<void>

export function chainedCronImport(request: Request, supplier: string, run: PartRunner): Response {
  return backgroundCronImport(request, supplier, 'products', run, { resumable: true })
}

// Alle cron-ruter: svar straks (202) og kør importen i baggrunden (after) — så venter hverken Vercels cron eller
// knapperne på Leverandører (før gav en lang kørsel "504" i knappen). Status følges via livstegnet (lib/import-run.ts).
export function backgroundCronImport(
  request: Request,
  supplier: string,
  kind: 'products' | 'stock',
  run: PartRunner,
  opts: { resumable?: boolean } = {},
): Response {
  if (!verifyCronRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const resumable = !!opts.resumable
  const url = new URL(request.url)
  const resume = resumable && url.searchParams.get('continue') === '1'
  // Hvem startede delen (?by= sættes af kæden og af knapperne på Leverandører; uden = Vercels natlige kald)
  const byParam = url.searchParams.get('by') as StartedBy | null
  const startedBy: StartedBy = byParam && STARTED_BY.includes(byParam) ? byParam : 'cron'
  after(() => runPart({ base: url.origin, path: url.pathname, supplier, kind, run, resumable, resume, startedBy }))
  return NextResponse.json({ ok: true, started: true, resume }, { status: 202 })
}

// Én del: kør, gem resultatet (trackImport) og — melder den 'partial' — start næste del via HTTP.
export async function runPart(o: {
  base: string; path: string; supplier: string; kind: 'products' | 'stock'
  run: PartRunner; resumable: boolean; resume: boolean; startedBy?: StartedBy
}): Promise<void> {
  const tag = `[cron] ${o.supplier}${o.resume ? ' (fortsat)' : ''}`
  let end: Progress | null = null
  let part: Awaited<ReturnType<typeof trackImport>> = null
  const source = o.startedBy === 'manual' || o.startedBy === 'resume' ? 'manual' : 'cron'
  try {
    part = await trackImport<Progress>({ supplier: o.supplier, source, kind: o.kind, resumable: o.resumable, resume: o.resume, startedBy: o.startedBy }, o.run, p => { end = p })
  } catch (e) {
    console.error(`${tag} fejl:`, e instanceof Error ? e.message : String(e))
    return
  }
  const last = end as Progress | null
  console.log(`${tag}: ${last?.stage ?? 'ukendt'} — ${last?.message ?? ''}`)
  if (!o.resumable || last?.stage !== 'partial') return

  // Start næste del. Den svarer straks (202) og arbejder selv videre i sin egen baggrund.
  // Udfaldet gemmes i sync_state.products_chain, så Leverandører kan vise, hvorfor en kørsel gik i stå.
  const headers: Record<string, string> = { Authorization: `Bearer ${process.env.CRON_SECRET}` }
  // Er Vercels deployment-beskyttelse slået til, kræves bypass-nøglen (sættes automatisk af Vercel, hvis den er aktiveret)
  if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  const tries: string[] = []
  // Diagnose: hvilken del kæden kom fra, og hvor langt inde i delens 5 min den forsøgte (tæt på 300 s = Vercel kan nå at stoppe den)
  const ctx = part ? { after_part: part.chunk, run_started_at: part.startedAt, elapsed_s: Math.round((Date.now() - Date.parse(part.partStartedAt)) / 1000) } : {}
  const note = (info: { ok: boolean; host?: string; status?: number; tries: string[] }) => noteChain(o.supplier, { ...info, ...ctx })
  for (const url of continueUrls(o.base, o.path)) {
    const host = new URL(url).host
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(20_000) })
        if (res.ok) {
          await note({ ok: true, host, status: res.status, tries })
          return
        }
        tries.push(`${host}: HTTP ${res.status}`)
        console.error(`${tag}: kunne ikke starte næste del på ${host} — HTTP ${res.status}`)
        if ([401, 403, 404, 508].includes(res.status)) break   // hjælper ikke at prøve igen
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        tries.push(`${host}: ${msg}`)
        console.error(`${tag}: kunne ikke starte næste del på ${host}:`, msg)
      }
      await new Promise(r => setTimeout(r, 4000))
    }
  }
  await note({ ok: false, tries })
}

// Gemmer om næste del blev startet (sync_state.products_chain = seneste forsøg, products_chain_log = de seneste 10) —
// vises under statusboksen på Leverandører
export type ChainNote = {
  ok: boolean; host?: string; status?: number; tries: string[]; at: string
  after_part?: number; run_started_at?: string; elapsed_s?: number
}
async function noteChain(supplier: string, info: Omit<ChainNote, 'at'>) {
  try {
    const { data } = await createServiceClient().from('suppliers').select('id, sync_state').eq('name', supplier).maybeSingle()
    if (!data?.id) return
    const entry: ChainNote = { ...info, at: new Date().toISOString() }
    const log = ((data.sync_state as Record<string, unknown> | null)?.products_chain_log ?? []) as ChainNote[]
    await mergeSyncState(data.id as string, { products_chain: entry, products_chain_log: [...log, entry].slice(-10) })
  } catch { /* kun diagnose */ }
}
