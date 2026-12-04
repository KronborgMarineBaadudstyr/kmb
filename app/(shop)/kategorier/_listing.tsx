import { createServiceClient } from '@/lib/supabase/server'
import Link from 'next/link'
import { ProductCard } from '../_product-card'
import { CategoryFilters } from './[slug]/_filters'
import { Suspense } from 'react'
import type { ShopSubcategory } from '@/lib/shop/categories'
import { CategoryTile } from '../_category-tile'
import { catIcon } from '../_category-icons'
import { GET as getProducts } from '@/app/api/products/route'
import { BOATS, isBoatSlug, type BoatSlug } from '@/lib/shop/boat-types'

const PAGE_SIZE = 24

type ApiProduct = {
  id: string
  name: string
  brand?: string | null
  sales_price?: number | null
  categories?: string[]
  primary_image_url?: string | null
}

async function fetchProducts(opts: {
  categories: string[]
  sort:      string
  page:      number
  brand?:    string
  inStock?:  boolean
  minPrice?: string
  maxPrice?: string
  boat?:     BoatSlug | null
}) {
  const [sortCol, sortDir] = opts.sort === 'price_asc'  ? ['sales_price', 'asc']  :
                             opts.sort === 'price_desc' ? ['sales_price', 'desc'] :
                             opts.sort === 'name_desc'  ? ['name',        'desc'] :
                                                          ['name',        'asc']

  const params = new URLSearchParams({
    sort:     sortCol,
    order:    sortDir,
    page:     String(opts.page),
    per_page: String(PAGE_SIZE),
    shop:     '1',
  })
  for (const c of opts.categories) params.append('category', c)
  if (opts.brand)    params.set('brand', opts.brand)
  if (opts.inStock)  params.set('in_stock', '1')
  if (opts.minPrice) params.set('min_price', opts.minPrice)
  if (opts.maxPrice) params.set('max_price', opts.maxPrice)
  if (opts.boat)     params.set('boat_type', BOATS[opts.boat].type)

  // Kalder API'ets handler direkte i samme proces (samme logik, intet ekstra HTTP-hop/koldstart)
  const res = await getProducts(new Request(`http://internal/api/products?${params.toString()}`))
  if (!res.ok) return { products: [], total: 0 }
  const json = await res.json()
  return {
    products: (json.data ?? []) as ApiProduct[],
    total:    (json.total ?? 0) as number,
  }
}

export type ListingSearch = {
  sort?: string; page?: string; brand?: string; in_stock?: string; min_price?: string; max_price?: string; baad?: string
}

