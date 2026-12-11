'use client'

import { useEffect, useState, useRef } from 'react'
import { ImportFlow } from '../_import-flow'
import { HelpBox } from '../_help'
import { scheduleFor, cronPathsFor } from '@/lib/cron-schedule'

type ImportSummary = {
  stage:     'done' | 'error' | 'partial'   // partial = opdelt kørsel, der ikke er nået hele vejen endnu
  message:   string
  total:     number
  processed?: number
  matched:   number
  updated:   number
  staged:    number
  errors:    number
  timestamp: string
  started_at?: string                 // gemmes af serveren (lib/import-run.ts)
  source?:   'manual' | 'cron'
  kind?:     'products' | 'stock'
  test?:     boolean          // kun på gamle kørsler — testmodus er fjernet
  chunks?:   number                   // antal dele en opdelt kørsel har brugt
  timing?:   { fetch_s: number; prep_s: number; items_s: number; items: number }   // seneste del (lib/import-run.ts)
  parts?:    PartLog[]                // opdelte kørsler: hver del med tider og hvem der startede den
}
type PartLog = { n: number; start: string; end: string; by?: 'cron' | 'chain' | 'pickup' | 'manual' | 'resume'; items: number; stage: string }
const BY_LABEL = {
  cron:   'Vercels natlige kørsel',
  chain:  'forrige del',
  pickup: 'natlig opsamling af kørsler i stå',
  manual: 'dig (knappen)',
  resume: 'dig (Fortsæt herfra)',
} as const
const fmtClock = (iso: string) => new Date(iso).toLocaleTimeString('da-DK', { hour12: false, hour: '2-digit', minute: '2-digit' })
const fmtGap = (from: string, to: string) => {
  const sec = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000))
  return sec < 60 ? `${sec} sek` : sec < 3600 ? `${Math.round(sec / 60)} min` : `${Math.floor(sec / 3600)} t ${Math.round((sec % 3600) / 60)} min`
}

