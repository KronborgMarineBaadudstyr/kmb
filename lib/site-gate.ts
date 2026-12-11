import { createHash, createHmac, timingSafeEqual } from 'crypto'

// Kodeord på shoppen: besøgende skal taste koden på /adgang for at se sitet.
// Admins (logget ind) slipper igennem. Admin, login, API (shop-API, cron, betalings-callbacks) er ikke omfattet.
//
// Kodeordet afhænger af domænet: produktionsdomænerne (PRODUCTION_HOSTS) åbnes ved lancering, mens Vercel-adressen
// (kmb-nine.vercel.app) og alle preview-deployments (*.vercel.app) altid er bag kodeord — de bruges til intern test.
//
// Store/små bogstaver er ligegyldige (mobiler skriver ofte første bogstav stort).
// Koden står kun som SHA-256 her (ikke i klartekst i repoet). Env SITE_PASSWORD overstyrer koden;
// SITE_PASSWORD=off slår kodeordet fra overalt (også på Vercel-adressen — bruges ikke til lancering).
// **Ved lancering:** sæt PRODUCTION_OPEN = true (eller env SITE_PRODUCTION_OPEN=1 i Vercel + redeploy).

const SITE_GATE_ENABLED = true
const PRODUCTION_OPEN = false
export const PRODUCTION_HOSTS = ['lovesailing.dk', 'www.lovesailing.dk']
const PASSWORD_SHA256 = '9707283a34085be1108ae4f7539d454e767369761ba8aea66e011e8dd57b0535'

export const PREVIEW_COOKIE = 'ls_preview'
export const PREVIEW_COOKIE_DAYS = 30

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

function passwordHash(): string | null {
  const env = process.env.SITE_PASSWORD?.trim()
  if (env) return env.toLowerCase() === 'off' ? null : sha256(env.toUpperCase())
  return SITE_GATE_ENABLED ? PASSWORD_SHA256 : null
}

// Env SITE_PRODUCTION_OPEN (1/0) overstyrer PRODUCTION_OPEN, så produktionen kan åbnes/lukkes uden kodeændring
export function productionOpen(): boolean {
  const env = process.env.SITE_PRODUCTION_OPEN?.trim().toLowerCase()
  if (env) return env === '1' || env === 'true' || env === 'on'
  return PRODUCTION_OPEN
}

export const normalizeHost = (host: string | null | undefined) =>
  (host ?? '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, '')

export const isProductionHost = (host: string | null | undefined) => PRODUCTION_HOSTS.includes(normalizeHost(host))

// Uden host: er kodeordet slået til et sted (dvs. findes der en kode)? Med host: skal netop dette domæne have kodeord?
export function siteGateEnabled(host?: string | null): boolean {
  if (passwordHash() === null) return false
  if (host === undefined) return true
  return !(productionOpen() && isProductionHost(host))
}

// Cookie-værdien er afledt af koden og en serverhemmelighed — skiftes koden, skal alle taste den igen
export function previewToken(): string | null {
  const h = passwordHash()
  if (!h) return null
  const secret = process.env.CRON_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || 'kmb-preview'
  return createHmac('sha256', secret).update(`preview:${h}`).digest('base64url')
}

export function validPreviewCookie(v: string | undefined): boolean {
  const t = previewToken()
  if (!t || !v) return false
  const a = Buffer.from(v), b = Buffer.from(t)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function checkSitePassword(input: string): boolean {
  const h = passwordHash()
  if (!h) return true
  const a = Buffer.from(sha256(input.trim().toUpperCase())), b = Buffer.from(h)
  return a.length === b.length && timingSafeEqual(a, b)
}
