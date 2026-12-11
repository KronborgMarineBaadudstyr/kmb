import Link from 'next/link'
import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { ProductCard } from '../../_product-card'
import { getCategoryTree, gridCategories } from '@/lib/shop/categories'
import { CategoryGrid } from '../../_category-grid'
import { getStoreBySlug, hoursLine } from '@/lib/shop/store-context'
import { storeAddress } from '@/lib/stores'
import { storeClearanceCards } from '@/lib/shop/store-offers'
import { toCardShape } from '@/lib/shop/product-cards'
import { FREE_SHIPPING_THRESHOLD } from '@/lib/shop/shipping'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ slug: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const store = await getStoreBySlug((await params).slug)
  return store
    ? { title: { absolute: `${store.name} by LoveSailing.dk` }, description: `${store.name} — bådudstyr${store.city ? ` i ${store.city}` : ''}. Hent i butikken eller få det sendt.` }
    : { title: 'Butik' }
}

// Butikkens forside (kronborg.lovesailing.dk → /butik/kronborg, se middleware.ts). Butikkens oplysninger,
// butikkens egne restsalgstilbud (kun her og i butikkens udgave af shoppen) og LoveSailings kategorier.
export default async function StorePage({ params }: Props) {
  const { slug } = await params
  if (slug === 'forlad') redirect('/')          // middleware har fjernet butiks-cookien
  const store = await getStoreBySlug(slug)
  if (!store) notFound()

  const [cards, tree] = await Promise.all([storeClearanceCards(store.id), getCategoryTree()])
  const top = tree.filter(c => c.count > 0).sort((a, b) => b.count - a.count).slice(0, 8)
  const address = storeAddress(store)
  const hours = Object.entries(store.opening_hours ?? {})
  const maps = address ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${store.name}, ${address}`)}` : null

  return (
    <>
      <div className="ls-hero ls-hero--split">
        <div className="ls-hero-deco" aria-hidden="true">
          <div className="ls-hero-deco-circle ls-hero-deco-circle--1" />
          <div className="ls-hero-deco-circle ls-hero-deco-circle--2" />
          <div className="ls-hero-deco-stripe" />
        </div>
        <div className="ls-hero-content">
          <div className="ls-hero-kicker"><span className="ls-hero-kicker-dot" />by LoveSailing.dk</div>
          <h1>{store.name}</h1>
          <p>
            Bådudstyr{store.city ? ` i ${store.city}` : ''}. Handl her, og hent i butikken
            {store.ships_enabled ? ' — eller få det sendt' : ''}.
          </p>
          <div className="ls-hero-actions">
            {cards.length > 0 && <a href="#restsalg" className="ls-btn-primary">Se restsalg</a>}
            <Link href="/kategorier" className={cards.length ? 'ls-btn-ghost' : 'ls-btn-primary'}>Se alle kategorier</Link>
          </div>
          <div className="ls-hero-usps">
            {store.pickup_enabled && <span>✓ Gratis afhentning i butikken</span>}
            {store.ships_enabled && <span>✓ Gratis fragt fra {FREE_SHIPPING_THRESHOLD} kr</span>}
            <span>✓ 14 dages fortrydelsesret</span>
          </div>
        </div>

        <div className="ls-hero-banner ls-store-card">
          <div className="ls-hero-kicker"><span className="ls-hero-kicker-dot" />Butikken</div>
          {address && <p>{address}</p>}
          {(store.phone || store.email) && (
            <p>
              {store.phone && <>Tlf. <a href={`tel:${store.phone.replace(/\s/g, '')}`}>{store.phone}</a></>}
              {store.phone && store.email && <br />}
              {store.email && <a href={`mailto:${store.email}`}>{store.email}</a>}
            </p>
          )}
          {hours.length > 0 && (
            <dl className="ls-store-hours">
              {hours.map(([k, v]) => (<div key={k}><dt>{k}</dt><dd>{v}</dd></div>))}
            </dl>
          )}
          {maps && <a href={maps} target="_blank" rel="noopener" className="ls-btn-primary">Find vej</a>}
        </div>
      </div>

      <section id="restsalg" className="ls-section ls-section--mist" style={{ marginTop: 48 }}>
        <div className="ls-section-header">
          <h2>Restsalg i butikken</h2>
        </div>
        {cards.length > 0 ? (
          <>
            <p className="ls-store-note">Nedsatte varer fra butikkens eget lager — så længe lager haves. Priserne gælder kun her, ved afhentning i eller levering fra {store.name}.</p>
            <div className="ls-prodgrid">
              {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
              {cards.map(p => <ProductCard key={p.id} product={toCardShape(p) as any} />)}
            </div>
          </>
        ) : (
          <p className="ls-store-note">Butikken har ingen restsalg lige nu. Kig forbi igen — eller find alt i kategorierne.</p>
        )}
      </section>

      {top.length > 0 && (
        <>
          <div className="ls-section-header">
            <h2>Alt bådudstyr</h2>
            <Link href="/kategorier" className="ls-btn">Alle kategorier</Link>
          </div>
          <CategoryGrid categories={gridCategories(top)} />
        </>
      )}
      <div style={{ height: 48 }} />
    </>
  )
}