const KIND_LABEL   = { products: 'Produkter', stock: 'Lager' } as const
const RUN_LABEL    = { products: 'Produktimport', stock: 'Lageropdatering' } as const   // overskrift på statusboksene
const SOURCE_LABEL = { manual: 'Manuel', cron: 'Automatisk' } as const
const fmtTime = (iso: string) => new Date(iso).toLocaleString('da-DK', { hour12: false, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
function fmtDuration(from?: string, to?: string) {
  if (!from || !to) return null
  const sec = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000)
  if (!(sec >= 0)) return null
  return sec < 60 ? `${sec} sek` : `${Math.floor(sec / 60)} min ${sec % 60} sek`
}

type Supplier = {
  id:                  string
  name:                string
  data_format:         string | null
  api_url:             string | null
  api_auth_type:       string | null
  ftp_host:            string | null
  sync_interval_hours: number
  last_synced_at:      string | null
  active:              boolean
  notes:               string | null
  sync_state:          Record<string, unknown> | null
  global_priority:     number | null
}

type ImportProgress = {
  stage:     'fetching' | 'connecting' | 'downloading' | 'parsing' | 'importing' | 'partial' | 'done' | 'error'
  total:     number
  processed: number
  matched:   number
  staged:    number
  updated:   number
  skipped?:  number
  errors:    number
  message:   string
}

// Leverandører med implementeret import + evt. krav
// Importen kører på serveren via cron-ruterne (lib/cron-schedule.ts) — samme vej som om natten. HF Industri og
// Delite importeres fra en fil, som uploades her (/api/import/hf-industri, /api/import/delite).
const IMPORT_CONFIG: Record<string, { endpoint?: string; needsFtp?: boolean; needsFile?: boolean }> = {
  Engholm:              {},
  Palby:                { needsFtp: true },
  Scanmarine:           {},
  'HF Industri Marine': { endpoint: '/api/import/hf-industri', needsFile: true },
  Delite:               { endpoint: '/api/import/delite',      needsFile: true },
  'Columbus Marine':    {},
  'Kap-Horn':           {},
  Comstedt:             {},
}

const FORMAT_LABELS: Record<string, string> = {
  api: 'API', ftp: 'FTP', excel: 'Excel', manual: 'Manuel',
}

function getLastSummary(s: Supplier): ImportSummary | null {
  return (s.sync_state?.last_import_summary as ImportSummary) ?? null
}

// Seneste kørsel pr. type (produkter / lager). Ældre data har kun last_import_summary.
function getSummaries(s: Supplier): ImportSummary[] {
  const products = s.sync_state?.last_products_summary as ImportSummary | undefined
  const stock    = s.sync_state?.last_stock_summary    as ImportSummary | undefined
  if (products || stock) return [products, stock].filter((x): x is ImportSummary => !!x)
  const last = getLastSummary(s)
  return last ? [last] : []
}

// Livstegn fra en kørende import (lib/import-run.ts: <kind>_heartbeat, gemmes hvert 15. sek). Fjernes, når delen er
// færdig. Er det mere end 60 sek gammelt, kører funktionen ikke længere — så ved vi det, i stedet for at gætte.
type Heartbeat = { started_at: string; part_started_at: string; at: string; chunk: number; source?: 'manual' | 'cron'; stage: string; message: string; processed: number; total: number; matched?: number; updated?: number; staged?: number; errors?: number }
const HEARTBEAT_DEAD_MS = 60_000
function heartbeatOf(s: Supplier, kind: 'products' | 'stock'): { hb: Heartbeat; alive: boolean; ageSec: number } | null {
  const hb = s.sync_state?.[`${kind}_heartbeat`] as Heartbeat | null | undefined
  if (!hb?.at) return null
  const age = Date.now() - new Date(hb.at).getTime()
  return { hb, alive: age < HEARTBEAT_DEAD_MS, ageSec: Math.max(0, Math.round(age / 1000)) }
}
const progressText = (hb: Heartbeat) => hb.total > 0
  ? `${hb.processed.toLocaleString('da-DK')} af ${hb.total.toLocaleString('da-DK')} varer`
  : ({ connecting: 'forbinder til leverandøren', fetching: 'henter filen', downloading: 'henter filen', parsing: 'læser filen', starting: 'starter' } as Record<string, string>)[hb.stage] ?? hb.stage

// Én boks pr. type i fast rækkefølge: produktimport, så lageropdatering (+ gamle sammendrag uden type)
function statusBoxes(s: Supplier): { kind: 'products' | 'stock' | null; sum: ImportSummary | null }[] {
  const sums = getSummaries(s)
  return [
    ...(['products', 'stock'] as const).map(kind => ({ kind, sum: sums.find(x => x.kind === kind) ?? null })),
    ...sums.filter(x => !x.kind).map(sum => ({ kind: null, sum })),
  ]
}

function LiveBox({ kind, live }: { kind: 'products' | 'stock'; live: { hb: Heartbeat; ageSec: number } }) {
  const { hb, ageSec } = live
  const pct = hb.total > 0 ? Math.min(100, Math.round(hb.processed / hb.total * 100)) : 0
  return (
    <div className="mt-3 first-of-type:mt-4 border-t border-gray-100 pt-3 text-xs rounded px-3 py-2 text-blue-900 bg-blue-50">
      <div className="flex items-center justify-between mb-1 gap-3 flex-wrap">
        <span className="font-medium">
          ⏳ {RUN_LABEL[kind]} kører nu{hb.chunk > 1 ? ` — del ${hb.chunk}` : ''}
          <span className="font-normal text-blue-700/70">{hb.source && ` · ${SOURCE_LABEL[hb.source]}`}</span>
        </span>
        <span className="text-blue-700/70">startet {fmtTime(hb.started_at)} · livstegn for {ageSec} sek siden</span>
      </div>
      {hb.total > 0 && (
        <div className="w-full bg-blue-100 rounded-full h-1.5 mb-1.5">
          <div className="h-1.5 rounded-full bg-blue-500 transition-all duration-700" style={{ width: `${pct}%` }} />
        </div>
      )}
      <div className="flex gap-4 flex-wrap">
        <span><strong>{progressText(hb)}</strong>{hb.total > 0 && ` (${pct} %)`}</span>
        {kind === 'products'
          ? <>
              <span>Matchet: <strong>{hb.matched ?? 0}</strong></span>
              <span>Opdateret: <strong>{hb.updated ?? 0}</strong></span>
              <span>Til gennemgang: <strong>{hb.staged ?? 0}</strong></span>
            </>
          : <span>Lager opdateret: <strong>{hb.updated ?? 0}</strong></span>}
        {(hb.errors ?? 0) > 0 && <span className="text-red-600">Fejl: <strong>{hb.errors}</strong></span>}
      </div>
    </div>
  )
}

// Hvorfor en opdelt kørsel gik i stå — lib/import-chain.ts gemmer i sync_state.products_chain, om næste del blev startet
type ChainNote = { ok: boolean; host?: string; status?: number; tries?: string[]; at: string; after_part?: number; run_started_at?: string; elapsed_s?: number }
const chainText = (c: ChainNote) =>
  (c.ok ? `lykkedes (svar ${c.status} fra ${c.host})` : `fejlede (${(c.tries ?? []).join(' · ') || 'ukendt fejl'})`)
  + (c.elapsed_s != null ? ` — ${c.elapsed_s} s inde i delen` : '')

// Delene i en opdelt kørsel: hvornår hver kørte, hvem der startede den, og om kæden fra forrige del virkede
function PartsLog({ s, sum }: { s: Supplier; sum: ImportSummary }) {
  const parts = sum.parts ?? []
  const log = ((s.sync_state?.products_chain_log ?? []) as ChainNote[]).filter(c => c.run_started_at && c.run_started_at === sum.started_at)
  const last = s.sync_state?.products_chain as ChainNote | undefined
  if (parts.length === 0 && !last) return null
  return (
    <div className="mt-1 text-[11px] opacity-80 space-y-0.5">
      {parts.map((p, i) => {
        const prev = parts[i - 1]
        const chain = log.find(c => c.after_part === p.n - 1)
        return (
          <div key={p.n}>
            Del {p.n}: {fmtClock(p.start)}–{fmtClock(p.end)} · {p.items.toLocaleString('da-DK')} varer · startet af {p.by ? BY_LABEL[p.by] : 'ukendt'}
            {prev && ` · ${fmtGap(prev.end, p.start)} efter del ${prev.n}`}
            {chain && !chain.ok && <span className="text-red-600"> · kæden fra del {prev?.n ?? p.n - 1} {chainText(chain)}</span>}
          </div>
        )
      })}
      {last && (
        <div title="Når en del ikke når alle varer, starter den selv næste del (lib/import-chain.ts)">
          Seneste forsøg på at starte næste del: {fmtTime(last.at)}{last.after_part ? ` (efter del ${last.after_part})` : ''} — {chainText(last)}
        </div>
      )}
    </div>
  )
}
function stallReason(s: Supplier, sum: ImportSummary): string {
  // Næste del startede (den har skrevet livstegn efter delens status), men døde undervejs
  const live = heartbeatOf(s, 'products')
  if (live && !live.alive && new Date(live.hb.part_started_at).getTime() >= new Date(sum.timestamp).getTime() - 60_000)
    return `Del ${live.hb.chunk} startede ${fmtTime(live.hb.part_started_at)}, men stoppede ved ${progressText(live.hb)} — sidste livstegn ${fmtTime(live.hb.at)}. Den blev sandsynligvis stoppet af Vercels tidsgrænse på 5 minutter.`
  const chain = s.sync_state?.products_chain as ChainNote | undefined
  const fresh = chain && new Date(chain.at).getTime() >= new Date(sum.timestamp).getTime() - 60_000
  if (!fresh) return 'Næste del blev ikke startet. Delen blev sandsynligvis stoppet af Vercels tidsgrænse på 5 minutter, lige efter den gemte sin status.'
  if (chain.ok) return `Næste del blev startet (svar ${chain.status} fra ${chain.host}), men den gemte ikke noget bagefter — den blev sandsynligvis stoppet undervejs. Se Vercels log for ${fmtTime(chain.at)}.`
  const tries = (chain.tries ?? []).join(' · ')
  if (/HTTP 508/.test(tries))
    return 'Vercel tillader kun 3–4 dele i træk, før den stopper kæden (HTTP 508). Den fortsætter selv: om natten to gange i timen (kl. 00–07), og mens denne side er åben. Du kan også trykke Fortsæt herfra.'
  const hint = /HTTP 40[13]/.test(tries)
    ? ' 401/403 betyder, at kaldet blev afvist: enten passer CRON_SECRET ikke, eller Vercels Deployment Protection blokerer det.'
    : ''
  return `Næste del kunne ikke startes (${tries || 'ukendt fejl'}).${hint}`
}

// Bruges kun når forbindelsen afbrydes (serveren er stoppet og kan ikke selv gemme). Ellers gemmer serveren (lib/import-run.ts)
async function saveImportSummary(supplierId: string, data: ImportProgress, kind: 'products' | 'stock') {
  const summary: ImportSummary = {
    stage:     data.stage as ImportSummary['stage'],
    message:   data.message,
    total:     data.total,
    matched:   data.matched,
    updated:   data.updated,
    staged:    data.staged,
    errors:    data.errors,
    timestamp: new Date().toISOString(),
    source:    'manual',
    kind,
  }
  await fetch(`/api/suppliers/${supplierId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sync_state: { last_import_summary: summary, [`last_${kind}_summary`]: summary } }),
  }).catch(() => {})
}

// Varenumre der står flere gange i leverandørens fil (lib/import-run.ts → sync_state.duplicate_skus).
// Importen bruger kun én linje pr. varenummer; her kan admin se forskellen og vælge hvilken.
type DuplicateSku = { sku: string; used: number; entries: Record<string, string | number | null>[]; auto?: string }
type DuplicateReport = { checked_at: string; count: number; attention?: number; items: DuplicateSku[] }

function DuplicatesPanel({ supplier, onSaved }: { supplier: Supplier; onSaved: (syncState: Record<string, unknown>) => void }) {
  const [open, setOpen]     = useState(false)
  const [saving, setSaving] = useState<string | null>(null)
  const report = supplier.sync_state?.duplicate_skus as DuplicateReport | undefined
  if (!report || report.count === 0) return null
  const choice = (supplier.sync_state?.duplicate_choice ?? {}) as Record<string, number>

  async function choose(sku: string, idx: number) {
    setSaving(sku)
    const nextChoice = { ...choice, [sku]: idx }
    const nextReport = { ...report!, items: report!.items.map(d => d.sku === sku ? { sku: d.sku, entries: d.entries, used: idx } : d) }
    const res = await fetch(`/api/suppliers/${supplier.id}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sync_state: { duplicate_choice: nextChoice, duplicate_skus: nextReport } }),
    })
    setSaving(null)
    if (res.ok) onSaved({ ...(supplier.sync_state ?? {}), duplicate_choice: nextChoice, duplicate_skus: nextReport })
    else alert('Kunne ikke gemme valget')
  }

  const fmt = (v: string | number | null) => v == null || v === '' ? '—' : typeof v === 'number' ? v.toLocaleString('da-DK') : v
  const needs = report.items.filter(d => !d.auto)
  const autos = report.items.filter(d => d.auto)
  const attention = report.attention ?? needs.length
  const tone = attention > 0 ? 'bg-amber-50 text-amber-900' : 'bg-gray-50 text-gray-600'

  const table = (d: DuplicateSku) => {
            const fields = [...new Set(d.entries.flatMap(e => Object.keys(e)))]
            const differs = (f: string) => new Set(d.entries.map(e => String(e[f] ?? ''))).size > 1
            return (
              <div key={d.sku} className="bg-white border border-amber-200 rounded overflow-x-auto">
                {d.auto && <div className="px-2 py-1 text-[11px] text-gray-500 bg-gray-50 border-b border-amber-100">Valgt automatisk: {d.auto}. Vælg en anden linje for at overstyre.</div>}
                <table className="w-full text-xs tabular-nums">
                  <thead className="bg-amber-100/60 text-amber-900">
                    <tr>
                      <th className="px-2 py-1 text-left font-mono font-semibold whitespace-nowrap">{d.sku}</th>
                      {fields.map(f => <th key={f} className={`px-2 py-1 text-left font-medium whitespace-nowrap ${differs(f) ? 'text-amber-900' : 'text-amber-900/50'}`}>{f}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {d.entries.map((e, i) => (
                      <tr key={i} className={`border-t border-amber-100 ${d.used === i ? 'bg-green-50' : ''}`}>
                        <td className="px-2 py-1 whitespace-nowrap">
                          <label className="flex items-center gap-1.5 cursor-pointer text-gray-700">
                            <input type="radio" name={`dup-${supplier.id}-${d.sku}`} checked={d.used === i}
                              disabled={saving === d.sku} onChange={() => choose(d.sku, i)} className="accent-green-600" />
                            {d.used === i ? 'Bruges' : `Linje ${i + 1}`}
                          </label>
                        </td>
                        {fields.map(f => (
                          <td key={f} className={`px-2 py-1 ${differs(f) ? 'font-semibold text-gray-900' : 'text-gray-500'}`}>{fmt(e[f] ?? null)}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
  }

  return (
    <div className={`mt-3 border-t border-gray-100 pt-3 text-xs rounded px-3 py-2 ${tone}`}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <span>
          {attention > 0 ? '⚠ ' : ''}<strong>{report.count.toLocaleString('da-DK')}</strong> {report.count === 1 ? 'varenummer står' : 'varenumre står'} flere gange i leverandørens fil
          {attention > 0
            ? <> — <strong>{attention.toLocaleString('da-DK')}</strong> kræver dit valg{autos.length > 0 && `, ${autos.length.toLocaleString('da-DK')} er løst automatisk`}</>
            : ' — alle løst automatisk'}
          <span className="opacity-60"> · tjekket {fmtTime(report.checked_at)}</span>
        </span>
        <button onClick={() => setOpen(v => !v)} className="underline hover:opacity-70">{open ? 'Skjul' : attention > 0 ? 'Vis og vælg' : 'Vis'}</button>
      </div>
      {open && (
        <div className="mt-2 space-y-3 max-h-[28rem] overflow-y-auto">
          {needs.length > 0 && (
            <p className="text-amber-800">
              Vælg hvilken linje der skal bruges for hvert varenummer. Valget gælder fra næste import. Felter der er forskellige, er fremhævet.
              {report.items.length < report.count && ` Viser de første ${report.items.length}.`}
            </p>
          )}
          {needs.map(table)}
          {autos.length > 0 && (
            <details className="pt-1">
              <summary className="cursor-pointer text-gray-600 hover:text-gray-900">{autos.length.toLocaleString('da-DK')} løst automatisk (ens linjer eller leverandørens regel) — vis</summary>
              <div className="mt-2 space-y-3">{autos.map(table)}</div>
            </details>
          )}
        </div>
      )}
    </div>
  )
}

// Fejlbeskeder for en kørsel: en opdelt kørsel, der ikke er færdig, har dem i cursoren (lib/import-run.ts);
// en færdig kørsel i last_import_errors. Før viste en opdelt kørsel ingen (eller en tidligere kørsels) fejl.
function errorLogFor(s: Supplier, sum: ImportSummary): string[] {
  const cursor = s.sync_state?.products_cursor as { error_log?: unknown } | null | undefined
  const log = sum.stage === 'partial' ? cursor?.error_log : s.sync_state?.last_import_errors
  return Array.isArray(log) ? log.filter((e): e is string => typeof e === 'string') : []
}

// Samme fejl for mange varer samles: "update ps sku=123: timeout" og "… sku=456: timeout" tælles som én type
function groupErrors(errors: string[]): { text: string; count: number; example: string }[] {
  const groups = new Map<string, { text: string; count: number; example: string }>()
  for (const e of errors) {
    const text = e.replace(/\b(sku|ean|id)=[^\s:,]+/gi, '$1=…').replace(/"[^"]{0,80}"/g, '"…"').replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, '…')
    const g = groups.get(text)
    if (g) g.count++; else groups.set(text, { text, count: 1, example: e })
  }
  return [...groups.values()].sort((a, b) => b.count - a.count)
}

function ErrorLogPopover({ errors }: { errors: string[] }) {
  const [open, setOpen] = useState(false)
  const groups = groupErrors(errors)
  return (
    <span className="relative inline-block align-middle ml-1">
      <button onClick={() => setOpen(v => !v)} className="underline text-red-500 text-xs hover:text-red-700">
        {open ? 'Skjul' : 'Se fejl'}
      </button>
      {open && (
        <div className="absolute z-50 left-0 top-6 w-[520px] max-h-72 overflow-y-auto bg-white border border-red-200 rounded shadow-lg p-3 text-xs font-mono text-gray-700">
          <div className="font-sans text-gray-500 mb-1.5">{errors.length.toLocaleString('da-DK')} fejlbeskeder{errors.length >= 500 ? ' (de første 500)' : ''} — samlet efter type:</div>
          {groups.map((g, i) => (
            <div key={i} className="border-b border-gray-100 py-1 break-words">
              <strong className="text-red-600">{g.count}×</strong> {g.count > 1 ? g.text : g.example}
              {g.count > 1 && <div className="text-gray-400">fx {g.example}</div>}
            </div>
          ))}
        </div>
      )}
    </span>
  )
}

export default function SuppliersPage() {
  const [suppliers,    setSuppliers]    = useState<Supplier[]>([])
  const [loading,      setLoading]      = useState(true)
  const [importing,    setImporting]    = useState<string | null>(null)
  const [lastImported, setLastImported] = useState<string | null>(null)
  const [progress,     setProgress]     = useState<ImportProgress | null>(null)
  const [selectedFile, setSelectedFile] = useState<Record<string, File>>({})
  const [savingPrio,   setSavingPrio]   = useState(false)
  const esRef = useRef<EventSource | null>(null)
  const progressRef = useRef<ImportProgress | null>(null)   // seneste status, hvis forbindelsen afbrydes
  const chunkRef = useRef(0)                                 // antal færdige dele i en opdelt import

  async function movePriority(id: string, direction: 'up' | 'down') {
    const sorted = [...suppliers].sort((a, b) => (a.global_priority ?? 999) - (b.global_priority ?? 999))
    const idx    = sorted.findIndex(s => s.id === id)
    if (idx === -1) return
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1
    if (swapIdx < 0 || swapIdx >= sorted.length) return

    setSavingPrio(true)
    const a = sorted[idx]
    const b = sorted[swapIdx]
    const pA = a.global_priority ?? idx + 1
    const pB = b.global_priority ?? swapIdx + 1

    await Promise.all([
      fetch(`/api/suppliers/${a.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ global_priority: pB }) }),
      fetch(`/api/suppliers/${b.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ global_priority: pA }) }),
    ])

    setSuppliers(prev => {
      const next = [...prev]
      const iA = next.findIndex(s => s.id === a.id)
      const iB = next.findIndex(s => s.id === b.id)
      next[iA] = { ...next[iA], global_priority: pB }
      next[iB] = { ...next[iB], global_priority: pA }
      return next.sort((x, y) => (x.global_priority ?? 999) - (y.global_priority ?? 999))
    })
    setSavingPrio(false)
  }

  // Automatiske kørsler: er CRON_SECRET sat? + "Kør automatisk nu" (samme vej som Vercels natlige kald)
  const [cron, setCron] = useState<{ secret: boolean; env: string } | null>(null)
  const [cronMsg, setCronMsg] = useState<Record<string, string>>({})
  useEffect(() => {
    fetch('/api/suppliers')
      .then(r => r.json())
      .then(j => setSuppliers(j.data ?? []))
      .finally(() => setLoading(false))
    fetch('/api/admin/cron').then(r => r.ok ? r.json() : null).then(j => j && setCron(j)).catch(() => {})
  }, [])

  function reloadSuppliers() {
    fetch('/api/suppliers').then(r => r.json()).then(j => setSuppliers(j.data ?? []))
  }

  // Al import (undtagen HF Industris fil) kører på serveren via samme cron-rute som om natten — i dele, uden browseren.
  // Knappen starter kørslen; siden henter status hvert 5. sekund, indtil kørslen har gemt sit resultat.
  const [serverRuns, setServerRuns] = useState<Record<string, { kind: 'products' | 'stock'; since: string }>>({})
  async function startImport(supplier: Supplier, mode?: string) {
    if (serverRuns[supplier.id]) return
    const cfg = IMPORT_CONFIG[supplier.name]
    if (cfg?.needsFtp && !supplier.ftp_host) {
      alert(`${supplier.name}: FTP-adgang er endnu ikke konfigureret.\nKontakt leverandøren for login og opdater leverandøren i Supabase.`)
      return
    }
    const kind = mode === 'stock' || mode === 'stock-full' ? 'stock' : 'products'
    const path = cronPathsFor(supplier.name).find(p => p.kind === kind)?.path
    if (!path) { alert(`${supplier.name}: der er ingen ${kind === 'stock' ? 'lager' : 'produkt'}-import`); return }
    const since = new Date().toISOString()
    setServerRuns(r => ({ ...r, [supplier.id]: { kind, since } }))
    setCronMsg(m => ({ ...m, [supplier.id]: 'Starter på serveren…' }))
    const r = await fetch('/api/admin/cron', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path, full: mode === 'stock-full', resume: mode === 'resume' }),
    })
    const j = await r.json().catch(() => ({}))
    setCronMsg(m => ({ ...m, [supplier.id]:
      j.status === 202 ? 'Kører på serveren i dele — du kan godt lukke siden. Status opdateres her.'
      : j.ok ? 'Færdig.'
      : j.status === 401 ? 'Afvist (401): CRON_SECRET passer ikke.'
      : `Fejl: ${j.error ?? j.status ?? r.status}` }))
    if (j.status !== 202) setServerRuns(rr => { const n = { ...rr }; delete n[supplier.id]; return n })
    reloadSuppliers()
  }

  // Hent status, mens en kørsel startet herfra er i gang. Slut, når serveren har gemt et færdigt resultat efter start.
  // Kører der noget på serveren (livstegn), opdateres siden også — uanset hvem der startede det
  const anyAlive = suppliers.some(s => heartbeatOf(s, 'products')?.alive || heartbeatOf(s, 'stock')?.alive)
  useEffect(() => {
    if (!Object.keys(serverRuns).length && !anyAlive) return
    const t = setInterval(reloadSuppliers, 5000)
    return () => clearInterval(t)
  }, [serverRuns, anyAlive])
  useEffect(() => {
    for (const [id, run] of Object.entries(serverRuns)) {
      const s = suppliers.find(x => x.id === id)
      const sum = s?.sync_state?.[run.kind === 'stock' ? 'last_stock_summary' : 'last_products_summary'] as ImportSummary | undefined
      const finished = sum && sum.stage !== 'partial' && sum.timestamp >= run.since
      const hb = s ? heartbeatOf(s, run.kind) : null
      const dead = !!hb && !hb.alive && hb.hb.part_started_at >= run.since   // startede, men døde undervejs
      const stale = Date.now() - Date.parse(run.since) > 45 * 60_000
      if (finished || dead || stale) {
        setServerRuns(rr => { const n = { ...rr }; delete n[id]; return n })
        setCronMsg(m => ({ ...m, [id]: '' }))
      }
    }
  }, [suppliers, serverRuns])

  // Kæden af dele stoppes af Vercel efter 3–4 kald (HTTP 508). Mens siden er åben, fortsætter den selv derfra —
  // én gang pr. stop (om natten gør /api/cron/continue-imports det samme)
  const autoResumed = useRef(new Set<string>())
  useEffect(() => {
    for (const s of suppliers) {
      const sum = s.sync_state?.last_products_summary as ImportSummary | undefined
      const chain = s.sync_state?.products_chain as ChainNote | undefined
      if (!sum || sum.stage !== 'partial' || !s.sync_state?.products_cursor || serverRuns[s.id]) continue
      if (heartbeatOf(s, 'products')?.alive || Date.now() - new Date(sum.timestamp).getTime() < 2 * 60_000) continue
      if (!chain || chain.ok || !(chain.tries ?? []).some(t => t.includes('HTTP 508'))) continue
      const key = `${s.id}:${sum.timestamp}`
      if (autoResumed.current.has(key)) continue
      autoResumed.current.add(key)
      startImport(s, 'resume')
    }
  }, [suppliers, serverRuns])   // eslint-disable-line react-hooks/exhaustive-deps

  async function startFileImport(supplier: Supplier) {
    if (importing) return
    const cfg = IMPORT_CONFIG[supplier.name]
    if (!cfg) return

    const file = selectedFile[supplier.id]
    if (!file) {
      alert('Vælg en XLSX-fil først')
      return
    }

    setImporting(supplier.id)
    setProgress(null)

    const formData = new FormData()
    formData.append('file', file)

    const url = cfg.endpoint

    try {
      const response = await fetch(url!, { method: 'POST', body: formData })
      if (!response.ok || !response.body) {
        throw new Error(`HTTP fejl: ${response.status}`)
      }

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const parts = buffer.split('\n\n')
        buffer = parts.pop() ?? ''
        for (const part of parts) {
          const line = part.trim()
          if (!line.startsWith('data:')) continue
          const data: ImportProgress = JSON.parse(line.slice(5).trim())
          setProgress(data)
          if (data.stage === 'done' || data.stage === 'error') {
            setLastImported(supplier.id)
            setImporting(null)
            reloadSuppliers()
          }
        }
      }
    } catch (e: unknown) {
      setProgress(p => p
        ? { ...p, stage: 'error', message: e instanceof Error ? e.message : String(e) }
        : { stage: 'error', total: 0, processed: 0, matched: 0, staged: 0, updated: 0, errors: 1, message: String(e) }
      )
      setImporting(null)
    }
  }

  function stopImport() {
    esRef.current?.close()
    esRef.current = null      // forhindrer at næste del startes
    setImporting(null)
  }

  const pct = progress && progress.total > 0
    ? Math.round((progress.processed / progress.total) * 100)
    : 0

  return (
    <div className="p-8">
      <ImportFlow className="mb-6" />
      <h2 className="text-2xl font-bold text-gray-900 mb-1">Leverandører</h2>
      <p className="text-gray-500 mb-3">Trin 1: Hent varer, priser og lager ind fra leverandørerne. Importen kører automatisk hver nat — her kan du også starte den manuelt og sætte leverandørprioritet.</p>
      <HelpBox className="mb-8">
        <p>Normalt skal du ikke gøre noget her: hver nat henter systemet varer, priser og lager fra alle leverandører. Siden er til at <strong>holde øje</strong> med, at det sker.</p>
        <ul className="list-none space-y-0.5">
          <li>✓ <strong>Grå boks</strong> — seneste kørsel gik godt. Tallene viser, hvor mange varer der blev opdateret, matchet til vores produkter eller sendt til gennemgang.</li>
          <li>⏳ <strong>Blå boks</strong> — importen kører på serveren lige nu. Den sender et livstegn hvert 15. sekund med hvor langt den er nået, og boksen tæller op af sig selv. Stopper livstegnene, står der <strong>Stoppet</strong> og hvor langt den nåede.</li>
          <li>⏳ <strong>Gul boks</strong> — en stor import kører i dele á ca. 3½ minut (Vercel tillader højst 5 min pr. kald) og er mellem to dele. Hver del fortsætter, hvor den forrige slap.</li>
          <li>⚠ <strong>Orange boks</strong> — kørslen gik i stå undervejs. Boksen siger hvorfor; tryk <strong>Fortsæt herfra</strong> for at køre resten nu.</li>
          <li>✗ <strong>Rød boks</strong> — kørslen fejlede (fx forkert login eller leverandørens fil mangler). Fejlbeskeden står i boksen.</li>
        </ul>
        <p><strong>Produktimport</strong> (varer og priser) og <strong>lageropdatering</strong> er hver sin kørsel og har hver sin boks — produktimporten står altid øverst. Rækkefølgen siger ikke, hvad der er nyest; tidspunktet står til højre i boksen. En grøn lageropdatering siger ikke noget om, hvordan produktimporten gik.</p>
        <p><strong>Importér produkter</strong> / <strong>Opdatér lager</strong> starter samme import som om natten, på serveren — du kan godt lukke siden imens. Palbys <em>Fuld opdatering</em> henter hele lagerfilen i stedet for kun ændringerne.</p>
        <p><strong>Varenumre flere gange i filen</strong>: står det samme varenummer flere gange hos leverandøren, bruges kun én linje. Kræver det dit valg, står det i en gul boks under leverandøren.</p>
        <p><strong>Prioritet</strong> (pilene): leverandør nr. 1 foretrækkes, når en vare fås hos flere — fx til indkøb og til hvis vejl. pris vi følger.</p>
        <p>Bagefter: se hvad importen ændrede under <a href="/admin/changes" className="underline font-medium">Import-ændringer</a>, og saml nye varer under <a href="/admin/matching" className="underline font-medium">Saml ens varer</a>.</p>
      </HelpBox>

      {cron && !cron.secret && (
        <div className="mb-6 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-sm text-red-800 space-y-1">
          <p className="font-semibold">De automatiske kørsler kan ikke starte: CRON_SECRET er ikke sat på serveren ({cron.env}).</p>
          <p>Vercel kalder importen hver nat med en hemmelig nøgle. Uden <code>CRON_SECRET</code> afviser serveren kaldet, og intet bliver importeret automatisk.</p>
          <p>Sådan: Vercel → projektet → Settings → Environment Variables → tilføj <code>CRON_SECRET</code> (en lang tilfældig tekst, fx 40 tegn) for <strong>Production</strong> → gem → <strong>Redeploy</strong> den seneste deployment. Vercel sender så selv nøglen med sine natlige kald.</p>
        </div>
      )}
      {cron?.secret && (
        <p className="mb-4 text-xs text-gray-500">Automatiske kørsler er sat op (CRON_SECRET findes, {cron.env}). Knapperne herunder starter samme import som om natten — på serveren i dele, også når du lukker siden.</p>
      )}

      {/* Leverandørliste */}
      {loading ? (
        <div className="text-gray-400">Henter leverandører...</div>
      ) : (
        <>
        <div className="mb-6 bg-blue-50 border border-blue-100 rounded-xl px-4 py-3 text-sm text-blue-800">
          <p className="font-medium mb-1">Global leverandørprioritet</p>
          <p className="text-xs text-blue-700">
            Rækkefølgen herunder afgør hvilken leverandør vi foretrækker når et produkt fås fra flere leverandører.
            Leverandør #1 vælges som standard — med mindre du sætter en anden prioritet direkte på produktet.
            Brug pilene til at justere rækkefølgen.
          </p>
        </div>

        <div className="space-y-4">
          {suppliers.map((s) => {
            const lastSummary = getLastSummary(s)
            const sortedSuppliers = [...suppliers].sort((a, b) => (a.global_priority ?? 999) - (b.global_priority ?? 999))
            const posIdx = sortedSuppliers.findIndex(x => x.id === s.id)
            const isFirst = posIdx === 0
            const isLast  = posIdx === sortedSuppliers.length - 1
            return (
              <div key={s.id} className="bg-white rounded-lg border border-gray-200 p-6">
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-1">
                      {/* Priority badge + arrows */}
                      <div className="flex items-center gap-1 shrink-0">
                        <span className="text-xs font-bold text-white bg-gray-700 rounded-full w-6 h-6 flex items-center justify-center">
                          {posIdx + 1}
                        </span>
                        <div className="flex flex-col gap-0.5">
                          <button onClick={() => movePriority(s.id, 'up')} disabled={isFirst || savingPrio}
                            className="text-gray-300 hover:text-gray-600 disabled:opacity-20 leading-none text-xs">▲</button>
                          <button onClick={() => movePriority(s.id, 'down')} disabled={isLast || savingPrio}
                            className="text-gray-300 hover:text-gray-600 disabled:opacity-20 leading-none text-xs">▼</button>
                        </div>
                      </div>
                      <h3 className="text-base font-semibold text-gray-900">{s.name}</h3>
                      <span className={`text-xs px-2 py-0.5 rounded-full ${s.active ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
                        {s.active ? 'Aktiv' : 'Inaktiv'}
                      </span>
                      {s.data_format && (
                        <span className="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700">
                          {FORMAT_LABELS[s.data_format] ?? s.data_format}
                        </span>
                      )}
                    </div>

                    <div className="text-sm text-gray-500 space-y-1">
                      {s.api_url && (
                        <div><span className="text-gray-400 w-28 inline-block">API URL</span>{s.api_url}</div>
                      )}
                      <div>
                        <span className="text-gray-400 w-28 inline-block">Automatisk</span>
                        {(() => {
                          const lines = scheduleFor(s.name)
                          if (lines.length === 0) return <span className="text-gray-500">{IMPORT_CONFIG[s.name]?.needsFile ? 'Nej — manuel filupload' : 'Nej — kun manuel import'}</span>
                          return <>
                            {lines.map((l, i) => <span key={i}>{i > 0 && ' · '}{KIND_LABEL[l.kind]} {l.text}</span>)}
                            {cronMsg[s.id] && <span className="block text-xs text-gray-600 mt-0.5 ml-28">{serverRuns[s.id] && '⏳ '}{cronMsg[s.id]}</span>}
                          </>
                        })()}
                      </div>
                      <div>
                        <span className="text-gray-400 w-28 inline-block" title="Seneste import, der nåede alle varer">Sidst gennemført</span>
                        {s.last_synced_at
                          ? fmtTime(s.last_synced_at)
                          : <span className="text-orange-500">Aldrig</span>}
                      </div>
                      {(['products', 'stock'] as const).map(kind => {
                        // Livstegn (lib/import-run.ts): kører den nu, eller stoppede den uden at blive færdig?
                        const live = heartbeatOf(s, kind)
                        if (!live || importing === s.id) return null
                        const { hb, alive } = live
                        if (alive) return null   // vises i statusboksen nedenfor
                        // En opdelt kørsel, der døde, vises i statusboksen nedenfor (med Fortsæt herfra)
                        if (kind === 'products' && s.sync_state?.products_cursor) return null
                        return (
                          <div key={kind} className="text-orange-700">
                            <span className="text-gray-400 w-28 inline-block">Stoppet</span>
                            {RUN_LABEL[kind]} startet {fmtTime(hb.part_started_at)} stoppede ved {progressText(hb)} — sidste livstegn {fmtTime(hb.at)}.
                            {' '}Den blev afbrudt uden at nå at gemme sit resultat (typisk Vercels tidsgrænse på 5 min). Start den igen; sker det igen, så sig til.
                          </div>
                        )
                      })}
                      {(() => {
                        // Kørsler fra før livstegnene: serveren noterede kun starttidspunktet
                        const started = typeof s.sync_state?.last_run_started_at === 'string' ? s.sync_state.last_run_started_at : null
                        const runKind = s.sync_state?.last_run_kind as 'products' | 'stock' | undefined
                        if (!started || importing === s.id || serverRuns[s.id] || (runKind && heartbeatOf(s, runKind))) return null
                        if (s.sync_state?.products_heartbeat !== undefined || s.sync_state?.stock_heartbeat !== undefined) return null
                        const finished = [lastSummary, ...getSummaries(s)].filter((x): x is ImportSummary => !!x && (!runKind || !x.kind || x.kind === runKind))
                          .map(x => new Date(x.timestamp).getTime())
                        if (finished.some(t => t >= new Date(started).getTime())) return null
                        if (Date.now() - new Date(started).getTime() < 10 * 60_000) return null
                        return (
                          <div className="text-orange-600">
                            <span className="text-gray-400 w-28 inline-block">Ufuldført</span>
                            {runKind ? RUN_LABEL[runKind] : 'Kørsel'} startet {fmtTime(started)} blev ikke færdig (fx stoppet af Vercels tidsgrænse på 5 min). Start den igen.
                          </div>
                        )
                      })()}
                      {s.notes && (
                        <div className="text-xs text-gray-400 mt-2 max-w-xl">{s.notes}</div>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-3 ml-6 flex-wrap justify-end">
                    {importing === s.id ? (
                      <button onClick={stopImport}
                        className="px-4 py-2 text-sm bg-red-50 text-red-600 border border-red-200 rounded-lg hover:bg-red-100">
                        Stop
                      </button>
                    ) : IMPORT_CONFIG[s.name]?.needsFile ? (
                      <div className="flex flex-col items-end gap-2">
                        <div className="flex items-center gap-2">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <span className="text-xs text-gray-500">
                              {selectedFile[s.id] ? selectedFile[s.id].name : 'Ingen fil valgt'}
                            </span>
                            <span className="px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg hover:bg-gray-50 cursor-pointer text-gray-700">
                              Vælg fil…
                            </span>
                            <input
                              type="file"
                              accept=".xlsx"
                              className="hidden"
                              onChange={e => {
                                const f = e.target.files?.[0]
                                if (f) setSelectedFile(prev => ({ ...prev, [s.id]: f }))
                              }}
                            />
                          </label>
                          <button
                            onClick={() => startFileImport(s)}
                            disabled={!!importing || !selectedFile[s.id]}
                            title={`Upload XLSX-prislisten fra ${s.name} og importer varerne. Matcher via EAN og sender ukendte til gennemgang.`}
                            className="px-4 py-2 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700 disabled:opacity-40"
                          >
                            Upload & Importér
                          </button>
                        </div>
                      </div>
                    ) : IMPORT_CONFIG[s.name] ? (
                      <div className="flex flex-col items-end gap-2">
                        {/* Palby: lager-knapper øverst */}
                        {s.name === 'Palby' && (
                          <div className="flex items-center gap-2">
                            <span className="text-xs text-gray-400">Lager:</span>
                            <button
                              onClick={() => startImport(s, 'stock-full')}
                              disabled={!!serverRuns[s.id]}
                              title="Henter komplet lagerstatus-fil fra Palby FTP og opdaterer alle kendte produkter. Brug ved første opsætning."
                              className="px-3 py-1.5 text-xs bg-teal-50 text-teal-700 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-40"
                            >
                              Fuld opdatering
                            </button>
                            <button
                              onClick={() => startImport(s, 'stock')}
                              disabled={!!serverRuns[s.id]}
                              title="Henter kun nye delta-lagerfiler siden sidst — hurtig opdatering. Kræver at 'Fuld opdatering' er kørt mindst én gang."
                              className="px-3 py-1.5 text-xs bg-teal-50 text-teal-700 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-40"
                            >
                              Nye ændringer
                            </button>
                          </div>
                        )}

                        {/* Lager (andre end Palby, som har sine egne knapper ovenfor) */}
                        {s.name !== 'Palby' && cronPathsFor(s.name).some(p => p.kind === 'stock') && (
                          <button
                            onClick={() => startImport(s, 'stock')}
                            disabled={!!serverRuns[s.id]}
                            title="Henter leverandørens lagerstatus og opdaterer lagertal på kendte varer."
                            className="px-3 py-1.5 text-xs bg-teal-50 text-teal-700 border border-teal-200 rounded-lg hover:bg-teal-100 disabled:opacity-40"
                          >
                            {serverRuns[s.id]?.kind === 'stock' ? 'Opdaterer lager…' : 'Opdatér lager'}
                          </button>
                        )}

                        {/* Produkt-import */}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => startImport(s)}
                            disabled={!!serverRuns[s.id]}
                            title={
                              s.name === 'Palby'
                                ? 'Henter komplet produktfil fra Palby FTP, matcher via EAN og opdaterer produkt-leverandør data. Ukendte produkter sendes til gennemgang.'
                                : s.name === 'Engholm'
                                ? 'Henter alle produkter fra Engholm API, matcher via EAN/GTIN og opdaterer data. Ukendte produkter sendes til gennemgang.'
                                : s.name === 'Scanmarine'
                                ? 'Henter CSV-fil fra Scanmarine, matcher via EAN og opdaterer data. Ukendte produkter sendes til gennemgang.'
                                : s.name === 'Columbus Marine'
                                ? 'Henter ColumbusStock.xml fra Columbus Marine FTP, matcher via EAN og opdaterer data. Ukendte produkter sendes til gennemgang.'
                                : s.name === 'Kap-Horn'
                                ? 'Henter productfeed.xml fra Kap-Horn FTP, matcher via EAN og opdaterer data inkl. spec-PDFs. Ukendte produkter sendes til gennemgang.'
                                : s.name === 'Comstedt'
                                ? 'Henter comstedt_products-filen fra Alliance Marines SFTP, matcher via EAN og opdaterer data. Ukendte produkter sendes til gennemgang.'
                                : 'Importér produktdata fra leverandøren og match mod eksisterende produkter'
                            }
                            className="px-4 py-2 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700 disabled:opacity-40"
                          >
                            {serverRuns[s.id]?.kind === 'products' ? 'Importerer…' : 'Importér produkter'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400 italic">Import ikke implementeret</span>
                    )}
                  </div>
                </div>

                {/* Aktiv import — progress */}
                {importing === s.id && progress && (
                  <div className="mt-5 border-t border-gray-100 pt-4">
                    <div className="flex items-center justify-between text-sm mb-2">
                      <span className="text-gray-600">{progress.message}</span>
                      <span className="text-gray-400 tabular-nums">{pct}%</span>
                    </div>
                    <div className="w-full bg-gray-100 rounded-full h-1.5 mb-3">
                      <div className={`h-1.5 rounded-full transition-all ${
                        progress.stage === 'error' ? 'bg-red-400' :
                        progress.stage === 'done'  ? 'bg-green-500' : 'bg-blue-500'
                      }`} style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex gap-6 text-xs text-gray-500 flex-wrap">
                      <span>Behandlet: <strong>{progress.processed.toLocaleString('da-DK')}</strong> / {progress.total.toLocaleString('da-DK')}</span>
                      <span className="text-green-600">Matchet: <strong>{progress.matched ?? 0}</strong></span>
                      <span className="text-blue-600">Opdateret: <strong>{progress.updated}</strong></span>
                      <span className="text-orange-500">Til gennemgang: <strong>{progress.staged ?? 0}</strong></span>
                      {progress.errors > 0 && <span className="text-red-500">Fejl: <strong>{progress.errors}</strong></span>}
                    </div>
                  </div>
                )}

                {/* Resultat — fra denne session */}
                {lastImported === s.id && progress && progress.stage === 'done' && (
                  <div className="mt-4 border-t border-gray-100 pt-3 text-sm text-green-700 bg-green-50 rounded px-3 py-2">
                    ✓ {progress.message}
                  </div>
                )}
                {lastImported === s.id && progress && progress.stage === 'error' && (
                  <div className="mt-4 border-t border-gray-100 pt-3 text-sm text-red-700 bg-red-50 rounded px-3 py-2">
                    ✗ Fejl: {progress.message}
                  </div>
                )}

                <DuplicatesPanel supplier={s}
                  onSaved={st => setSuppliers(prev => prev.map(x => x.id === s.id ? { ...x, sync_state: st } : x))} />

                {/* Seneste kørsler — fra DB (produkter og lager hver for sig), når ingen aktiv import i denne session */}
                {lastImported !== s.id && importing !== s.id && statusBoxes(s).map(({ kind, sum: entry }) => {
                  // Kører samme type nu (livstegn): boksen viser kørslen live og tæller op, mens siden henter status hvert 5. sek
                  const live = kind ? heartbeatOf(s, kind) : null
                  if (kind && live?.alive) return <LiveBox key={kind} kind={kind} live={live} />
                  if (!entry) return null
                  const sum = entry
                  // En opdelt kørsel gemmer status efter hver del, og næste del starter med det samme og sender livstegn.
                  // Intet levende livstegn 3 min efter = gået i stå.
                  const stalled = sum.stage === 'partial' && Date.now() - new Date(sum.timestamp).getTime() >= 3 * 60_000
                  return (
                  <div key={sum.kind ?? 'any'} className={`mt-3 first-of-type:mt-4 border-t border-gray-100 pt-3 text-xs rounded px-3 py-2 ${
                    sum.stage === 'error' ? 'text-red-600 bg-red-50' : stalled ? 'text-orange-900 bg-orange-50' : sum.stage === 'partial' ? 'text-amber-800 bg-amber-50' : 'text-gray-500 bg-gray-50'
                  }`}>
                    <div className="flex items-center justify-between mb-1 gap-3 flex-wrap">
                      <span className="font-medium">
                        {(() => {
                          const what = sum.kind ? RUN_LABEL[sum.kind] : 'Kørsel'
                          return sum.stage === 'error' ? `✗ ${what} fejlede`
                            : stalled ? (() => {
                                // Startede næste del (livstegn efter delens status), døde den i den del
                                const live = sum.kind ? heartbeatOf(s, sum.kind) : null
                                const died = live && new Date(live.hb.part_started_at).getTime() >= new Date(sum.timestamp).getTime() - 60_000
                                return died ? `⚠ ${what} gik i stå i del ${live.hb.chunk}` : `⚠ ${what} gik i stå efter del ${sum.chunks ?? 1}`
                              })()
                            : sum.stage === 'partial' ? `⏳ ${what} i gang (opdelt)` : `✓ ${what}`
                        })()}
                        <span className="font-normal text-gray-400">
                          {sum.source && ` · ${SOURCE_LABEL[sum.source]}`}
                          {sum.test && ' · test (begrænset antal)'}
                          {sum.chunks && sum.chunks > 1 && sum.stage !== 'partial' && ` · ${sum.chunks} dele`}
                        </span>
                      </span>
                      <span className="text-gray-400">
                        {fmtTime(sum.timestamp)}
                        {fmtDuration(sum.started_at, sum.timestamp) && ` · ${fmtDuration(sum.started_at, sum.timestamp)}`}
                      </span>
                    </div>
                    <div className="flex gap-4 flex-wrap">
                      {sum.stage !== 'error' && (sum.kind === 'stock'
                        ? <span>Lager opdateret: <strong>{sum.updated}</strong></span>
                        : <>
                            <span>Matchet: <strong>{sum.matched}</strong></span>
                            <span>Opdateret: <strong>{sum.updated}</strong></span>
                            <span>Til gennemgang: <strong>{sum.staged}</strong></span>
                          </>)}
                      {sum.errors > 0 && (
                        <span className="text-red-500">
                          Fejl: <strong>{sum.errors}</strong>
                          {sum.kind !== 'stock' && errorLogFor(s, sum).length > 0 && (
                            <ErrorLogPopover errors={errorLogFor(s, sum)} />
                          )}
                        </span>
                      )}
                      {sum.stage === 'error' && <span>{sum.message}</span>}
                      {sum.stage === 'partial' && !stalled && (
                        <span>
                          {(sum.processed ?? 0).toLocaleString('da-DK')} af {sum.total.toLocaleString('da-DK')} varer behandlet efter {sum.chunks ?? 1} {sum.chunks === 1 ? 'del' : 'dele'} — næste del fortsætter automatisk
                        </span>
                      )}
                      {stalled && <span>{(sum.processed ?? 0).toLocaleString('da-DK')} af {sum.total.toLocaleString('da-DK')} varer nået — resten blev ikke behandlet</span>}
                    </div>
                    {sum.timing && sum.stage !== 'error' && (
                      <div className="mt-1 text-[11px] opacity-70" title="Hvor tiden gik i den seneste del (eller hele kørslen)">
                        {sum.chunks ? `Del ${sum.chunks}` : 'Tid'}: hent og læs fil {sum.timing.fetch_s} s · opslag + første batch {sum.timing.prep_s} s · {sum.timing.items.toLocaleString('da-DK')} varer i alt på {sum.timing.prep_s + sum.timing.items_s} s
                      </div>
                    )}
                    {sum.kind !== 'stock' && <PartsLog s={s} sum={sum} />}
                    {stalled && (
                      <div className="mt-1.5 space-y-1.5">
                        <p>{stallReason(s, sum)}</p>
                        <p className="flex items-center gap-2 flex-wrap">
                          {sum.kind !== 'stock' && s.sync_state?.products_cursor ? <>
                            <button onClick={() => startImport(s, 'resume')} disabled={!!serverRuns[s.id]}
                              className="px-2.5 py-1 rounded bg-orange-700 text-white hover:bg-orange-800 disabled:opacity-50">
                              {serverRuns[s.id] ? 'Fortsætter…' : 'Fortsæt herfra'}
                            </button>
                            <span>— eller vent: næste automatiske kørsel starter forfra.</span>
                          </> : <span>Næste kørsel starter forfra.</span>}
                        </p>
                      </div>
                    )}
                  </div>
                  )
                })}
              </div>
            )
          })}

          {suppliers.length === 0 && (
            <div className="bg-white rounded-lg border border-dashed border-gray-300 p-12 text-center text-gray-400">
              Ingen leverandører oprettet endnu
            </div>
          )}
        </div>
        </>
      )}
    </div>
  )
}
