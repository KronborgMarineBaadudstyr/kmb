import { after, NextResponse } from 'next/server'
import { trackImport, mergeSyncState, type RunContext } from '@/lib/import-run'
import { createServiceClient } from '@/lib/supabase/server'
import { verifyCronRequest } from '@/lib/cron-auth'

// Automatisk import i flere dele (Engholm, Palby, Columbus, Kap-Horn): cron-ruten svarer med det samme og kører én del
// i baggrunden (after). Når delen melder 'partial', kalder ruten sig selv med ?continue=1, og næste del
// fortsætter fra det gemte varenummer. Hver del er sit eget kald og får sine egne 5 minutter hos Vercel.

type Progress = { stage: string; processed?: number; total?: number; message?: string }

// Samme adresse som cron-kaldet kom ind på (samme deployment), ellers projektets produktionsdomæne
function continueUrls(request: Request): string[] {
  const own = new URL(request.url)
  own.searchParams.set('continue', '1')
  const urls = [own.toString()]
  const prod = process.env.VERCEL_ENV === 'production' ? process.env.VERCEL_PROJECT_PRODUCTION_URL : undefined
  if (prod && prod !== own.host) {
    const alt = new URL(own); alt.protocol = 'https:'; alt.host = prod
    urls.push(alt.toString())
  }
  return urls
}

export function chainedCronImport(
  request: Request,
  supplier: string,
  run: (onProgress: (p: Progress) => void, ctx: RunContext) => Promise<void>,
): Response {
  return backgroundCronImport(request, supplier, 'products', run, { resumable: true })
}

// Alle cron-ruter: svar straks (202) og kør importen i baggrunden (after) — så venter hverken Vercels cron eller
// knapperne på Leverandører (før gav en lang kørsel "504" i knappen). Status følges via livstegnet (lib/import-run.ts).
export function backgroundCronImport(
  request: Request,
  supplier: string,
  kind: 'products' | 'stock',
  run: (onProgress: (p: Progress) => void, ctx: RunContext) => Promise<void>,
  opts: { resumable?: boolean } = {},
): Response {
  if (!verifyCronRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const resumable = !!opts.resumable
  const resume = resumable && new URL(request.url).searchParams.get('continue') === '1'
  const tag = `[cron] ${supplier}${resume ? ' (fortsat)' : ''}`
  const nextUrls = continueUrls(request)

  after(async () => {
    let end: Progress | null = null
    try {
      await trackImport<Progress>({ supplier, source: 'cron', kind, resumable, resume }, run, p => { end = p })
    } catch (e) {
      console.error(`${tag} fejl:`, e instanceof Error ? e.message : String(e))
      return
    }
    const last = end as Progress | null
    console.log(`${tag}: ${last?.stage ?? 'ukendt'} — ${last?.message ?? ''}`)
    if (!resumable || last?.stage !== 'partial') return

    // Start næste del. Den svarer straks (202) og arbejder selv videre i sin egen baggrund.
    // Udfaldet gemmes i sync_state.products_chain, så Leverandører kan vise, hvorfor en kørsel gik i stå.
    const headers: Record<string, string> = { Authorization: `Bearer ${process.env.CRON_SECRET}` }
    // Er Vercels deployment-beskyttelse slået til, kræves bypass-nøglen (sættes automatisk af Vercel, hvis den er aktiveret)
    if (process.env.VERCEL_AUTOMATION_BYPASS_SECRET) headers['x-vercel-protection-bypass'] = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
    const tries: string[] = []
    for (const url of nextUrls) {
      const host = new URL(url).host
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const res = await fetch(url, { headers, cache: 'no-store', signal: AbortSignal.timeout(20_000) })
          if (res.ok) {
            await noteChain(supplier, { ok: true, host, status: res.status, tries })
            return
          }
          tries.push(`${host}: HTTP ${res.status}`)
          console.error(`${tag}: kunne ikke starte næste del på ${host} — HTTP ${res.status}`)
          if (res.status === 401 || res.status === 403 || res.status === 404) break   // hjælper ikke at prøve igen
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          tries.push(`${host}: ${msg}`)
          console.error(`${tag}: kunne ikke starte næste del på ${host}:`, msg)
        }
        await new Promise(r => setTimeout(r, 4000))
      }
    }
    await noteChain(supplier, { ok: false, tries })
  })

  return NextResponse.json({ ok: true, started: true, resume }, { status: 202 })
}

// Gemmer om næste del blev startet (sync_state.products_chain) — vises på Leverandører, hvis kørslen går i stå
async function noteChain(supplier: string, info: { ok: boolean; host?: string; status?: number; tries: string[] }) {
  try {
    const { data } = await createServiceClient().from('suppliers').select('id').eq('name', supplier).maybeSingle()
    if (data?.id) await mergeSyncState(data.id as string, { products_chain: { ...info, at: new Date().toISOString() } })
  } catch { /* kun diagnose */ }
}
