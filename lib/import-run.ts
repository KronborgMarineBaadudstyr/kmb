import { createServiceClient } from '@/lib/supabase/server'

// Fælles registrering af import-kørsler — både manuelle (/api/import/*) og automatiske (/api/cron/*).
// Gemmer i suppliers.sync_state:
//   last_run_started_at   — når en kørsel (eller en del af en kørsel) starter. Er den nyere end sammendraget, blev den ikke færdig
//   last_import_summary   — resultatet af seneste kørsel (vises som "Seneste kørsel" på Leverandører)
//   <kind>_cursor         — hvor en opdelt kørsel er nået til (kun mens den er i gang)
//   <kind>_heartbeat      — livstegn hvert 15. sek, mens en kørsel (del) kører: hvor langt den er nået. Fjernes, når
//                           delen er færdig. Er det ældre end ~1 min, er kørslen død (fx stoppet af Vercels tidsgrænse)
// Den afsluttende "done"/"error"/"partial"-besked sendes først videre, når sammendraget er gemt,
// så browseren aldrig genindlæser før data er på plads.
//
// Opdelte kørsler (resumable): store importer (Palby, Columbus) kan ikke nå alle varer inden for Vercels
// grænse på 5 min. Importøren får en deadline; når den er nået, melder den 'partial' med en cursor
// (sidste behandlede varenummer + tællere), og næste del fortsætter derfra (resume).

export type RunSource = 'manual' | 'cron'
export type RunKind   = 'products' | 'stock'
// Hvem startede en del: Vercels natlige kald, forrige del (kæden), natlig opsamling (continue-imports), admin-knap, "Fortsæt herfra"
export type StartedBy = 'cron' | 'chain' | 'pickup' | 'manual' | 'resume'
export const STARTED_BY: readonly StartedBy[] = ['cron', 'chain', 'pickup', 'manual', 'resume']

// Én del af en kørsel — gemmes i cursoren og sammendraget, så Leverandører kan vise hvornår hver del kørte, og hvem
// der startede den (fx om næste del kom med det samme fra kæden eller først fra den natlige opsamling)
export type PartLog = { n: number; start: string; end: string; by?: StartedBy; items: number; stage: string }

type ProgressLike = {
  stage: string
  message?: string
  total?: number
  processed?: number
  matched?: number
  updated?: number
  staged?: number
  errors?: number
  skipped?: number
  cursor?: ImportCursor
}

export type ImportRunSummary = {
  stage:     'done' | 'error' | 'partial'
  message:   string
  total:     number
  processed?: number
  matched:   number
  updated:   number
  staged:    number
  errors:    number
  timestamp: string
  started_at?: string
  source?:   RunSource
  kind?:     RunKind
  test?:     boolean
  chunks?:   number          // antal dele kørslen er delt op i
  timing?:   PartTiming      // seneste del: hvor tiden gik (vises på Leverandører)
  parts?:    PartLog[]       // alle dele i kørslen (de seneste 20)
}

// Tid pr. fase i én kørsel/del: hente og læse leverandørens fil, forberede (slå eksisterende op) og selve varerne
export type PartTiming = { fetch_s: number; prep_s: number; items_s: number; items: number }

// Hvor en opdelt kørsel er nået til. Varerne behandles sorteret efter varenummer, så næste del
// fortsætter med varenumre efter after_sku — også selvom filen er hentet på ny.
export type ImportCursor = {
  after_sku:  string
  processed:  number
  matched:    number
  updated:    number
  staged:     number
  skipped:    number
  unchanged?: number         // uændrede varer (kun "sidst set" opdateret) — lib/importers/batch-writer.ts
  errors:     number
  error_log:  string[]
  started_at: string         // sættes af trackImport
  chunk:      number         // antal færdige dele — sættes af trackImport
  parts?:     PartLog[]      // de færdige dele — sættes af trackImport
}

export type RunContext = {
  resume:   ImportCursor | null   // null = start forfra
  deadline: number                // ms-tidspunkt; 0 = ingen opdeling
}

export const NO_CHUNKING: RunContext = { resume: null, deadline: 0 }