// Produktliste for en kategori eller underkategori (/kategorier/<kategori> og /kategorier/<kategori>/<underkategori>).
// filter: alle navne skal stå i products.categories. subTiles: underkategorierne vises som fliser over varerne.
export async function CategoryListing({ title, description, filter, base, parent, subTiles, sp }: {
  title: string
  description: string | null
  filter: string[]
  base: string                                   // fx /kategorier/sikkerhed
  parent?: { name: string; href: string }        // brødkrumme på en underkategori
  subTiles?: ShopSubcategory[]
  sp: ListingSearch
}) {
  const sort     = sp.sort      ?? 'name_asc'
  const page     = Math.max(1, parseInt(sp.page ?? '1'))
  const brand    = sp.brand     ?? ''
  const inStock  = sp.in_stock  === '1'
  const minPrice = sp.min_price ?? ''
  const maxPrice = sp.max_price ?? ''
  const boat     = isBoatSlug(sp.baad) ? sp.baad : null   // kom fra Sejlbåd / Motorbåd
  const q        = boat ? `?baad=${boat}` : ''

  const supabase = createServiceClient()

  // Produkter, brands og prisinterval hentes samtidig
  const [{ products, total }, { data: brandRows }, { data: priceRange }] = await Promise.all([
    fetchProducts({ categories: filter, sort, page, brand: brand || undefined, inStock, minPrice: minPrice || undefined, maxPrice: maxPrice || undefined, boat }),

    // Brands til filter-chips (ufiltreret — viser altid alle brands i kategorien)
    supabase
      .from('products')
      .select('brand')
      .not('status', 'in', '(archived,rejected)')
      .contains('categories', filter)
      .not('brand', 'is', null),

    // Prisinterval (ufiltreret)
    supabase
      .from('products')
      .select('sales_price')
      .not('status', 'in', '(archived,rejected)')
      .contains('categories', filter)
      .not('sales_price', 'is', null),
  ])

  const pages = Math.ceil(total / PAGE_SIZE)

  const brands = [...new Set((brandRows ?? []).map(r => r.brand as string))]
    .filter(Boolean)
    .sort()

  const prices    = (priceRange ?? []).map(r => r.sales_price as number).filter(Boolean)
  const globalMin = prices.length ? Math.min(...prices) : 0
  const globalMax = prices.length ? Math.max(...prices) : 0

  // Build URL for pagination (preserves all filters)
  function pageUrl(p: number) {
    const params = new URLSearchParams({ sort, page: String(p) })
    if (brand)    params.set('brand', brand)
    if (inStock)  params.set('in_stock', '1')
    if (minPrice) params.set('min_price', minPrice)
    if (maxPrice) params.set('max_price', maxPrice)
    if (boat)     params.set('baad', boat)
    return `${base}?${params.toString()}`
  }

  // Map API response to ProductCard shape (API returns primary_image_url, card expects product_images)
  const mappedProducts = products.map(p => ({
    ...p,
    product_images: p.primary_image_url
      ? [{ url: p.primary_image_url, is_primary: true }]
      : [],
  }))

  return (
    <>
      {/* Brødkrumme */}
      <nav className="ls-breadcrumb">
        <Link href="/">Hjem</Link>
        <span>/</span>
        {boat
          ? <Link href={`/${boat}`}>{BOATS[boat].label}</Link>
          : <Link href="/kategorier">Kategorier</Link>}
        <span>/</span>
        {parent && <><Link href={parent.href + q}>{parent.name}</Link><span>/</span></>}
        <span style={{ color: 'var(--ink)' }}>{title}</span>
      </nav>

      {/* Navy kategori-header */}
      <div className="ls-cat-listing-hero">
        <div className="ls-cat-listing-hero-content">
          <div className="ls-hero-kicker">
            <span className="ls-hero-kicker-dot" />
            {boat ? `${BOATS[boat].icon} ${BOATS[boat].label}` : parent ? parent.name : 'Kategori'}
          </div>
          <h1>{title}</h1>
          {description && (
            <p className="ls-cat-listing-hero-desc">{description}</p>
          )}
          <div className="ls-cat-listing-hero-count">{total.toLocaleString('da-DK')} varer</div>
        </div>
      </div>

      {/* Underkategorier — hver sin side (ikke fold-ud) */}
      {subTiles && subTiles.length > 0 && (
        <div className="ls-catgrid-full" style={{ marginTop: 24, marginBottom: 32 }}>
          {subTiles.map(s => (
            <CategoryTile key={s.slug} href={`${base}/${s.slug}${q}`} name={s.name} count={s.count} icon={catIcon(s.name) === '📦' ? catIcon(title) : catIcon(s.name)} />
          ))}
        </div>
      )}

      {/* Filter-panel */}
      <Suspense fallback={null}>
        <CategoryFilters
          brands={brands}
          minPrice={globalMin}
          maxPrice={globalMax}
          current={{ sort, brand, inStock, minPrice, maxPrice }}
        />
      </Suspense>

      {/* Produktgrid */}
      {mappedProducts.length > 0 ? (
        <div className="ls-prodgrid">
          {mappedProducts.map(p => <ProductCard key={p.id} product={p as any} />)}
        </div>
      ) : (
        <div className="ls-empty">
          <div className="ls-empty-icon">📦</div>
          <h3>Ingen produkter fundet</h3>
          <p>Prøv at fjerne filtrene, eller søg i hele kataloget.</p>
          <div className="ls-empty-actions">
            {(brand || inStock || minPrice || maxPrice) && (
              <Link href={base + q} className="ls-btn-primary">
                Fjern filtre
              </Link>
            )}
            <Link href="/soeg" className="ls-btn-ghost">
              Søg i kataloget →
            </Link>
          </div>
        </div>
      )}

      {/* Pagination */}
      {pages > 1 && (
        <div className="ls-pagination">
          {page > 1 && (
            <Link href={pageUrl(page - 1)}>←</Link>
          )}
          {(() => {
            const window = 2
            const nums: number[] = []
            for (let p = 1; p <= pages; p++) {
              if (p === 1 || p === pages || Math.abs(p - page) <= window) nums.push(p)
            }
            const result: React.ReactNode[] = []
            let prev = 0
            for (const p of nums) {
              if (prev && p - prev > 1) result.push(<span key={`gap-${p}`} className="ls-pagination-gap">…</span>)
              result.push(
                <Link
                  key={p}
                  href={pageUrl(p)}
                  className={page === p ? 'active' : ''}
                >
                  {p}
                </Link>
              )
              prev = p
            }
            return result
          })()}
          {page < pages && (
            <Link href={pageUrl(page + 1)}>→</Link>
          )}
        </div>
      )}

      <div style={{ height: 48 }} />
    </>
  )
}

export function CategoryNotFound() {
  return (
    <div className="ls-empty" style={{ paddingTop: 80 }}>
      <div className="ls-empty-icon">🔍</div>
      <h3>Kategori ikke fundet</h3>
      <p><Link href="/kategorier">← Alle kategorier</Link></p>
    </div>
  )
}
