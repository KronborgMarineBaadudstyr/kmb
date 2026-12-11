import Link from 'next/link'
import { createServiceClient } from '@/lib/supabase/server'
import { ProductCard } from './_product-card'
import { BOATS, getBoatCategories, type BoatSlug } from '@/lib/shop/boat-types'
import { FREE_SHIPPING_THRESHOLD } from '@/lib/shop/shipping'
import { getCategoryTree, gridCategories } from '@/lib/shop/categories'
import { pickFrontpageBanner, KIND_LABEL, type Banner } from '@/lib/shop/banners'
import { CategoryGrid } from './_category-grid'
import { getBoatImages } from '@/lib/shop/boat-settings'
import { siteGateActive } from '@/lib/site-gate-server'

const TOP_CATEGORIES = 8   // kategoriknapper under "Hvilken båd har du?" (flest varer først)

export const dynamic = 'force-dynamic'

async function getHomeData() {
  const supabase = createServiceClient()

  // Total product count (all non-archived/rejected)
  const { count: totalCount } = await supabase
    .from('products')
    .select('id', { count: 'exact', head: true })
    .not('status', 'eq', 'archived')
    .not('status', 'eq', 'rejected')

  // Indgange: Sejlbåd / Motorbåd med antal kategorier
  const images = await getBoatImages()
  const boats = await Promise.all((Object.keys(BOATS) as BoatSlug[]).map(async slug => {
    const cats = await getBoatCategories(slug)
    return { slug, ...BOATS[slug], image: images[slug], categories: cats.length, top: cats.slice(0, 4).map(c => c.name) }
  }))

  // Newest products
  const { data: newest } = await supabase
    .from('products')
    .select('id, name, categories, sales_price, brand, product_images(url, is_primary)')
    .not('status', 'eq', 'archived')
    .not('status', 'eq', 'rejected')
    .order('created_at', { ascending: false })
    .limit(12)

  // Products with price (deals-ish)
  const { data: priced } = await supabase
    .from('products')
    .select('id, name, categories, sales_price, brand, product_images(url, is_primary)')
    .not('status', 'eq', 'archived')
    .not('status', 'eq', 'rejected')
    .not('sales_price', 'is', null)
    .order('sales_price', { ascending: true })
    .limit(12)

  const total = totalCount ?? 0

  const [tree, banner] = await Promise.all([getCategoryTree(), pickFrontpageBanner()])
  const topCategories = tree.filter(c => c.count > 0).sort((a, b) => b.count - a.count).slice(0, TOP_CATEGORIES)

  return { boats, newest: newest ?? [], priced: priced ?? [], total, topCategories, banner }
}

