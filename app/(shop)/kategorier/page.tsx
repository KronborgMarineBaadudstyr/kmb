import { CategoryGrid } from '../_category-grid'
import type { Metadata } from 'next'
import { getCategoryTree, gridCategories } from '@/lib/shop/categories'

export const metadata: Metadata = { title: 'Kategorier' }
export const dynamic = 'force-dynamic'

// Kun de overordnede kategorier (Sortiment → Kategorier, i deres rækkefølge).
// Underkategorierne foldes ud under knappen (og vises på kategoriens egen side).
export default async function CategoriesPage() {
  const categories = await getCategoryTree()

  return (
    <>
      <div className="ls-cat-hero">
        <div className="ls-cat-hero-content">
          <div className="ls-hero-kicker">
            <span className="ls-hero-kicker-dot" />
            Sortiment
          </div>
          <h1>Alle kategorier</h1>
          <p>{categories.length} kategorier</p>
        </div>
      </div>

      <CategoryGrid categories={gridCategories(categories)} />

      <div style={{ height: 48 }} />
    </>
  )
}
