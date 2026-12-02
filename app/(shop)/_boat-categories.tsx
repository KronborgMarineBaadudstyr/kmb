import Link from 'next/link'
import { CategoryTile } from './_category-tile'
import { BOATS, getBoatCategories, type BoatSlug } from '@/lib/shop/boat-types'
import { catIcon } from './_category-icons'
import { BoatPrompt } from './_boat-prompt'
import { boatPromptContext } from '@/lib/shop/user-boat'

// Side for én bådtype: alle kategorier, der hører til sejlbåd eller motorbåd
export async function BoatCategoriesPage({ boat }: { boat: BoatSlug }) {
  const b = BOATS[boat]
  const otherSlug: BoatSlug = boat === 'sejlbaad' ? 'motorbaad' : 'sejlbaad'
  const [categories, ctx] = await Promise.all([getBoatCategories(boat), boatPromptContext()])

  return (
    <>
      <nav className="ls-breadcrumb">
        <Link href="/">Hjem</Link>
        <span>/</span>
        <span style={{ color: 'var(--ink)' }}>{b.label}</span>
      </nav>

      <div className="ls-cat-hero">
        <div className="ls-cat-hero-content">
          <div className="ls-hero-kicker">
            <span className="ls-hero-kicker-dot" />
            {b.icon} {b.label}
          </div>
          <h1>Udstyr til {b.label.toLowerCase()}en</h1>
          <p>{b.tagline} · {categories.length} kategorier</p>
        </div>
      </div>

      {/* Husker bådtypen og opfordrer til at gemme båden (navn + længde, kun e-mail kræves) */}
      <BoatPrompt kind={boat === 'sejlbaad' ? 'sail' : 'motor'} loggedIn={ctx.loggedIn} hasBoat={ctx.hasBoat} />

      <div className="ls-catgrid-full">
        {categories.map(c => (
          <CategoryTile key={c.slug} href={`/kategorier/${c.slug}?baad=${boat}`} name={c.name} description={c.description} count={c.count} image={c.image_url} icon={catIcon(c.name)} />
        ))}
      </div>

      <p style={{ marginTop: 24, fontSize: 14 }}>
        <Link href={`/${otherSlug}`}>{BOATS[otherSlug].icon} Se udstyr til {BOATS[otherSlug].label.toLowerCase()}</Link>
        {' · '}
        <Link href="/kategorier">Alle kategorier</Link>
      </p>
      <div style={{ height: 48 }} />
    </>
  )
}
