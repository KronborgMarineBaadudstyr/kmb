/**
 * measures-from-text.ts — udleder mål og vægt fra en leverandørs varenavn/beskrivelse (ren funktion)
 *
 * Leverandørerne skriver mål på hver deres måde, og vi kan ikke stille krav til deres filer — så vi læser selv
 * målene ud og gemmer dem i vores format (cm og kg). Kun det, der står entydigt, bliver til produktets felter:
 *   - vægt med enhed ("1,65kg", "500 g")                         → weight (kg)
 *   - længde/bredde/højde med ord foran ("length 430mm", "højde 12 cm") → length/width/height (cm)
 *   - tre mål "L x B x H" ("182x140x110mm")                       → length, width, height (cm) i den rækkefølge
 * Alt andet gemmes kun som fundne mål (`measures`) — fx diameter ("ø190mm"), to mål ("175x470mm") eller ét mål
 * uden ord ("300 mm"), hvor vi ikke ved, hvilken led det er. Så kan admin se dem uden at vi gætter.
 *
 * Tal med dansk komma ("6,5mm") og punktum læses begge. Tommer skrives med to apostroffer eller " (6'' = 15,24 cm);
 * tre apostroffer (10''') er lampebrænderes "linier" og ikke et mål — springes over. Gevind/sokler (M5x16, E14,
 * PG11) og antal ("10 pcs.") er ikke mål.
 */

export type MeasureKind = 'weight' | 'length' | 'width' | 'height' | 'depth' | 'diameter' | 'size'
export type FoundMeasure = { kind: MeasureKind; cm?: number; kg?: number; text: string }
export type DerivedMeasures = {
  weight: number | null; length: number | null; width: number | null; height: number | null
  measures: FoundMeasure[]
}

const LEN_UNIT: Record<string, number> = { mm: 0.1, cm: 1, m: 100, '"': 2.54, "''": 2.54, in: 2.54, inch: 2.54 }
const WEIGHT_UNIT: Record<string, number> = { g: 0.001, gr: 0.001, kg: 1 }
const r2 = (n: number) => Math.round(n * 100) / 100
const r3 = (n: number) => Math.round(n * 1000) / 1000
const num = (s: string) => Number(s.replace(',', '.'))

const NUM = String.raw`(\d+(?:[.,]\d+)?)`
const LUNIT = String.raw`(mm|cm|m|''(?!')|"|inch|in)(?![a-zæøå'])`

const WORDS: Array<[MeasureKind, RegExp]> = [
  ['length', /(?<![\p{L}\d])(?:length|længde|lgd|l)\.?\s*[:=]?\s*$/iu],
  ['width',  /(?<![\p{L}\d])(?:width|bredde|b|w)\.?\s*[:=]?\s*$/iu],
  ['height', /(?<![\p{L}\d])(?:height|højde|h)\.?\s*[:=]?\s*$/iu],
  ['depth',  /(?<![\p{L}\d])(?:depth|dybde|d)\.?\s*[:=]?\s*$/iu],
]

function labelOf(word: string): MeasureKind | null {
  const w = word.toLowerCase()
  if (/diameter|ø/.test(w)) return 'diameter'
  if (/height|højde/.test(w)) return 'height'
  if (/width|bredde/.test(w)) return 'width'
  if (/length|længde/.test(w)) return 'length'
  if (/depth|dybde/.test(w)) return 'depth'
  return null
}

