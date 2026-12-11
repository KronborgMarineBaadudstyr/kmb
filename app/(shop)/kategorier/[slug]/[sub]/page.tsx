import type { Metadata } from 'next'
import { findInTree, getCategoryTree } from '@/lib/shop/categories'
import { CategoryListing, CategoryNotFound, type ListingSearch } from '../../_listing'

export const dynamic = 'force-dynamic'

// /kategorier/<kategori>/<underkategori>: varer med både kategorien og underkategorien

export async function generateMetadata({ params }: { params: Promise<{ slug: string; sub: string }> }): Promise<Metadata> {
  const { slug, sub } = await params
  const hit = findInTree(await getCategoryTree(), slug, sub)
  return { title: hit.sub && hit.category ? `${hit.sub.name} — ${hit.category.name}` : 'Kategori' }
}

export default async function SubcategoryPage({ params, searchParams }: {
  params: Promise<{ slug: string; sub: string }>
  searchParams: Promise<ListingSearch>
}) {
  const [{ slug, sub }, sp, tree] = await Promise.all([params, searchParams, getCategoryTree()])
  const { category, sub: subcategory } = findInTree(tree, slug, sub)
  if (!category || !subcategory) return <CategoryNotFound />
  return (
    <CategoryListing
      title={subcategory.name} description={null} image={category.image_url} filter={[category.spellings, subcategory.spellings]}
      filterKeys={[`${category.name} > ${subcategory.name}`, category.name]}
      base={`/kategorier/${category.slug}/${subcategory.slug}`}
      parent={{ name: category.name, href: `/kategorier/${category.slug}` }} sp={sp}
    />
  )
}
