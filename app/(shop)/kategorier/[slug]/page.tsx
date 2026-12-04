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
        title={category.name} description={category.description} filter={[category.name]}
        base={`/kategorier/${category.slug}`} subTiles={category.subcategories.filter(s => s.count > 0)} sp={sp}
      />
    )
  }

  // Gamle links til en underkategori (/kategorier/redningsveste) → dens side under kategorien
  const hit = findSubAnywhere(tree, slug)
  if (hit) {
    const qs = new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === 'string')).toString()
    redirect(`/kategorier/${hit.category.slug}/${hit.sub.slug}${qs ? `?${qs}` : ''}`)
  }

  // Navne uden for vores træ (fx gamle leverandørkategorier på produkter) — vises stadig, men står ikke i oversigten
  const other = (await getCategoryCounts()).find(c => slugify(c.name) === slug)?.name
  if (!other) return <CategoryNotFound />
  return <CategoryListing title={other} description={null} filter={[other]} base={`/kategorier/${slug}`} sp={sp} />
}
