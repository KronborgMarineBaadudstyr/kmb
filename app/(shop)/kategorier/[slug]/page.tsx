import { redirect } from 'next/navigation'
import type { Metadata } from 'next'
import { findInTree, findSubAnywhere, getCategoryCounts, getCategoryTree, slugify } from '@/lib/shop/categories'
import { CategoryListing, CategoryNotFound, type ListingSearch } from '../_listing'

export const dynamic = 'force-dynamic'

// /kategorier/<kategori>: underkategorierne som fliser (hver sin side) + alle varer i kategorien

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const { category } = findInTree(await getCategoryTree(), slug)
  return { title: category?.name ?? 'Kategori' }
}

export default async function CategoryPage({ params, searchParams }: {
  params: Promise<{ slug: string }>
  searchParams: Promise<ListingSearch>
}) {
  const [{ slug }, sp, tree] = await Promise.all([params, searchParams, getCategoryTree()])
  const { category } = findInTree(tree, slug)

  if (category) {
    return (
      <CategoryListing
        title={category.name} description={category.description} image={category.image_url} filter={[category.spellings]} filterKeys={[category.name]}
        base={`/kategorier/${category.slug}`} subTiles={category.subcategories.filter(s => s.count > 0)} sp={sp}
      />
    )
  }

  // Gamle links til en underkategori (/kategorier/redningsveste) → dens side under kategorien
  const hit = findSubAnywhere(tree, slug)
  if (hit) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) for (const x of Array.isArray(v) ? v : v ? [v] : []) params.append(k, x)
    const qs = params.toString()
    redirect(`/kategorier/${hit.category.slug}/${hit.sub.slug}${qs ? `?${qs}` : ''}`)
  }

  // Navne uden for vores træ (fx gamle leverandørkategorier på produkter) — vises stadig, men står ikke i oversigten
  const other = (await getCategoryCounts()).find(c => slugify(c.name) === slug)?.name
  if (!other) return <CategoryNotFound />
  return <CategoryListing title={other} description={null} filter={[[other]]} filterKeys={[other]} base={`/kategorier/${slug}`} sp={sp} />
}
