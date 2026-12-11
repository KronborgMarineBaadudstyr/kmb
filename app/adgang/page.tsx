import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { safeNext } from '@/lib/tokens'
import { PREVIEW_COOKIE, PREVIEW_COOKIE_DAYS, checkSitePassword, previewToken } from '@/lib/site-gate'
import { siteGateActive } from '@/lib/site-gate-server'

export const dynamic = 'force-dynamic'

// Kodeord før lancering (lib/site-gate.ts). Rigtig kode → cookie i 30 dage → videre til siden man ville se.

async function unlock(formData: FormData) {
  'use server'
  const next = safeNext(formData.get('next')) ?? '/'
  if (!checkSitePassword(String(formData.get('password') ?? ''))) {
    await new Promise(r => setTimeout(r, 800))   // bremser gætteri
    redirect(`/adgang?fejl=1${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`)
  }
  const token = previewToken()
  if (token) (await cookies()).set(PREVIEW_COOKIE, token, {
    httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: PREVIEW_COOKIE_DAYS * 86400,
  })
  redirect(next)
}

export default async function GatePage({ searchParams }: { searchParams: Promise<{ next?: string; fejl?: string }> }) {
  const sp = await searchParams
  const next = safeNext(sp.next) ?? '/'
  if (!(await siteGateActive())) redirect(next)

  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '24px 16px', background: 'var(--kmb-mist)' }}>
      <div style={{ width: '100%', maxWidth: 420, background: 'var(--kmb-white)', padding: '40px 32px', boxShadow: '0 1px 3px rgba(26,37,67,.08)' }}>
        <h1 style={{ fontSize: 'var(--fs-h2)', margin: '0 0 8px', textAlign: 'center' }}>LoveSailing.dk</h1>
        <p style={{ fontSize: 'var(--fs-body)', margin: '0 0 24px', textAlign: 'center', color: 'var(--ink-2)' }}>
          Vi åbner snart. Indtast koden for at se siden.
        </p>
        <form action={unlock}>
          <input type="hidden" name="next" value={next} />
          <label className="ls-field">
            <span>Kode</span>
            <input name="password" type="password" required autoFocus autoComplete="current-password" autoCapitalize="characters" />
          </label>
          {sp.fejl && <p className="ls-checkout-error" role="alert">Forkert kode — prøv igen.</p>}
          <button type="submit" className="ls-checkout-btn">Vis siden</button>
        </form>
      </div>
    </main>
  )
}
