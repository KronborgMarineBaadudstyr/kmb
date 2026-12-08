import { ProductCard } from '../_product-card'
import { CategoryGrid } from '../_category-grid'

// Levende designguide (Kronborg Marine designguide v5) — viser tokens og shoppens rigtige komponenter.
// Bruges af /designguide (kun admins). Spec: docs/designguide.md. Ret tokens i app/(shop)/shop.css, ikke her.

const COLORS = [
  { name: 'Primær / hvid',             hex: '#FFFFFF', token: '--kmb-white',    use: 'Sidebaggrund, kort, knapper' },
  { name: 'Sekundær / off-white',      hex: '#FEFEFE', token: '--kmb-offwhite', use: 'Alternativ lys flade' },
  { name: 'Sektionsbaggrund / primær', hex: '#1A2543', token: '--kmb-navy',     use: 'Header, hero, sidefod, tekst, kanter, knap-hover' },
  { name: 'Sektionsbaggrund / sekundær', hex: '#E7EBF1', token: '--kmb-mist',   use: 'Lyse sektionsbånd, infobokse, linjer' },
]

const STATUS = [
  { name: 'På lager', token: '--stock' },
  { name: 'Advarsel', token: '--warn' },
  { name: 'Fejl',     token: '--danger' },
]

const TYPE: { tag: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6'; label: string; sizes: string; font: string }[] = [
  { tag: 'h1', label: 'H1 – Hovedoverskrift',  sizes: '48 / 40 / 32', font: 'Playfair Display' },
  { tag: 'h2', label: 'H2 – Sektionsoverskrift', sizes: '36 / 32 / 28', font: 'Playfair Display' },
  { tag: 'h3', label: 'H3 – Underoverskrift',  sizes: '28 / 26 / 24', font: 'Source Sans' },
  { tag: 'h4', label: 'H4 – Mindre overskrift', sizes: '22 / 22 / 20', font: 'Source Sans' },
  { tag: 'h5', label: 'H5 – Lille overskrift', sizes: '18', font: 'Source Sans' },
  { tag: 'h6', label: 'H6 – Mindste overskrift', sizes: '16', font: 'Source Sans' },
]

const SAMPLE = [
  { id: 'demo-1', name: 'Fender 15x58 cm hvid med tovholder', brand: 'Lalizas', sales_price: 249, categories: ['Fendere'] },
  { id: 'demo-2', name: 'Ankerkæde galvaniseret 10 mm', brand: 'Kong', sales_price: 89.95, categories: ['Ankergrej'] },
  { id: 'demo-3', name: 'Redningsvest 150N automatisk', brand: 'Baltic', sales_price: 1199, variant_count: 3, categories: ['Sikkerhed'] },
]

