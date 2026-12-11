// Rene hjælpere til butikkens udgave af shoppen (bruges også af middleware.ts). Se lib/shop/store-context.ts.

export const STORE_HEADER = 'x-ls-store'
export const STORE_HOST_HEADER = 'x-ls-store-host'   // '1' når butikken kommer fra underdomænet
export const STORE_COOKIE = 'ls_store'
export const STORE_COOKIE_DAYS = 30
const SLUG = /^[a-z0-9-]{1,60}$/
const RESERVED = new Set(['www', 'admin', 'api', 'app', 'kmb', 'shop', 'butik', 'mail'])

/**
 * Butikkens slug ud fra værtsnavnet: "kronborg.lovesailing.dk" → "kronborg".
 * Kun underdomæner af hovedomænet (STORE_BASE_DOMAIN, standard lovesailing.dk) — ikke fx kmb-nine.vercel.app.
 */
export function storeSlugFromHost(host: string | null | undefined, base = process.env.STORE_BASE_DOMAIN || 'lovesailing.dk'): string | null {
  const h = (host ?? '').toLowerCase().split(':')[0]
  const b = base.toLowerCase().replace(/^\./, '')
  if (!h.endsWith(`.${b}`)) return null
  const sub = h.slice(0, -(b.length + 1))
  if (!sub || sub.includes('.') || RESERVED.has(sub) || !SLUG.test(sub)) return null
  return sub
}

export const validStoreSlug = (v: unknown): v is string => typeof v === 'string' && SLUG.test(v) && !RESERVED.has(v)