// Leverandørlager som helt tal (product_suppliers.supplier_stock_quantity er integer). Leverandører opgiver lager
// med decimaler for metervarer (Engholm: "35.5") og nogle gange negativt ("-169.5") — rundes ned og mindst 0.
export function stockQty(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'))
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

// Stopur til opdelte kørsler: kaldes før hver batch. Siger "tiden er gået", hvis den næste batch risikerer at
// løbe over deadline — ud fra den langsomste batch indtil nu (+50 %, mindst 10 s). Før stoppede vi først, når
// deadline var passeret, og én langsom batch kunne så ramme Vercels hårde grænse på 5 min (kørslen blev dræbt).
export function batchClock(deadline: number) {
  let slowest = 0, last = 0
  return {
    timeUp(): boolean {
      const now = Date.now()
      if (last) slowest = Math.max(slowest, now - last)
      last = now
      return !!deadline && now + Math.max(slowest * 1.5, 10_000) > deadline
    },
  }
}

// Tid pr. del: Vercel stopper efter 300 sek. Resten går til afslutning (gem, review-tjek).
const CHUNK_BUDGET_MS = 200_000
const HEARTBEAT_MS    = 15_000
const MAX_CHUNKS      = 100   // en ny kæde startes af continue-imports; 30 var for lidt til Palby

// Atomisk via merge_sync_state() (migration 079) — livstegn, sammendrag og importørens egne nøgler skrives tæt på
// hinanden og må ikke overskrive hinanden. Uden migrationen: læs, flet og skriv tilbage som før.
let mergeRpc = true
export async function mergeSyncState(supplierId: string, patch: Record<string, unknown>): Promise<string | null> {
  const supabase = createServiceClient()
  if (mergeRpc) {
    const { error } = await supabase.rpc('merge_sync_state', { p_id: supplierId, p_patch: patch })
    if (!error) return null
    if (!/merge_sync_state|function|schema cache/i.test(error.message)) {
      console.error('[import-run] kunne ikke gemme sync_state:', error.message)
      return error.message
    }
    mergeRpc = false   // migration 079 er ikke kørt
  }
  const { data } = await supabase.from('suppliers').select('sync_state').eq('id', supplierId).single()
  const { error } = await supabase.from('suppliers')
    .update({ sync_state: { ...((data?.sync_state ?? {}) as Record<string, unknown>), ...patch } })
    .eq('id', supplierId)
  if (error) console.error('[import-run] kunne ikke gemme sync_state:', error.message)
  return error?.message ?? null
}

// ── Dubletter: samme varenummer flere gange i leverandørens fil ─────────────
// Kun én af linjerne bruges — ellers ville prisen skifte frem og tilbage ved hver import og logge to
// modsatrettede prisændringer. Som standard bruges første forekomst; admin kan på Leverandører vælge
// en anden (sync_state.duplicate_choice = { varenr: nummer i rækkefølgen, 0 = første }).

export type DuplicateChoice = Record<string, number>
export type DuplicateEntry  = Record<string, string | number | null>
export type DuplicateSku = {
  sku:     string
  used:    number                 // hvilken forekomst importen bruger
  entries: DuplicateEntry[]       // felterne pr. forekomst, i filens rækkefølge
  auto?:   string                 // valgt automatisk efter leverandørens regel (begrundelse) — admin kan stadig vælge om
}
export type DuplicateReport = { checked_at: string; count: number; attention: number; items: DuplicateSku[] }

// Leverandørens regel for, hvilken linje der bruges, når admin ikke har valgt. null = admin skal vælge (første bruges indtil da).
export type DuplicatePolicy = (entries: DuplicateEntry[]) => { index: number; why: string } | null

const sameEntries = (entries: DuplicateEntry[]) => new Set(entries.map(e => JSON.stringify(e))).size === 1
const differingKeys = (entries: DuplicateEntry[]) =>
  [...new Set(entries.flatMap(e => Object.keys(e)))].filter(k => new Set(entries.map(e => String(e[k] ?? ''))).size > 1)

// Standard: kun fuldstændig ens linjer løses af sig selv
export const identicalOnly: DuplicatePolicy = entries => sameEntries(entries) ? { index: 0, why: 'Linjerne er ens' } : null

// Samme vare to gange, hvor kun prisfelterne afviger → den dyreste. Engholm eksporterer udgaven på bagkort/hænger
// ("H" i deres varenummer) som en ekstra linje med lidt højere pris, og det er den, butikken bruger.
// Linjerne er samme vare uanset forskelle (fx Engholms udgave med/uden bagkort): brug den billigste.
// Kun hvis felterne i `mustMatch` (fx EAN) er forskellige, er det måske to forskellige varer → admin vælger.
// Uafgjort pris → den med flest på lager (`stockKey`), ellers den første.
export function sameProductCheapest(priceKey: string, why: string, opts: { mustMatch?: string[]; stockKey?: string } = {}): DuplicatePolicy {
  return entries => {
    if (sameEntries(entries)) return { index: 0, why: 'Linjerne er ens' }
    for (const k of opts.mustMatch ?? []) {
      const vals = new Set(entries.map(e => e[k]).filter(v => v !== null && v !== undefined && v !== '').map(String))
      if (vals.size > 1) return null
    }
    const price = (e: DuplicateEntry) => { const n = Number(e[priceKey]); return n > 0 ? n : Infinity }
    const stock = (e: DuplicateEntry) => Number(opts.stockKey ? e[opts.stockKey] ?? 0 : 0) || 0
    let index = 0
    entries.forEach((e, i) => {
      const best = entries[index]
      if (price(e) < price(best) || (price(e) === price(best) && stock(e) > stock(best))) index = i
    })
    return { index, why }
  }
}

function groupBySku<T>(items: T[], skuOf: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const t of items) { const k = skuOf(t); const g = m.get(k); if (g) g.push(t); else m.set(k, [t]) }
  return m
}

