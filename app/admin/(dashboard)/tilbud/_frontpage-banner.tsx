'use client'

import { useState } from 'react'

export type BannerFields = { show_on_frontpage: boolean; banner_text: string | null; banner_image_url: string | null }

// Forsidens kampagne-banner pr. kampagne: flueben "Vis på forsiden", tekst og billede.
// Forsiden viser én af de kørende kampagner med flueben, tilfældigt valgt ved hver visning (lib/shop/banners.ts).
export function FrontpageBanner({ id, initial, live }: { id: string; initial: BannerFields; live: boolean }) {
  const [f, setF] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)

  async function patch(update: Partial<BannerFields>) {
    setBusy(true); setMsg(null)
    const r = await fetch(`/api/campaigns/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(update) })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg(j.error ?? 'Kunne ikke gemme'); return }
    setF(prev => ({ ...prev, ...update })); setMsg('Gemt')
  }

  async function upload(file: File) {
    setBusy(true); setMsg(null)
    const fd = new FormData(); fd.append('file', file)
    const r = await fetch(`/api/campaigns/${id}/banner`, { method: 'POST', body: fd })
    const j = await r.json().catch(() => ({}))
    setBusy(false)
    if (!r.ok) { setMsg(j.error ?? 'Upload fejlede'); return }
    setF(prev => ({ ...prev, banner_image_url: j.banner_image_url })); setMsg('Billedet er gemt')
  }

  return (
    <div className="px-4 py-2 border-b border-gray-100 flex flex-wrap items-start gap-x-6 gap-y-2 text-sm">
      <label className="flex items-center gap-2 font-medium text-gray-800 pt-1">
        <input type="checkbox" checked={f.show_on_frontpage} disabled={busy}
          onChange={e => patch({ show_on_frontpage: e.target.checked })} />
        Vis på forsiden
      </label>
      {f.show_on_frontpage && (
        <>
          <label className="flex flex-col text-xs text-gray-500 flex-1 min-w-[240px]">Bannertekst (kort — ellers bruges beskrivelsen)
            <input type="text" maxLength={160} defaultValue={f.banner_text ?? ''} disabled={busy} placeholder="Fx Spar 20 % på redningsveste"
              onBlur={e => { const v = e.target.value.trim() || null; if (v !== (f.banner_text ?? null)) patch({ banner_text: v }) }}
              className="mt-0.5 px-2 py-1 border border-gray-300 rounded text-sm text-gray-900" />
          </label>
          <div className="flex items-start gap-3">
            {f.banner_image_url && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={f.banner_image_url} alt="" className="w-28 h-16 object-cover rounded border border-gray-200" />
            )}
            <div className="flex flex-col gap-1">
              <label className="text-xs text-blue-700 cursor-pointer hover:underline">
                <input type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="hidden" disabled={busy}
                  onChange={e => { const file = e.target.files?.[0]; if (file) upload(file); e.target.value = '' }} />
                ⬆ {f.banner_image_url ? 'Skift billede' : 'Upload billede'} (fx 1200 × 800 px)
              </label>
              {f.banner_image_url && (
                <button type="button" className="text-xs text-gray-500 hover:text-red-700 text-left" disabled={busy}
                  onClick={() => patch({ banner_image_url: null })}>Fjern billede</button>
              )}
            </div>
          </div>
          {!live && <span className="text-xs text-amber-700 pt-1 basis-full">
            Vises først på forsiden, når kampagnen er aktiv og inden for datoerne (tilbud: når mindst én vare vises med tilbud).</span>}
        </>
      )}
      {msg && <span className={`text-xs pt-1 ${msg.startsWith('Gemt') || msg.startsWith('Billedet') ? 'text-green-700' : 'text-red-700'}`}>{msg}</span>}
    </div>
  )
}
