import Link from 'next/link'
import { ProductCard } from '../_product-card'
import type { ShopSubcategory } from '@/lib/shop/categories'
import { CategoryTile } from '../_category-tile'
import { catIcon } from '../_category-icons'
import { GET as getProducts } from '@/app/api/products/route'
import { BOATS, isBoatSlug } from '@/lib/shop/boat-types'
import {
  computeFacets, loadFacetProducts, loadFilterConfig, parseSelection, resolveFilterDefs, sortProducts, type SearchParams,
} from '@/lib/shop/facets'
import { FilterSidebar, SortSelect, ActiveFilters, MobileFilterButton } from './_filter-sidebar'

const PAGE_SIZE = 24

export type ListingSearch = SearchParams

type ApiProduct = { id: string; primary_image_url?: string | null } & Record<string, unknown>

// Kortdata for netop disse varer (samme handler som produktlisterne — pris, tilbud, outlet, billeder)
async function fetchCards(ids: string[]): Promise<ApiProduct[]> {
  if (ids.length === 0) return []
  const params = new URLSearchParams({ shop: '1', ids: ids.join(','), per_page: String(ids.length) })
  const res = await getProducts(new Request(`http://internal/api/products?${params.toString()}`))
  if (!res.ok) return []
  const byId = new Map(((await res.json()).data as ApiProduct[] ?? []).map(p => [p.id, p]))
  return ids.map(id => byId.get(id)).filter((p): p is ApiProduct => !!p)
}

// Produktliste for en kategori eller underkategori (/kategorier/<kategori> og /kategorier/<kategori>/<underkategori>).
// filter: alle navne skal stå i products.categories. filterKeys: hvor filtrene slås op i Sortiment → Søgefiltre
// (første med rækker vinder — underkategorien arver kategoriens). subTiles: underkategorierne som fliser over varerne.
export async function CategoryListing({ title, description, filter, filterKeys, base, parent, subTiles, sp }: {
  title: string
  description: string | null
  filter: string[][]          // grupper af stavemåder (kategori, evt. underkategori)
  filterKeys: string[]
  base: string                                   // fx /kategorier/sikkerhed
  parent?: { name: string; href: string }        // brødkrumme på en underkategori
  subTiles?: ShopSubcategory[]
  sp: ListingSearch
}) {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? ''
  const sort = one(sp.sort) || 'name_asc'
  const page = Math.max(1, parseInt(one(sp.page) || '1') || 1)
  const boatParam = one(sp.baad)
  const boat = isBoatSlug(boatParam) ? boatParam : null   // kom fra Sejlbåd / Motorbåd
  const q    = boat ? `?baad=${boat}` : ''

  const defs = resolveFilterDefs(await loadFilterConfig(), filterKeys)
  const { products: all, order } = await loadFacetProducts(filter, boat, defs)
  const selection = parseSelection(sp, defs)
  const { facets, matching } = computeFacets(all, defs, selection, order)

  const sorted = sortProducts(matching, sort)
  const total  = sorted.length
  const pages  = Math.ceil(total / PAGE_SIZE)
  const cards  = await fetchCards(sorted.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map(p => p.id))
  const mapped = cards.map(p => ({ ...p, product_images: p.primary_image_url ? [{ url: p.primary_image_url, is_primary: true }] : [] }))

  // Sidetal bevarer alle filtre
  function pageUrl(p: number) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) for (const x of Array.isArray(v) ? v : v ? [v] : []) if (k !== 'page') params.append(k, x)
    params.set('page', String(p))
    return `${base}?${params.toString()}`
  }
  const anyFilter = selection.brands.length > 0 || selection.min != null || selection.max != null || selection.inStock
    || Object.values(selection.attrs).some(v => v.length > 0)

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
          {description && <p className="ls-cat-listing-hero-desc">{description}</p>}
          <div className="ls-cat-listing-hero-count">{all.length.toLocaleString('da-DK')} varer</div>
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

      <div className="ls-catlayout">
        {/* Filtre i venstre side (på mobil bag knappen "Filtrér") */}
        <FilterSidebar facets={facets} selection={selection} />

        <div className="ls-catlayout-main">
          <div className="ls-cat-toolbar">
            <MobileFilterButton count={Object.values(selection.attrs).flat().length + selection.brands.length + (selection.inStock ? 1 : 0) + (selection.min != null || selection.max != null ? 1 : 0)} />
            <span className="ls-cat-toolbar-count">{total.toLocaleString('da-DK')} {total === 1 ? 'vare' : 'varer'}</span>
            <SortSelect sort={sort} />
          </div>
          <ActiveFilters facets={facets} selection={selection} />

          {mapped.length > 0 ? (
            <div className="ls-prodgrid">
              {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
              {mapped.map(p => <ProductCard key={p.id} product={p as any} />)}
            </div>
          ) : (
            <div className="ls-empty">
              <div className="ls-empty-icon">📦</div>
              <h3>Ingen produkter fundet</h3>
              <p>{anyFilter ? 'Ingen varer passer til alle de valgte filtre.' : 'Prøv at søge i hele kataloget.'}</p>
              <div className="ls-empty-actions">
                {anyFilter && <Link href={base + q} className="ls-btn-primary">Fjern filtre</Link>}
                <Link href="/soeg" className="ls-btn-ghost">Søg i kataloget →</Link>
              </div>
            </div>
          )}

          {pages > 1 && (
            <div className="ls-pagination">
              {page > 1 && <Link href={pageUrl(page - 1)}>←</Link>}
              {(() => {
                const nums: number[] = []
                for (let p = 1; p <= pages; p++) if (p === 1 || p === pages || Math.abs(p - page) <= 2) nums.push(p)
                const out: React.ReactNode[] = []
                let prev = 0
                for (const p of nums) {
                  if (prev && p - prev > 1) out.push(<span key={`gap-${p}`} className="ls-pagination-gap">…</span>)
                  out.push(<Link key={p} href={pageUrl(p)} className={page === p ? 'active' : ''}>{p}</Link>)
                  prev = p
                }
                return out
              })()}
              {page < pages && <Link href={pageUrl(page + 1)}>→</Link>}
            </div>
          )}
        </div>
      </div>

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