const usedIndex = (n: number, choice: number | undefined) =>
  choice !== undefined && Number.isInteger(choice) && choice >= 0 && choice < n ? choice : 0

// Varenumre der står flere gange — med de felter, der kan vise forskellen (navn, pris, EAN, enhed …).
// `effective` er den linje pr. varenummer, importen bruger: admins valg, ellers leverandørens regel, ellers første.
export function findDuplicates<T>(
  items: T[], skuOf: (t: T) => string,
  describe: (t: T) => DuplicateEntry,
  choice: DuplicateChoice = {},
  policy: DuplicatePolicy = identicalOnly,
): { report: DuplicateReport; effective: DuplicateChoice } {
  const dups = [...groupBySku(items, skuOf)].filter(([, g]) => g.length > 1)
  const effective: DuplicateChoice = {}
  const items2: DuplicateSku[] = []
  let attention = 0
  for (const [sku, g] of dups) {
    const entries = g.map(describe)
    let used: number, auto: string | undefined
    if (choice[sku] !== undefined) used = usedIndex(g.length, choice[sku])
    else {
      const picked = policy(entries)
      used = picked ? usedIndex(g.length, picked.index) : 0
      auto = picked?.why
      if (!picked) attention++
    }
    effective[sku] = used
    if (items2.length < 300) items2.push({ sku, used, entries, ...(auto ? { auto } : {}) })
  }
  // Dem der kræver et valg først
  items2.sort((a, b) => Number(!!a.auto) - Number(!!b.auto))
  return { report: { checked_at: new Date().toISOString(), count: dups.length, attention, items: items2 }, effective }
}

// Sorterer varerne efter varenummer, beholder én linje pr. varenummer (første, eller den admin har valgt)
// og springer dem over, som en tidligere del af kørslen allerede har behandlet.
export function remainingAfterCursor<T>(
  items: T[], skuOf: (t: T) => string, resume: ImportCursor | null, choice: DuplicateChoice = {},
): T[] {
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const unique = [...groupBySku(items, skuOf)].map(([sku, g]) => g[usedIndex(g.length, choice[sku])])
  const sorted = unique.sort((a, b) => cmp(skuOf(a), skuOf(b)))
  return resume ? sorted.filter(t => cmp(skuOf(t), resume.after_sku) > 0) : sorted
}

