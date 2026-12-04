import { CategoryTile } from '../_category-tile'
import type { Metadata } from 'next'
import { getCategoryTree } from '@/lib/shop/categories'
import { catIcon } from '../_category-icons'

export const metadata: Metadata = { title: 'Kategorier' }
export const dynamic = 'force-dynamic'

// Kun de overordnede kategorier (Sortiment → Kategorier, i deres rækkefølge).
// Underkategorierne vises på kategoriens egen side.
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

      <div className="ls-catgrid-full">
        {categories.map(c => (
          <CategoryTile key={c.slug} href={`/kategorier/${c.slug}`} name={c.name} description={c.description} count={c.count} image={c.image_url} icon={catIcon(c.name)} />
        ))}
      </div>

      <div style={{ height: 48 }} />
    </>
  )
}
