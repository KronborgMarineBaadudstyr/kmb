import { NextResponse, type NextRequest } from 'next/server'
import { ADMIN_COOKIE, adminFromToken } from './lib/admin-session'
import { PREVIEW_COOKIE, PREVIEW_COOKIE_DAYS, previewToken, siteGateEnabled, validPreviewCookie } from './lib/site-gate'
import { STORE_COOKIE, STORE_COOKIE_DAYS, STORE_HEADER, STORE_HOST_HEADER, storeSlugFromHost, validStoreSlug } from './lib/shop/store-slug'

// Alt under /api kræver en gyldig admin-session, undtagen de offentlige ruter herunder.
// Nye API-ruter er dermed beskyttet som standard.
const PUBLIC_PREFIXES = [
  '/api/shop/',   // webshoppen (kurv, ordrer, kundelogin)
  '/api/cron/',   // Vercel Cron — egen Bearer CRON_SECRET i hver rute
]
const PUBLIC_EXACT = ['/api/auth/login', '/api/health']

// Sider uden kodeord før lancering (lib/site-gate.ts): admin, admin-login, selve kodeordssiden, afmelding fra mails,
// /.well-known (Apple Pay-domæneverifikation skal kunne hentes uden login)
const UNGATED = ['/admin', '/login', '/adgang', '/afmeld', '/.well-known']
const ungated = (p: string) => UNGATED.some(u => p === u || p.startsWith(u + '/'))

async function apiGuard(req: NextRequest, pass: () => NextResponse) {
  const { pathname, searchParams } = req.nextUrl
  if (PUBLIC_EXACT.includes(pathname) || PUBLIC_PREFIXES.some(p => pathname.startsWith(p))) {
    return pass()
  }
  // Shoppens kategoriside henter produktlisten fra serveren — uden cookies
  if (pathname === '/api/products' && req.method === 'GET' && searchParams.get('shop') === '1') {
    return pass()
  }
  if (await adminFromToken(req.cookies.get(ADMIN_COOKIE)?.value)) {
    return pass()
  }
  return NextResponse.json({ error: 'Ikke logget ind' }, { status: 401 })
}

async function siteGate(req: NextRequest, pass: () => NextResponse) {
  const { pathname, search } = req.nextUrl
  if (!siteGateEnabled() || ungated(pathname) || validPreviewCookie(req.cookies.get(PREVIEW_COOKIE)?.value)) {
    return pass()
  }
  // Admins slipper igennem og får adgangscookien, så sessionen ikke slås op ved hver side
  if (await adminFromToken(req.cookies.get(ADMIN_COOKIE)?.value)) {
    const res = pass()
    res.cookies.set(PREVIEW_COOKIE, previewToken()!, {
      httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: PREVIEW_COOKIE_DAYS * 86400,
    })
    return res
  }
  const url = req.nextUrl.clone()
  url.pathname = '/adgang'
  url.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname + search)}`
  const res = NextResponse.redirect(url)
  res.headers.set('X-Robots-Tag', 'noindex, nofollow')
  return res
}

// Butikkens udgave af shoppen (lib/shop/store-context.ts): underdomænet (kronborg.lovesailing.dk) eller
// cookien ls_store, som /butik/<slug> sætter. /butik/forlad fjerner den. Butikken sendes videre til sider og API
// i headeren x-ls-store — en header fra browseren med samme navn fjernes altid.
type StoreCtx = { slug: string | null; fromHost: boolean; setCookie: string | null; clearCookie: boolean }
function storeContext(req: NextRequest): StoreCtx {
  const host = storeSlugFromHost(req.headers.get('host'))
  if (host) return { slug: host, fromHost: true, setCookie: null, clearCookie: false }
  const m = req.nextUrl.pathname.match(/^\/butik\/([^/]+)\/?$/)
  if (m?.[1] === 'forlad') return { slug: null, fromHost: false, setCookie: null, clearCookie: true }
  if (m && validStoreSlug(m[1])) return { slug: m[1], fromHost: false, setCookie: m[1], clearCookie: false }
  const c = req.cookies.get(STORE_COOKIE)?.value
  return { slug: validStoreSlug(c) ? c : null, fromHost: false, setCookie: null, clearCookie: false }
}

export async function middleware(req: NextRequest) {
  const store = storeContext(req)
  const headers = new Headers(req.headers)
  headers.delete(STORE_HEADER); headers.delete(STORE_HOST_HEADER)
  if (store.slug) headers.set(STORE_HEADER, store.slug)
  if (store.fromHost) headers.set(STORE_HOST_HEADER, '1')
  const isApi = req.nextUrl.pathname.startsWith('/api/')
  // Butikkens forside: kronborg.lovesailing.dk/ viser /butik/kronborg
  const rewriteTo = store.fromHost && req.nextUrl.pathname === '/' ? `/butik/${store.slug}` : null
  const pass = () => rewriteTo
    ? NextResponse.rewrite(new URL(rewriteTo, req.url), { request: { headers } })
    : NextResponse.next({ request: { headers } })

  const res = isApi ? await apiGuard(req, pass) : await siteGate(req, pass)
  // Next' forhåndshentning af links må ikke flytte kunden ind i (eller ud af) en butik — kun rigtige besøg
  // (også baggrundskald uden RSC-header, fx udviklingsserverens genindlæsning af en gammel side)
  const background = req.headers.has('next-router-prefetch') || req.headers.get('purpose') === 'prefetch'
    || (req.headers.get('sec-fetch-dest') === 'empty' && !req.headers.has('rsc'))
  if (background && !isApi) return res
  if (store.setCookie) {
    res.cookies.set(STORE_COOKIE, store.setCookie, { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: STORE_COOKIE_DAYS * 86400 })
  } else if (store.clearCookie) {
    // Samme attributter som da den blev sat (Secure), ellers afviser browseren sletningen
    res.cookies.set(STORE_COOKIE, '', { httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: 0 })
  }
  return res
}

// Node.js-runtime: sessionen slås op i databasen (deaktiverede admins mister adgang med det samme).
// Alle sider undtagen Next' egne filer og statiske filer (med filendelse).
export const config = {
  matcher: ['/api/:path*', '/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'],
  runtime: 'nodejs',
}
