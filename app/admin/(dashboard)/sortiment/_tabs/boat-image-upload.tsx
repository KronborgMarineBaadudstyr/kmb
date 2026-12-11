'use client'

import { useState } from 'react'

export function BoatImageUpload({ slug, label, initial }: { slug: string; label: string; initial: string | null }) {
  const [url, setUrl] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function upload(file: File) {
    setBusy(true); setMsg(null)
    const fd = new FormData(); fd.append('file', file)
    const r = await fetch(`/api/boat-types/${slug}/image`, { method: 'POST', body: fd })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg(j.error ?? 'Upload fejlede'); return }
    setUrl(j.image_url); setMsg('Gemt')
  }
  async function remove() {
    setBusy(true); setMsg(null)
    const r = await fetch(`/api/boat-types/${slug}/image`, { method: 'DELETE' })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg(j.error ?? 'Kunne ikke fjerne'); return }
    setUrl(null); setMsg('Fjernet')
  }

  return (
    <div className="space-y-2">
      {/* Forhåndsvisning som på forsiden: billedet som baggrund med navy toning og navnet ovenpå */}
      <div className="relative h-40 rounded overflow-hidden bg-[#1A2543] flex items-end p-4"
        style={url ? { backgroundImage: `url(${JSON.stringify(url)})`, backgroundSize: 'cover', backgroundPosition: 'center' } : undefined}>
        {url && <div className="absolute inset-0 bg-gradient-to-t from-[#1A2543]/90 via-[#1A2543]/40 to-transparent" />}
        <span className="relative text-white text-xl font-bold">{label}</span>
        {!url && <span className="absolute top-3 right-3 text-xs text-white/60">Intet billede — vises som farvet felt</span>}
      </div>
      <div className="flex items-center gap-4 text-sm">
        <label className={`text-blue-700 cursor-pointer hover:underline ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = '' }} />
          ⬆ {url ? 'Skift billede' : 'Upload billede'}
        </label>
        {url && <button type="button" onClick={remove} disabled={busy} className="text-gray-500 hover:text-red-700">Fjern billede</button>}
        {busy && <span className="text-gray-400">Gemmer…</span>}
        {msg && <span className={msg === 'Gemt' || msg === 'Fjernet' ? 'text-green-700' : 'text-red-700'}>{msg}</span>}
      </div>
      <p className="text-xs text-gray-400">Liggende format, fx 1600 × 900 px (mindst 1200 px bred). Motivet bør ligge i midten — kanterne beskæres på mobil.</p>
    </div>
  )
}
