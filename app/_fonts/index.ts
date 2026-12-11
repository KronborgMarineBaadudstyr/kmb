import localFont from 'next/font/local'

// Shoppens skrifttyper (designguiden), lagt i repoet i stedet for next/font/google: Google Fonts hentes under hver
// bygning, og når Google svarer uventet, fejler hele udrulningen ("An error occurred in `next/font`" — sket 11. dec.).
// Variable fonte fra Fontsource (SIL Open Font License, se LICENSE-filerne), latin-delmængde (inkl. æøå).

export const sourceSans = localFont({
  src: [{ path: './source-sans-3-latin-wght-normal.woff2', weight: '200 900', style: 'normal' }],
  variable: '--font-sans',
  display: 'swap',
})

export const playfair = localFont({
  src: [
    { path: './playfair-display-latin-wght-normal.woff2', weight: '400 900', style: 'normal' },
    { path: './playfair-display-latin-wght-italic.woff2', weight: '400 900', style: 'italic' },
  ],
  variable: '--font-serif',
  display: 'swap',
})