export function measuresFromText(text: string | null | undefined): DerivedMeasures {
  const out: DerivedMeasures = { weight: null, length: null, width: null, height: null, measures: [] }
  if (!text) return out
  const push = (kind: MeasureKind, cm: number, t: string) => {
    if (!(cm > 0)) return
    out.measures.push({ kind, cm, text: t })
    if (kind === 'length') out.length ??= cm
    if (kind === 'width')  out.width  ??= cm
    if (kind === 'height') out.height ??= cm
  }
  // Gevind, sokler og kabelforskruninger er ikke mål
  let s = ` ${text} `.replace(/\b(?:M\d+(?:[.,]\d+)?(?:\s*x\s*\d+(?:[.,]\d+)?)?|E\d{2}|G\d+(?:[.,]\d+)?|PG\d+)\b/gi, ' ')
  // Ledningstværsnit (2x2,5mm², 1,5 mm2) er et areal, ikke et mål
  s = s.replace(/(?:\d+\s*x\s*)?\d+(?:[.,]\d+)?\s*mm(?:²|2)(?![\d])/gi, ' ')
  // Lampelinier (10''') er ikke tommer
  s = s.replace(/\d+(?:[.,]\d+)?\s*'''/g, ' ')

  // fn returnerer false, hvis matchet ikke var et mål — så bliver teksten stående til de næste regler
  const take = (re: RegExp, fn: (m: RegExpExecArray) => boolean | void) => {
    let m: RegExpExecArray | null
    while ((m = re.exec(s))) {
      if (fn(m) === false) continue
      s = s.slice(0, m.index) + ' '.repeat(m[0].length) + s.slice(m.index + m[0].length); re.lastIndex = m.index + m[0].length
    }
  }
  const unit = (u: string | undefined) => (u ? LEN_UNIT[u.toLowerCase()] : undefined)

  // Vægt
  take(new RegExp(String.raw`${NUM}\s*(kg|gr|g)(?![a-zæøå])`, 'gi'), m => {
    const kg = r3(num(m[1]) * WEIGHT_UNIT[m[2].toLowerCase()])
    if (kg > 0) { out.measures.push({ kind: 'weight', kg, text: m[0].trim() }); out.weight ??= kg }
  })

  // Flere mål: (ø)A x B (x C) med enhed — fx "182x140x110mm", "ø50x240mm", "ø3,5 mm x 0,5 m" (hver sin enhed).
  // En forklaring i parentes bagefter bestemmer leddene: "117,7x82,6x87mm (height x top diameter x bottom diameter)".
  const U = String.raw`(mm|cm|m|''(?!')|"|inch|in)(?![a-zæøå'])`
  take(new RegExp(String.raw`(ø\s*)?${NUM}\s*(?:${U})?((?:\s*/\s*ø?\s*\d+(?:[.,]\d+)?)*)\s*[x×]\s*(ø\s*)?${NUM}\s*(?:${U})?(?:\s*[x×]\s*${NUM}\s*${U})?(\s*\([^)]*[x×][^)]*\))?`, 'gi'), m => {
    const [, diaA, nA, uA, slashes, diaB, nB, uB, nC, uC, expl] = m
    const last = unit(nC ? uC : uB)
    if (!last) return false                                // intet mål uden enhed ("ø185x55")
    const fB = unit(uB) ?? last, fA = unit(uA) ?? fB
    const vals = [r2(num(nA) * fA), r2(num(nB) * fB), ...(nC ? [r2(num(nC) * last)] : [])]
    const text = m[0].trim()
    const labels = expl ? expl.replace(/[()]/g, '').split(/\s*[x×]\s*/).map(w => labelOf(w)) : []
    if (!uA && !diaA && diaB && !nC) {                     // "4 x ø100mm" — antal × diameter, ikke et mål
      push('diameter', vals[1], text); return
    }
    if (labels.length === vals.length && labels.every(Boolean)) {
      vals.forEach((cm, i) => push(labels[i]!, cm, text))
    } else if (diaA || slashes) {                          // ø × højde/længde
      push('diameter', vals[0], text); vals.slice(1).forEach(cm => push(diaB ? 'diameter' : 'size', cm, text))
    } else if (vals.length === 3 && !diaB) {               // L × B × H (dansk/engelsk standardrækkefølge)
      push('length', vals[0], text); push('width', vals[1], text); push('height', vals[2], text)
    } else {
      push('size', vals[0], text); vals.slice(1).forEach(cm => push(diaB ? 'diameter' : 'size', cm, text))
    }
  })

  // Flere diametre med én enhed: "ø135/ø65mm"
  take(new RegExp(String.raw`ø\s*${NUM}((?:\s*/\s*ø?\s*\d+(?:[.,]\d+)?)+)\s*${U}`, 'gi'), m => {
    const f = unit(m[3])!
    for (const n of [m[1], ...m[2].split('/').map(x => x.replace(/[^\d.,]/g, '')).filter(Boolean)]) push('diameter', r2(num(n) * f), m[0].trim())
  })

  // Enkeltmål med enhed — evt. med ø eller et ord foran
  take(new RegExp(String.raw`(ø\s*)?${NUM}\s*${LUNIT}`, 'gi'), m => {
    const cm = r2(num(m[2]) * LEN_UNIT[m[3].toLowerCase()])
    if (!(cm > 0)) return
    const before = s.slice(Math.max(0, m.index - 14), m.index)
    const word = WORDS.find(([, re]) => re.test(before))?.[0]
    const kind: MeasureKind = m[1] ? 'diameter' : word ?? 'size'
    out.measures.push({ kind, cm, text: (word ? before.match(/\S+\s*$/)?.[0] ?? '' : '') + m[0].trim() })
    if (kind === 'length') out.length ??= cm
    if (kind === 'width')  out.width  ??= cm
    if (kind === 'height') out.height ??= cm
  })
  return out
}