// Fælles start for store importer: finder dubletter (gemmes i sync_state.duplicate_skus ved kørslens første del,
// så de kan ses på Leverandører), bruger admins valg pr. varenummer og returnerer de varer, der er tilbage.
export async function prepareImportItems<T>(
  supplierId: string, items: T[], skuOf: (t: T) => string,
  describe: (t: T) => DuplicateEntry,
  opts: { resume: ImportCursor | null; policy?: DuplicatePolicy },
): Promise<{ products: T[]; total: number; duplicates: number }> {
  const { data } = await createServiceClient().from('suppliers').select('sync_state').eq('id', supplierId).single()
  const choice = (((data?.sync_state ?? {}) as Record<string, unknown>).duplicate_choice ?? {}) as DuplicateChoice
  const { report, effective } = findDuplicates(items, skuOf, describe, choice, opts.policy)
  if (!opts.resume) await mergeSyncState(supplierId, { duplicate_skus: report })
  if (report.attention > 0) console.warn(`[import] ${report.attention} varenumre står flere gange i leverandørens fil og kræver et valg — første linje bruges indtil da`)
  const products = remainingAfterCursor(items, skuOf, opts.resume, effective)
  return { products, total: new Set(items.map(skuOf)).size, duplicates: report.count }
}

export async function trackImport<P extends ProgressLike>(
  opts: {
    supplier: string; source: RunSource; kind: RunKind
    resumable?: boolean     // importøren understøtter opdeling (RunContext)
    resume?: boolean        // fortsæt en opdelt kørsel i stedet for at starte forfra
    startedBy?: StartedBy
  },
  run: (onProgress: (p: P) => void, ctx: RunContext) => Promise<void>,
  forward: (p: P) => void = () => {},
): Promise<{ chunk: number; startedAt: string; partStartedAt: string } | null> {
  const { data: sup } = await createServiceClient().from('suppliers').select('id, sync_state').eq('name', opts.supplier).maybeSingle()
  const supplierId = sup?.id as string | undefined
  if (!supplierId) {
    console.error(`[import-run] leverandør "${opts.supplier}" ikke fundet — kørslen registreres ikke`)
    await run(forward, NO_CHUNKING)
    return null
  }

  const cursorKey = `${opts.kind}_cursor`
  const saved = ((sup?.sync_state ?? {}) as Record<string, unknown>)[cursorKey] as ImportCursor | null | undefined
  const resume = opts.resumable && opts.resume ? (saved ?? null) : null

  if (opts.resume && !resume) {
    // Intet at fortsætte (fx allerede færdig eller startet forfra) — rør ikke ved sammendraget
    forward({ stage: 'error', message: 'Der er ingen afbrudt kørsel at fortsætte', total: 0, processed: 0, matched: 0, updated: 0, staged: 0, skipped: 0, errors: 0 } as P)
    return null
  }

  const now       = new Date().toISOString()
  const startedAt = resume?.started_at ?? now                 // hele kørslens start (varighed og review-tjek)
  const chunk     = (resume?.chunk ?? 0) + 1
  const ctx: RunContext = {
    resume,
    deadline: opts.resumable ? Date.now() + CHUNK_BUDGET_MS : 0,
  }
  // Livstegn: hvert 15. sek gemmes hvor langt kørslen er nået. Stopper funktionen (Vercels tidsgrænse), stopper
  // livstegnene også — så kan Leverandører se med sikkerhed, om kørslen lever, i stedet for at gætte ud fra tiden.
  const hbKey = `${opts.kind}_heartbeat`
  const heartbeat = () => {
    const p = last as P | null
    return {
      started_at: startedAt, part_started_at: now, at: new Date().toISOString(), chunk, source: opts.source, by: opts.startedBy ?? null,
      stage: p?.stage ?? 'starting', message: p?.message ?? '', processed: p?.processed ?? 0, total: p?.total ?? 0,
      matched: p?.matched ?? 0, updated: p?.updated ?? 0, staged: p?.staged ?? 0, errors: p?.errors ?? 0,
    }
  }
  let last: P | null = null
  await mergeSyncState(supplierId, { last_run_started_at: now, last_run_kind: opts.kind, [cursorKey]: resume, [hbKey]: heartbeat() })
  let beating: Promise<unknown> | null = null
  const ticker = setInterval(() => {
    if (!beating) beating = mergeSyncState(supplierId, { [hbKey]: heartbeat() }).finally(() => { beating = null })
  }, HEARTBEAT_MS)
  const stopHeartbeat = async () => { clearInterval(ticker); await beating }

  let terminal: P | null = null
  // Fasetider: første 'importing' = filen er hentet og læst; første 'importing' med flere behandlede = første batch færdig
  const t0 = Date.now()
  const startProcessed = resume?.processed ?? 0
  let tReady = 0, tFirstBatch = 0
  const timing = (p: ProgressLike | null): PartTiming => {
    const end = Date.now()
    const ready = tReady || end
    return {
      fetch_s: Math.round((ready - t0) / 1000),
      prep_s:  Math.round(((tFirstBatch || end) - ready) / 1000),
      items_s: Math.round((end - (tFirstBatch || end)) / 1000),
      items:   Math.max(0, (p?.processed ?? 0) - startProcessed),
    }
  }
  const onProgress = (p: P) => {
    if (p.stage === 'importing') {
      if (!tReady) tReady = Date.now()
      else if (!tFirstBatch && (p.processed ?? 0) > startProcessed) tFirstBatch = Date.now()
    }
    last = p
    if (p.stage === 'done' || p.stage === 'error' || p.stage === 'partial') terminal = p   // sendes først, når sammendraget er gemt
    else forward(p)
  }

  const partsSoFar = (p: ProgressLike | null, stage: string): PartLog[] => [
    ...(resume?.parts ?? []),
    { n: chunk, start: now, end: new Date().toISOString(), ...(opts.startedBy ? { by: opts.startedBy } : {}), items: timing(p).items, stage },
  ].slice(-20)

  const save = (stage: ImportRunSummary['stage'], p: ProgressLike | null, extra: Record<string, unknown>, message?: string) => {
    const summary: ImportRunSummary = {
      stage,
      message:   message ?? p?.message ?? '',
      total:     p?.total     ?? 0,
      processed: p?.processed ?? 0,
      matched:   p?.matched   ?? 0,
      updated:   p?.updated   ?? 0,
      staged:    p?.staged    ?? 0,
      errors:    p?.errors    ?? (stage === 'error' ? 1 : 0),
      timestamp: new Date().toISOString(),
      started_at: startedAt,
      source: opts.source,
      kind:   opts.kind,
      timing: timing(p),
      ...(chunk > 1 || stage === 'partial' ? { chunks: chunk, parts: partsSoFar(p, stage) } : {}),
    }
    // Seneste kørsel uanset type + seneste pr. type (så en lagersync ikke skjuler produktimportens resultat)
    return mergeSyncState(supplierId, { last_import_summary: summary, [`last_${opts.kind}_summary`]: summary, [hbKey]: null, ...extra })
  }

  try {
    if (chunk > MAX_CHUNKS) throw new Error(`Kørslen er stoppet efter ${MAX_CHUNKS} dele uden at blive færdig — næste kørsel starter forfra`)
    await run(onProgress, ctx)
  } catch (e) {
    await stopHeartbeat()
    await save('error', last, { [cursorKey]: null }, e instanceof Error ? e.message : String(e))
    throw e
  }
  await stopHeartbeat()

  const end = terminal as P | null
  if (end?.stage === 'partial' && end.cursor) {
    const cursor: ImportCursor = { ...end.cursor, error_log: end.cursor.error_log.slice(0, 500), started_at: startedAt, chunk, parts: partsSoFar(end, 'partial') }
    await save('partial', end, { [cursorKey]: cursor })
  } else {
    await save(end?.stage === 'error' ? 'error' : 'done', end ?? last, { [cursorKey]: null })
  }
  if (end) forward(end)
  return { chunk, startedAt, partStartedAt: now }
}
