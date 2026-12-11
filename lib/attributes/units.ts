// Enheder for tal-egenskaber (ren funktion). Hver enhed hører til én dimension og omregnes via dimensionens grundenhed.
// Vi gætter aldrig en enhed: et tal uden enhed bliver ikke omregnet.

export type Dimension = 'length' | 'weight' | 'volume' | 'power' | 'voltage' | 'charge' | 'current'
type UnitInfo = { dim: Dimension; factor: number; label: string }

// factor = antal grundenheder (mm, g, ml, W, V, Ah, A)
const UNITS: Record<string, UnitInfo> = {
  mm: { dim: 'length', factor: 1, label: 'mm' },
  cm: { dim: 'length', factor: 10, label: 'cm' },
  m: { dim: 'length', factor: 1000, label: 'm' },
  mtr: { dim: 'length', factor: 1000, label: 'm' },
  meter: { dim: 'length', factor: 1000, label: 'm' },
  in: { dim: 'length', factor: 25.4, label: '"' },
  inch: { dim: 'length', factor: 25.4, label: '"' },
  '"': { dim: 'length', factor: 25.4, label: '"' },
  "''": { dim: 'length', factor: 25.4, label: '"' },
  ft: { dim: 'length', factor: 304.8, label: 'ft' },
  g: { dim: 'weight', factor: 1, label: 'g' },
  gr: { dim: 'weight', factor: 1, label: 'g' },
  kg: { dim: 'weight', factor: 1000, label: 'kg' },
  lb: { dim: 'weight', factor: 453.592, label: 'lb' },
  lbs: { dim: 'weight', factor: 453.592, label: 'lb' },
  ml: { dim: 'volume', factor: 1, label: 'ml' },
  cl: { dim: 'volume', factor: 10, label: 'cl' },
  dl: { dim: 'volume', factor: 100, label: 'dl' },
  l: { dim: 'volume', factor: 1000, label: 'l' },
  ltr: { dim: 'volume', factor: 1000, label: 'l' },
  liter: { dim: 'volume', factor: 1000, label: 'l' },
  w: { dim: 'power', factor: 1, label: 'W' },
  kw: { dim: 'power', factor: 1000, label: 'kW' },
  v: { dim: 'voltage', factor: 1, label: 'V' },
  ah: { dim: 'charge', factor: 1, label: 'Ah' },
  mah: { dim: 'charge', factor: 0.001, label: 'mAh' },
  a: { dim: 'current', factor: 1, label: 'A' },
  ma: { dim: 'current', factor: 0.001, label: 'mA' },
}

export function unitInfo(unit: string | null | undefined): UnitInfo | null {
  if (!unit) return null
  return UNITS[unit.trim().toLowerCase().replace(/\.$/, '')] ?? null
}

// Alle skrivemåder for en dimension — til regex (længste først, så "mm" vinder over "m")
export function unitSpellings(dim: Dimension): string[] {
  return Object.entries(UNITS).filter(([, u]) => u.dim === dim).map(([k]) => k).sort((a, b) => b.length - a.length)
}

// Omregner value fra én enhed til en anden. null, hvis en af enhederne er ukendt eller dimensionerne er forskellige.
export function convertUnit(value: number, from: string, to: string): number | null {
  const f = unitInfo(from), t = unitInfo(to)
  if (!f || !t || f.dim !== t.dim || !Number.isFinite(value)) return null
  return Math.round(((value * f.factor) / t.factor) * 1e6) / 1e6   // 6 × 25,4 = 152,4 — ikke 152,39999…
}

// "2,5 mm" — dansk komma, højst 2 decimaler, enhedens faste stavemåde
export function formatNumber(n: number, unit: string | null): string {
  const r = Math.round(n * 100) / 100
  const s = r.toLocaleString('da-DK', { maximumFractionDigits: 2, useGrouping: false })
  const label = unit ? (unitInfo(unit)?.label ?? unit) : ''
  return label ? (label === '"' ? `${s}"` : `${s} ${label}`) : s
}

// Flere tal med samme enhed: "150 x 580 mm"
export function formatNumbers(nums: number[], unit: string | null): string {
  const last = formatNumber(nums[nums.length - 1], unit)
  return [...nums.slice(0, -1).map(n => formatNumber(n, null)), last].join(' x ')
}

export const parseNum = (s: string): number => Number(s.replace(',', '.'))
