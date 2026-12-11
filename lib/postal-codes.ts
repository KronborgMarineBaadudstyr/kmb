// Danske postnumre med midtpunkt — til postal_codes (migration 094). Ren funktion (testbar).
// Læser to formater:
//   • GeoNames-udtræk (DK.txt, tabulator, ingen overskrift): land, postnr, by, …, breddegrad (kol. 10), længdegrad (kol. 11)
//   • CSV/TSV/semikolon med overskrift: postnr/postal_code/nr, by/navn/place_name, lat/latitude, lng/lon/longitude
// Samme postnummer flere gange (fx flere byer) → gennemsnit af punkterne, første bynavn.

export type PostalCode = { code: string; name: string; lat: number; lng: number }

const inDk = (lat: number, lng: number) => lat >= 54 && lat <= 58.5 && lng >= 7.5 && lng <= 15.5

function split(line: string, sep: string): string[] {
  if (sep !== ',') return line.split(sep).map(c => c.trim())
  // CSV med citationstegn
  const out: string[] = []
  let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++ } else q = !q }
    else if (ch === ',' && !q) { out.push(cur.trim()); cur = '' }
    else cur += ch
  }
  out.push(cur.trim())
  return out
}

const num = (s: string | undefined) => {
  const v = parseFloat(String(s ?? '').replace(',', '.'))
  return Number.isFinite(v) ? v : NaN
}

export function parsePostalCodes(text: string): { rows: PostalCode[]; skipped: number } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim())
  if (!lines.length) return { rows: [], skipped: 0 }
  const first = lines[0]
  const sep = first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ',')
  const head = split(first, sep).map(h => h.toLowerCase().replace(/[^a-zæøå_]/g, ''))
  const find = (...names: string[]) => head.findIndex(h => names.includes(h))
  let ci = find('postal_code', 'postalcode', 'postnr', 'postnummer', 'nr', 'code', 'zip')
  let ni = find('place_name', 'placename', 'by', 'bynavn', 'navn', 'name', 'city')
  let lai = find('latitude', 'lat', 'breddegrad')
  let lni = find('longitude', 'lng', 'lon', 'laengdegrad', 'længdegrad')
  let body = lines.slice(1)
  if (ci < 0 || lai < 0 || lni < 0) {
    // Ingen overskrift: GeoNames-format
    ci = 1; ni = 2; lai = 9; lni = 10; body = lines
  }
  const acc = new Map<string, { name: string; lat: number; lng: number; n: number }>()
  let skipped = 0
  for (const line of body) {
    const c = split(line, sep)
    const code = (c[ci] ?? '').replace(/\s/g, '')
    const lat = num(c[lai]), lng = num(c[lni])
    if (!/^\d{4}$/.test(code) || !inDk(lat, lng)) { skipped++; continue }
    const a = acc.get(code)
    if (a) { a.lat += lat; a.lng += lng; a.n++ }
    else acc.set(code, { name: (ni >= 0 ? c[ni] : '') || code, lat, lng, n: 1 })
  }
  const rows = [...acc].map(([code, a]) => ({
    code, name: a.name.slice(0, 80),
    lat: Math.round(a.lat / a.n * 1e5) / 1e5, lng: Math.round(a.lng / a.n * 1e5) / 1e5,
  })).sort((x, y) => x.code.localeCompare(y.code))
  return { rows, skipped }
}

// Standardkilde: GeoNames' danske postnumre (CC BY 4.0) via datahub.io
export const DEFAULT_POSTAL_SOURCE = 'https://postal.datahub.io/dk/dk.csv'