const label: React.CSSProperties = { fontSize: 'var(--fs-small)', color: 'var(--ink-3)', margin: '4px 0 0' }
const grid = (min: number): React.CSSProperties => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fill, minmax(${min}px, 1fr))`, gap: 16 })

export function DesignGuide() {
  return (
    <div style={{ paddingTop: 32 }}>
      <p className="ls-pdp-brand">Kronborg Marine Bådudstyr</p>
      <h1 style={{ margin: '4px 0 8px' }}>Designguide</h1>
      <p style={{ maxWidth: 680, color: 'var(--ink-2)', margin: 0 }}>
        Grafikerens designguide (v5) omsat til shoppens byggesten. Alt herunder er de rigtige klasser og komponenter,
        så siden viser præcis hvordan shoppen ser ud. Farver, skrift og knapper ændres ét sted: tokens i <code>shop.css</code>.
      </p>

      <h2 style={{ margin: '56px 0 20px' }}>01 Farvepalette</h2>
      <div style={grid(220)}>
        {COLORS.map(c => (
          <div key={c.hex}>
            <div style={{ height: 120, background: c.hex, border: '1px solid var(--line)' }} />
            <h6 style={{ margin: '10px 0 0' }}>{c.name}</h6>
            <p style={label}>{c.hex} · <code>var({c.token})</code></p>
            <p style={label}>{c.use}</p>
          </div>
        ))}
      </div>
      <p style={{ ...label, marginTop: 16 }}>
        Statusfarver bruges kun til status — aldrig som pynt eller knapfarve:{' '}
        {STATUS.map(s => <span key={s.token} style={{ color: `var(${s.token})`, fontWeight: 600, marginRight: 12 }}>■ {s.name}</span>)}
      </p>

      <h2 style={{ margin: '56px 0 20px' }}>02 Typografi</h2>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {TYPE.map(({ tag: Tag, label: l, sizes, font }) => (
          <div key={Tag} style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 24, rowGap: 2, alignItems: 'baseline', borderBottom: '1px solid var(--line-2)', paddingBottom: 12 }}>
            <Tag style={{ margin: 0 }}>{l}</Tag>
            <span style={{ fontSize: 'var(--fs-small)', color: 'var(--ink-3)' }}>{font} · {sizes} px</span>
          </div>
        ))}
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 24, rowGap: 2, alignItems: 'baseline' }}>
          <p style={{ margin: 0 }}>Brødtekst — Source Sans 16 px, linjehøjde 1,55. Vi har udstyret til sejl- og motorbåde fra de bedste brands, klar til afhentning i butikken eller levering.</p>
          <span style={{ fontSize: 'var(--fs-small)', color: 'var(--ink-3)' }}>16 px · vægt 400</span>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 24, rowGap: 2, alignItems: 'baseline' }}>
          <small style={{ color: 'var(--ink-3)' }}>Lille tekst / hjælpetekst — fx “Priserne er inkl. moms”.</small>
          <span style={{ fontSize: 'var(--fs-small)', color: 'var(--ink-3)' }}>14 px — mindste tekst</span>
        </div>
      </div>
      <p style={label}>Størrelser: desktop / tablet (≤ 1024 px) / mobil (≤ 767 px). Vægte: 400, 600, 700.</p>

      <h2 style={{ margin: '56px 0 20px' }}>03 Knapper</h2>
      <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <div><button className="ls-btn">Tilføj til kurv</button><p style={label}>Normal</p></div>
        <div><button className="ls-btn is-hover">Tilføj til kurv</button><p style={label}>Hover</p></div>
        <div><button className="ls-btn" disabled>Tilføj til kurv</button><p style={label}>Deaktiveret</p></div>
      </div>
      <p style={label}>Padding 15 / 26 px · 1 px kant · 0 px hjørner · 14 px fed, versaler, 1 px spatiering (som kronborgmarinebaadudstyr.dk). Én knaptype i hele shoppen.</p>
      <h6 style={{ margin: '28px 0 10px' }}>Sektionsoverskrift med knap</h6>
      <div className="ls-section-header" style={{ margin: 0 }}>
        <h2>Nyeste produkter</h2>
        <a className="ls-btn" href="#">Se alle</a>
      </div>
      <p style={label}>Playfair Display 14 px fed, versaler, 3 px spatiering — med “Se alle” som knap til højre.</p>
      <section className="ls-section ls-section--navy ls-on-dark" style={{ marginTop: 24, paddingBlock: 32 }}>
        <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'center' }}>
          <button className="ls-btn">Se alle kategorier</button>
          <button className="ls-btn is-hover">Søg i kataloget</button>
          <span style={{ fontSize: 'var(--fs-small)', opacity: .8 }}>På navy sektion: hvid kant og tekst — hover: hvid baggrund.</span>
        </div>
      </section>

      <h2 style={{ margin: '56px 0 20px' }}>Kategoriknapper</h2>
      <CategoryGrid categories={[
        { name: 'Fortøjning & ankring', href: '#', subs: [{ name: 'Fendere', href: '#', count: 84 }, { name: 'Fortøjningstov', href: '#', count: 61 }, { name: 'Ankre', href: '#', count: 23 }] },
        { name: 'Sikkerhed', href: '#', subs: [{ name: 'Redningsveste', href: '#', count: 42 }, { name: 'Nødraketter', href: '#', count: 9 }] },
        { name: 'Elektronik', href: '#', subs: [{ name: 'Plottere', href: '#', count: 12 }, { name: 'VHF', href: '#', count: 17 }] },
        { name: 'Komfort ombord', href: '#', subs: [] },
      ]} />
      <p style={label}>Knapper med navnet (<code>ls-catbtn</code>). Har kategorien underkategorier, viser en pil det, og et klik folder dem ud i et mist-panel under rækken (<code>_category-grid.tsx</code>) — rækkerne nedenunder skubbes ned. Esc eller “Luk” lukker. Uden underkategorier: almindeligt link.</p>

      <h2 style={{ margin: '56px 0 20px' }}>Sektioner</h2>
      <section className="ls-section ls-section--mist" style={{ paddingBlock: 32 }}>
        <h3 style={{ margin: '0 0 8px' }}>Sektionsbaggrund / sekundær</h3>
        <p style={{ margin: 0, color: 'var(--ink-2)' }}>Lyse bånd i fuld bredde (<code>ls-section ls-section--mist</code>) adskiller indhold uden skygger. Kort ligger hvide ovenpå.</p>
        <div className="ls-prodgrid" style={{ marginTop: 20 }}>
          {SAMPLE.map(p => <ProductCard key={p.id} product={p} />)}
        </div>
      </section>
      <section className="ls-section ls-section--navy ls-on-dark" style={{ paddingBlock: 32 }}>
        <h2 style={{ margin: '0 0 8px' }}>Sektionsbaggrund / primær</h2>
        <p style={{ margin: 0, opacity: .85 }}>Navy bånd (<code>ls-section ls-section--navy ls-on-dark</code>) til hero, fremhævede budskaber og sidefod.</p>
      </section>

      <h2 style={{ margin: '56px 0 20px' }}>Formularer og valg</h2>
      <div style={{ ...grid(260), alignItems: 'end' }}>
        <label className="ls-form-group"><span className="ls-label">E-mail</span><input className="ls-input" placeholder="navn@eksempel.dk" /></label>
        <div className="ls-varpicker-group">
          <span className="ls-varpicker-label">Størrelse <span className="ls-varpicker-chosen">M</span></span>
          <div className="ls-varpicker-chips">
            <button className="ls-varpicker-chip">S</button>
            <button className="ls-varpicker-chip active">M</button>
            <button className="ls-varpicker-chip">L</button>
            <button className="ls-varpicker-chip out">XL</button>
          </div>
        </div>
        <div className="ls-add-to-cart">
          <div className="ls-qty"><button>−</button><span>1</span><button>+</button></div>
          <button className="ls-btn-primary" style={{ flex: 1 }}>Tilføj til kurv</button>
        </div>
      </div>
      <div className="ls-boatprompt" style={{ marginTop: 24 }}>
        <div className="ls-boatprompt-body">
          <strong>Infoboks</strong>
          <p>Mist-baggrund med navy kant i venstre side — bruges til opfordringer og beskeder.</p>
        </div>
      </div>
    </div>
  )
}