export default async function HomePage() {
  const { boats, newest, priced, total, topCategories, banner } = await getHomeData()
  const showDummy = !banner && await siteGateActive()

  return (
    <>
      {/* Hero */}
      <div className={`ls-hero${banner || showDummy ? ' ls-hero--split' : ''}`}>
        {/* Dekorativ geometri */}
        <div className="ls-hero-deco" aria-hidden="true">
          <div className="ls-hero-deco-circle ls-hero-deco-circle--1" />
          <div className="ls-hero-deco-circle ls-hero-deco-circle--2" />
          <div className="ls-hero-deco-stripe" />
        </div>

        <div className="ls-hero-content">
          <div className="ls-hero-kicker">
            <span className="ls-hero-kicker-dot" />
            Marine bådudstyr
          </div>
          <h1>Udrust din båd<br /><em>— til alle eventyr</em></h1>
          <p>
            {total.toLocaleString('da-DK')} produkter fra de bedste brands.
            Til sejl-, motor- og fritidsbåde.
          </p>
          <div className="ls-hero-actions">
            <Link href="/kategorier" className="ls-btn-primary">Se alle kategorier</Link>
            <Link href="/soeg" className="ls-btn-ghost">Søg i kataloget</Link>
          </div>
          <div className="ls-hero-usps">
            <span>✓ Gratis fragt fra {FREE_SHIPPING_THRESHOLD} kr</span>
            <span>✓ Hurtig levering</span>
            <span>✓ 14 dages fortrydelsesret</span>
          </div>
        </div>

        {/* Kampagne-banner til højre — én ad gangen, ny ved hver visning (Tilbud & kampagner → "Vis på forsiden").
            Før lancering (kodeord på shoppen) vises et eksempel, når ingen kampagne er sat på forsiden */}
        {banner ? <HeroBanner banner={banner} /> : showDummy && <DummyBanner />}
      </div>

      {/* Vælg bådtype — derunder kategorierne */}
      <div className="ls-section-header">
        <h2>Hvilken båd har du?</h2>
        <Link href="/kategorier" className="ls-btn">Alle kategorier</Link>
      </div>
      <div className="ls-boatgrid">
        {boats.map(b => (
          <Link key={b.slug} href={`/${b.slug}`} className={`ls-boattile ls-boattile--${b.slug}${b.image ? ' ls-boattile--image' : ''}`}
            style={b.image ? { backgroundImage: `url(${JSON.stringify(b.image)})` } : undefined}>
            {!b.image && <div className="ls-boattile-icon" aria-hidden="true">{b.icon}</div>}
            <div className="ls-boattile-body">
              <div className="ls-boattile-name">{b.label}</div>
              <div className="ls-boattile-tagline">{b.tagline}</div>
              {b.top.length > 0 && <div className="ls-boattile-cats">{b.top.join(' · ')}{b.categories > b.top.length ? ' …' : ''}</div>}
              <div className="ls-boattile-count">{b.categories} kategorier →</div>
            </div>
          </Link>
        ))}
      </div>

      {/* De største kategorier som knapper */}
      {topCategories.length > 0 && (
        <CategoryGrid categories={gridCategories(topCategories)} style={{ marginTop: 14 }} />
      )}

      {/* Newest */}
      {newest.length > 0 && (
        <section className="ls-section ls-section--mist" style={{ marginTop: 48 }}>
          <div className="ls-section-header">
            <h2>Nyeste produkter</h2>
            <Link href="/kategorier" className="ls-btn">Se alle</Link>
          </div>
          <div className="ls-rail">
            {newest.map(p => (
              <ProductCard key={p.id} product={p as any} />
            ))}
          </div>
        </section>
      )}

      {/* Priced / affordable */}
      {priced.length > 0 && (
        <>
          <div className="ls-section-header">
            <h2>Populære produkter</h2>
            <Link href="/soeg" className="ls-btn">Udforsk</Link>
          </div>
          <div className="ls-rail">
            {priced.map(p => (
              <ProductCard key={p.id} product={p as any} />
            ))}
          </div>
        </>
      )}

    </>
  )
}

const endDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('da-DK', { day: 'numeric', month: 'long' })

// Eksempel til at se layoutet før lancering — forsvinder af sig selv, når kodeordet slås fra (lib/site-gate.ts)
function DummyBanner() {
  return (
    <div className="ls-hero-banner ls-hero-banner--dummy" aria-label="Eksempel på kampagne-banner">
      <span className="ls-hero-banner-tag">Eksempel</span>
      <div className="ls-hero-kicker"><span className="ls-hero-kicker-dot" />Tilbud</div>
      <h2>Forårsklargøring</h2>
      <p>Bundmaling, polish og pleje til sæsonstart — sæt en kampagne på forsiden under Tilbud &amp; kampagner.</p>
      <div className="ls-hero-banner-end">Tilbud t.o.m. 30. april</div>
      <span className="ls-btn-primary">Se kampagnen</span>
    </div>
  )
}

function HeroBanner({ banner }: { banner: Banner }) {
  return (
    <Link href={banner.href} className={`ls-hero-banner${banner.image ? ' ls-hero-banner--image' : ''}`}
      style={banner.image ? { backgroundImage: `url(${JSON.stringify(banner.image)})` } : undefined}>
      <div className="ls-hero-kicker"><span className="ls-hero-kicker-dot" />{KIND_LABEL[banner.kind]}</div>
      <h2>{banner.name}</h2>
      {banner.text && <p>{banner.text}</p>}
      {banner.end_date && <div className="ls-hero-banner-end">{banner.kind === 'offer' ? 'Tilbud' : 'Gælder'} t.o.m. {endDate(banner.end_date)}</div>}
      <span className="ls-btn-primary">Se kampagnen</span>
    </Link>
  )
}
