// Leverandørens tilgængelighed: restordrer og forventet hjemkomst.
//
// Kilder (gemmes af importen på product_suppliers):
//   Engholm  — negativt lagertal = restordrekø (kunder der venter før os) → extra_data.backorder_qty
//   Columbus — InStockExpected                                     → in_stock_expected_date
//   Palby    — InStockConfirmed (bekræftet) / InStockBestGuess      → in_stock_expected_date (lagerfilen)
//   Kap-Horn — First-Free                                           → in_stock_expected_date (lagerfilen)
// Vises på Indkøb ved hver vare, når leverandøren ikke har nok på lager.

// Datoer i leverandørfilerne: 2026-01-15, 2026-01-15T00:00:00, 15-01-2026, 15.01.2026, 15/01/2026, 20260115.
// Pladsholdere (1900-01-01, 0001-01-01, 9999-…) og alt andet → null
export function parseSupplierDate(v: unknown): string | null {
  const s = String(v ?? '').trim()
  if (!s) return null
  let y: number, m: number, d: number
  let r: RegExpMatchArray | null
  if ((r = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/)))       [y, m, d] = [+r[1], +r[2], +r[3]]
  else if ((r = s.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})(?:[T ].*)?$/))) [y, m, d] = [+r[3], +r[2], +r[1]]
  else if ((r = s.match(/^(\d{4})(\d{2})(\d{2})$/)))                     [y, m, d] = [+r[1], +r[2], +r[3]]
  else return null
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  if (date.getUTCMonth() !== m - 1) return null    // fx 31-02
  return date.toISOString().slice(0, 10)
}

// Negativt lagertal = antal i restordre hos leverandøren (Engholm). 0/positivt/ugyldigt → null
export function backorderQty(v: unknown): number | null {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.'))
  if (!Number.isFinite(n) || n >= 0) return null
  const q = Math.ceil(-n)
  return q > 0 ? q : null
}

export type Availability = {
  level: 'ok' | 'short' | 'backorder' | 'unknown'
  text:  string          // kort tekst til tabellen
  hint?: string          // forklaring (title)
}

const fmtDate = (iso: string) =>
  new Date(iso + 'T12:00:00Z').toLocaleDateString('da-DK', { day: 'numeric', month: 'short', year: undefined, timeZone: 'UTC' })

// Hvad leverandøren kan levere af det, vi skal bestille. today = 'YYYY-MM-DD' (for testbarhed)
export function describeAvailability(o: {
  stock: number | null; backorder: number | null; expected: string | null; need: number; today: string
}): Availability {
  const expected = o.expected && o.expected >= o.today ? o.expected : null   // en dato i fortiden siger intet
  const when = expected ? `forventet ${fmtDate(expected)}` : null
  if (o.backorder && o.backorder > 0) {
    return {
      level: 'backorder',
      text: [`${o.backorder} i restordre`, when].filter(Boolean).join(' · '),
      hint: `Leverandøren har ${o.backorder} stk i restordre — andre kunder venter før os, så leveringstiden er længere end normalt.`
        + (when ? ` Varen er ${when}.` : ''),
    }
  }
  if (o.stock == null) return { level: 'unknown', text: when ?? '—', hint: 'Leverandøren oplyser ikke lager for varen' }
  if (o.stock >= o.need) return { level: 'ok', text: String(o.stock) }
  return {
    level: 'short',
    text: [String(o.stock), when].filter(Boolean).join(' · '),
    hint: o.stock === 0
      ? `Ikke på lager hos leverandøren${when ? ` — ${when}` : ''}`
      : `Leverandøren har kun ${o.stock} af ${o.need}${when ? ` — resten ${when}` : ''}`,
  }
}
