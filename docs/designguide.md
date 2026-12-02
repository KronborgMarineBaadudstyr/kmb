# Designguide — Kronborg Marine Bådudstyr (LoveSailing.dk)

Kilde: grafikerens `Kronborg_Marine_Designguide_v5.pdf` (ligger ved siden af denne fil).
Gælder **shoppen** (`app/(shop)`). Admin (`/admin`) bruger fortsat Tailwind og er ikke omfattet.

Levende udgave med shoppens rigtige komponenter: **`/designguide`** (kun for admins).
Alt er implementeret som tokens øverst i `app/(shop)/shop.css` — ret dér, ikke i de enkelte regler.

## 01 Farvepalette

Kun disse fire brandfarver:

| Rolle | Hex | Token | Bruges til |
|---|---|---|---|
| Primær / hvid | `#FFFFFF` | `--kmb-white` | Sidebaggrund, kort, knapper |
| Sekundær / off-white | `#FEFEFE` | `--kmb-offwhite` | Alternativ lys flade |
| Sektionsbaggrund / primær | `#1A2543` | `--kmb-navy` | Header, hero, sidefod, tekst, kanter, knap-hover |
| Sektionsbaggrund / sekundær | `#E7EBF1` | `--kmb-mist` | Lyse sektionsbånd, infobokse, tags |

Afledte toner (ikke i guiden, men nødvendige): `--ink-2` / `--ink-3` (navy-toner til sekundær tekst, kontrast ≥ 4,5:1 på hvid) og `--line` (mørkere mist til kanter på hvid).

**Statusfarver** (`--stock`, `--warn`, `--danger` + `-bg`) bruges kun til status — lager, advarsel, fejl. Aldrig som pynt, accent eller knapfarve. Den tidligere orange accentfarve er fjernet.

## 02 Typografi

- **H1 og H2:** Playfair Display, serif (`--serif`)
- **H3–H6 og al øvrig tekst:** Source Sans (Pro / 3), sans-serif (`--sans`)

| Element | Desktop | Tablet (≤ 1024 px) | Mobil (≤ 767 px) | Token |
|---|---|---|---|---|
| H1 – Hovedoverskrift | 48 | 40 | 32 | `--fs-h1` |
| H2 – Sektionsoverskrift | 36 | 32 | 28 | `--fs-h2` |
| H3 – Underoverskrift | 28 | 26 | 24 | `--fs-h3` |
| H4 – Mindre overskrift | 22 | 22 | 20 | `--fs-h4` |
| H5 – Lille overskrift | 18 | 18 | 18 | `--fs-h5` |
| H6 – Mindste overskrift | 16 | 16 | 16 | `--fs-h6` |
| Brødtekst | 16 | 16 | 16 | `--fs-body` |
| Lille tekst / hjælpetekst | 14 | 14 | 14 | `--fs-small` |
| Knaptekst | 16 | 16 | 16 | `--fs-btn` |

- Linjehøjde: brødtekst 1,55 (`--lh-body`), overskrifter 1,1–1,3 (`--lh-heading` = 1,2)
- Vægte: 400 normal, 600 semibold, 700 fed — ingen 500/800
- **Mindste tekst er 14 px.** Eneste undtagelser: etiketterne i mobilens bundmenu (12 px) og runde tællere (antal i kurven)
- Overskrifternes størrelse kommer fra `h1`–`h6`-elementerne (`@layer base` i `shop.css`). Vælg elementet efter betydning; skal en H2 være mindre i en smal boks (fx kurvens oversigt), sættes `font-size` til et mindre token — ikke et tal

## 03 Knapper

Én knaptype i hele shoppen:

| Tilstand | Baggrund | Tekst | Kant | Hjørner |
|---|---|---|---|---|
| Normal | hvid / lys | `#1A2543` | 1 px `#1A2543` | 0 px |
| Hover | `#1A2543` | `#FFFFFF` | 1 px `#1A2543` | 0 px |

- Padding 15 px top/bund · 26 px højre/venstre (`--btn-py` / `--btn-px`)
- Knaptekst 16 px, semibold, versaler (som "TILFØJ TIL KURV" i guiden)
- Klasser: `ls-btn` (ny kode) — de ældre `ls-btn-primary`, `ls-btn-ghost`, `ls-checkout-btn`, `ls-prodcard-btn`, `ls-save-cart-submit`, `ls-checkout-login-btn` deler de samme regler
- Fuld bredde: `ls-btn--block`. Bekræftet handling ("✓ Lagt i kurv"): klassen `is-done` / `toasted` viser hover-tilstanden
- På navy baggrund (`ls-on-dark` eller hero): hvid kant og tekst, hover = hvid baggrund med navy tekst
- Produktkortenes knap har mindre vandret padding (12 px / 10 px), så den kan være i et smalt kort på mobil

## Afledte regler (følger af guiden)

- **0 px hjørner overalt** — knapper, felter, kort, tags, bokse. Kun runde tællere er runde
- **Fladt udtryk:** ingen skygger eller "løft" ved hover på kort; hover = navy kant. Skygge kun på ting der svæver (toast)
- **Sektioner:** brug fuldbredde-bånd i stedet for afrundede kasser — `ls-section ls-section--mist` (sekundær) og `ls-section ls-section--navy ls-on-dark` (primær). Hero, kategori-hero og sidefod er navy bånd
- Formularfelter: hvid baggrund, 1 px kant (`--line`), navy kant ved fokus
- Links i brødtekst: navy med understregning

## Tjekliste til nye sider/komponenter i shoppen

1. Kun tokens (`var(--…)`) — ingen nye hex-farver, px-skriftstørrelser eller border-radius
2. H1/H2 er Playfair, alt andet Source Sans; ingen tekst under 14 px
3. Knapper bruger `ls-btn`
4. Tjek desktop, tablet og mobil (390 px) uden vandret scroll
5. Vis den nye komponent på `/designguide`, hvis den er genbrugelig
