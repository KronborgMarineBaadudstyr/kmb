import Link from 'next/link'
import type { Metadata } from 'next'
import { ProductCard } from '../../_product-card'
import { getLiveCampaign, campaignCards, KIND_LABEL } from '@/lib/shop/banners'
import { toCardShape } from '@/lib/shop/product-cards'

export const dynamic = 'force-dynamic'

type Props = { params: Promise<{ id: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const live = await getLiveCampaign((await params).id)
  return { title: live ? `${live.banner.name} | LoveSailing` : 'Kampagne | LoveSailing' }
}

const endDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('da-DK', { day: 'numeric', month: 'long', year: 'numeric' })

// Kampagnens side (linket fra forsidens banner): banner + kampagnens varer. Tilbud viser kun varer, der faktisk er på
// tilbud efter reglerne for prismarkedsføring; mængderabat og sæt står på produktsiden og trækkes i kurven.
export default async function CampaignPage({ params }: Props) {
  const live = await getLiveCampaign((await params).id)
  if (!live) {
    return (
      <div className="ls-empty" style={{ paddingTop: 80 }}>
        <div className="ls-empty-icon">🏷️</div>
        <h3>Kampagnen er slut</h3>
        <p>Den kampagne, du leder efter, kører ikke lige nu.</p>
        <div className="ls-empty-actions">
          <Link href="/" className="ls-btn-primary">Til forsiden</Link>
          <Link href="/kategorier" className="ls-btn-ghost">Se alle kategorier</Link>
        </div>
      </div>
    )
  }
  const { banner } = live
  const cards = (await campaignCards(live.campaign)).map(toCardShape)

  return (
    <>
      <nav className="ls-breadcrumb">
        <Link href="/">Hjem</Link>
        <span>/</span>
        <span style={{ color: 'var(--ink)' }}>{banner.name}</span>
      </nav>

      <div className={`ls-cat-listing-hero${banner.image ? ' ls-cat-listing-hero--image' : ''}`}
        style={banner.image ? { backgroundImage: `url(${JSON.stringify(banner.image)})` } : undefined}>
        <div className="ls-cat-listing-hero-content">
          <div className="ls-hero-kicker"><span className="ls-hero-kicker-dot" />{KIND_LABEL[banner.kind]}</div>
          <h1>{banner.name}</h1>
          {banner.text && <p className="ls-cat-listing-hero-desc">{banner.text}</p>}
          <div className="ls-cat-listing-hero-count">
            {cards.length.toLocaleString('da-DK')} {cards.length === 1 ? 'vare' : 'varer'}
            {banner.end_date ? ` · ${banner.kind === 'offer' ? 'Tilbud' : 'Gælder'} t.o.m. ${endDate(banner.end_date)}` : ''}
          </div>
        </div>
      </div>

      {cards.length > 0 ? (
        <div className="ls-prodgrid" style={{ marginTop: 32 }}>
          {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
          {cards.map(p => <ProductCard key={p.id} product={p as any} />)}
        </div>
      ) : (
        <div className="ls-empty">
          <div className="ls-empty-icon">📦</div>
          <h3>Ingen varer i kampagnen lige nu</h3>
          <p><Link href="/kategorier">Se alle kategorier →</Link></p>
        </div>
      )}
      <div style={{ height: 48 }} />
    </>
  )
}
