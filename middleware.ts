import { NextResponse, type NextRequest } from 'next/server'
import { ADMIN_COOKIE, adminFromToken } from './lib/admin-session'
import { PREVIEW_COOKIE, PREVIEW_COOKIE_DAYS, previewToken, siteGateEnabled, validPreviewCookie } from './lib/site-gate'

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

async function apiGuard(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl
  if (PUBLIC_EXACT.includes(pathname) || PUBLIC_PREFIXES.some(p => pathname.startsWith(p))) {
    return NextResponse.next()
  }
  // Shoppens kategoriside henter produktlisten fra serveren — uden cookies
  if (pathname === '/api/products' && req.method === 'GET' && searchParams.get('shop') === '1') {
    return NextResponse.next()
  }
  if (await adminFromToken(req.cookies.get(ADMIN_COOKIE)?.value)) {
    return NextResponse.next()
  }
  return NextResponse.json({ error: 'Ikke logget ind' }, { status: 401 })
}

async function siteGate(req: NextRequest) {
  const { pathname, search } = req.nextUrl
  if (!siteGateEnabled(req.headers.get('host') ?? req.headers.get('x-forwarded-host')) || ungated(pathname) || validPreviewCookie(req.cookies.get(PREVIEW_COOKIE)?.value)) {
    return NextResponse.next()
  }
  // Admins slipper igennem og får adgangscookien, så sessionen ikke slås op ved hver side
  if (await adminFromToken(req.cookies.get(ADMIN_COOKIE)?.value)) {
    const res = NextResponse.next()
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

export async function middleware(req: NextRequest) {
  return req.nextUrl.pathname.startsWith('/api/') ? apiGuard(req) : siteGate(req)
}

// Node.js-runtime: sessionen slås op i databasen (deaktiverede admins mister adgang med det samme).
// Alle sider undtagen Next' egne filer og statiske filer (med filendelse).
export const config = {
  matcher: ['/api/:path*', '/((?!api/|_next/|.*\\.[a-zA-Z0-9]+$).*)'],
  runtime: 'nodejs',
}
