// Tests af den fælles egenskabsmotor. Kør: npm test
// Delite-navnene er rigtige linjer fra forhandlerprislisten 2027. De andre leverandørers eksempler er skrevet i
// deres stil (felter og navne, som deres filer har dem) — udvid med rigtige navne, når vi har filerne ved hånden.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractAttributes, measureFields, type AttributeInput } from './extract'
import { DEFAULT_ATTRIBUTE_DEFS as DEFS, findDef, normalizeDefs } from './defs'
import { convertUnit, formatNumber, formatNumbers } from './units'
import { splitVariantAttributes } from './variants'
import { mergeWithDefaults } from './load'
import { measuresFromText } from '../importers/measures-from-text'

// Egenskaberne som { navn: værdi } — let at læse i testene
const attrs = (input: AttributeInput | string) => Object.fromEntries(
  extractAttributes(typeof input === 'string' ? { name: input } : input, DEFS).map(a => [a.name, a.value]))

test('enheder: omregning og skrivemåde', () => {
  assert.equal(convertUnit(1, 'm', 'cm'), 100)
  assert.equal(convertUnit(6, '"', 'mm'), 152.4)
  assert.equal(convertUnit(500, 'g', 'kg'), 0.5)
  assert.equal(convertUnit(5, 'mm', 'kg'), null)          // forskellige dimensioner
  assert.equal(convertUnit(5, 'mm', 'furlong'), null)     // ukendt enhed
  assert.equal(formatNumber(2.5, 'mm'), '2,5 mm')
  assert.equal(formatNumber(1.656, 'kg'), '1,66 kg')
  assert.equal(formatNumber(2, '"'), '2"')
  assert.equal(formatNumbers([150, 580], 'mm'), '150 x 580 mm')
})

test('alias finder egenskaben', () => {
  assert.equal(findDef('Ø', DEFS)?.name, 'Diameter')
  assert.equal(findDef('colour', DEFS)?.name, 'Farve')
  assert.equal(findDef('NetWeight', DEFS)?.name, 'Vægt')
  assert.equal(findDef('Size:', DEFS)?.name, 'Størrelse')
  assert.equal(findDef('Fabrikat', DEFS), null)
})

// ── Delite (rigtige varenavne) ───────────────────────────────────────────────
test('Delite: diameter, materiale, farve og form fra navnet', () => {
  assert.deepEqual(attrs('Bulkhead lamp - round - brass - clear glass - ø215mm'),
    { Diameter: '215 mm', Farve: 'Transparent', Form: 'Rund', Materiale: 'Messing/Glas' })
  assert.deepEqual(attrs('Barometer - Mini - E.S.Sørensen - chromium plated brass - ø107mm'),
    { Diameter: '107 mm', Materiale: 'Messing' })
  assert.deepEqual(attrs('Clock - Clausen - polished stainless steel case/white dial'),
    { Farve: 'Hvid', Materiale: 'Rustfrit stål' })
  assert.deepEqual(attrs('Thermometer - pocket watch - wine red - French - Barostar'), { Farve: 'Bordeaux' })
})

test('Delite: L × B × H og mål med ord foran', () => {
  assert.deepEqual(attrs('Oval bulkhead lamp w. half shade - chromium plated brass - frosted glass - 210x150x120mm'),
    { Længde: '21 cm', Bredde: '15 cm', Højde: '12 cm', Form: 'Oval', Materiale: 'Messing/Glas' })
  assert.deepEqual(attrs('Eyelet - brass - ø6mm hole - length 26mm - 10 pcs.'),
    { Længde: '2,6 cm', Diameter: '6 mm', Materiale: 'Messing' })
  assert.deepEqual(attrs('Glass - for 0240 and 0244 - ø200mm - height 75mm'),
    { Højde: '7,5 cm', Diameter: '200 mm', Materiale: 'Glas' })
})

test('Delite: vægt, tommer og mål uden kendt led', () => {
  const bell = attrs("Ships bell w. nautical rope - 6'' - ø153mm - 1,65kg - made in India")
  assert.equal(bell['Vægt'], '1,65 kg')
  assert.equal(bell['Diameter'], '153 mm')
  assert.equal(attrs('Hurricane lamp - metal painted - Luciole - 300 mm')['Mål'], '300 mm')
  assert.equal(attrs('Board for two Zealand/Success instruments - Acacia wood - 150x280mm - made in India')['Mål'], '150 x 280 mm')
})

test('Delite: lampelinier, gevind/sokler og antal er ikke mål', () => {
  assert.deepEqual(attrs('Collar - 8\'\'\''), {})
  assert.deepEqual(attrs("Imitation burner 10''' mounted with E14 socket and cord"), {})
  // "4 x ø100mm" = fire instrumenter á 100 mm — ikke et mål på 4 mm
  assert.deepEqual(attrs('Weather station - 4 x ø100mm Clausen - brushed stainless steel case/black dial'),
    { Diameter: '100 mm', Farve: 'Sort', Materiale: 'Rustfrit stål' })
})

test('Delite: tal uden enhed gættes aldrig', () => {
  assert.deepEqual(attrs('Clock - Royal - ø180 - polished brass - arabic numerals'), { Materiale: 'Messing' })
  assert.deepEqual(attrs('Porthole - ø350/385/ø470 - chromium plated brass - one on stock!'), { Materiale: 'Messing' })
})

// ── Andre leverandører (eksempler i deres format) ────────────────────────────
test('Kap-Horn: Farve/Size fra feedet oversættes til vores stavemåde', () => {
  const a = extractAttributes({ name: 'Sejlerhandske', fields: [{ name: 'Farve', value: 'Navy' }, { name: 'Size', value: 'M' }] }, DEFS)
  assert.deepEqual(a.map(x => [x.name, x.value, x.source]), [['Farve', 'Marineblå', 'feed'], ['Størrelse', 'M', 'feed']])
})

test('Palby: "Variant" uden navn bevares som ukendt egenskab', () => {
  const [v] = extractAttributes({ name: 'Sejlerstøvle', fields: [{ name: 'Variant', value: '42' }] }, DEFS)
  assert.deepEqual(v, { name: 'Variant', value: '42', source: 'feed', raw: '42', known: false })
})

test('Engholm: details med Ø og brudstyrke', () => {
  assert.deepEqual(attrs({ name: 'Dyneema SK78 line', details: { 'Ø': '3 mm', Brudstyrke: '817 kg', Farve: 'Rød' } }),
    { Diameter: '3 mm', Brudstyrke: '817 kg', Farve: 'Rød', Materiale: 'Dyneema' })
})

test('Columbus: målkolonner med enhed omregnes — uden enhed gemmes teksten', () => {
  const a = extractAttributes({ name: 'Fender', fields: [
    { name: 'Length', value: 0.58, unit: 'm' }, { name: 'Width', value: '15' }, { name: 'NetWeight', value: '1.2', unit: 'kg' },
  ] }, DEFS)
  assert.deepEqual(a.map(x => [x.name, x.value, x.number ?? null]), [['Længde', '58 cm', 58], ['Bredde', '15', null], ['Vægt', '1,2 kg', 1.2]])
  assert.deepEqual(measureFields(a), { weight: 1.2, length: 58, width: null, height: null })
})

test('feedet vinder over navnet', () => {
  const a = extractAttributes({ name: 'Fender hvid', fields: [{ name: 'Color', value: 'Blue' }] }, DEFS)
  assert.deepEqual(a.map(x => [x.name, x.value, x.source]), [['Farve', 'Blå', 'feed']])
})

test('danske varenavne: el, volumen, gevind, størrelse', () => {
  assert.deepEqual(attrs('AGM batteri 12V 100Ah'), { Spænding: '12 V', Kapacitet: '100 Ah' })
  assert.deepEqual(attrs('LED navigationslys 12V 2W rød/grøn'), { Effekt: '2 W', Spænding: '12 V', Farve: 'Rød/Grøn' })
  assert.deepEqual(attrs('Dunk 20 ltr rød'), { Volumen: '20 l', Farve: 'Rød' })
  assert.deepEqual(attrs('Skrue A4 M8x40 rustfri'), { Gevind: 'M8', Materiale: 'Rustfrit stål' })
  assert.deepEqual(attrs('Sejlerjakke herre str. XL marineblå'), { Størrelse: 'XL', Farve: 'Marineblå' })
  assert.deepEqual(attrs('Rorpind forlænger 60 cm alu'), { Mål: '600 mm', Materiale: 'Aluminium' })
  assert.deepEqual(attrs('Brudstyrke 800 kg Dyneema line 6mm'), { Brudstyrke: '800 kg', Mål: '6 mm', Materiale: 'Dyneema' })
})

test('størrelse kun med "str." foran eller som sidste ord', () => {
  assert.equal(attrs('Sejlerbukser M')['Størrelse'], 'M')
  assert.equal(attrs('Bøjle til L-profil')['Størrelse'], undefined)
  assert.equal(attrs('Redningsvest 150N Large')['Størrelse'], 'L')
  // Delite: "small/medium/large" midt i navnet er ikke en størrelse
  assert.equal(attrs("Rubber tightening washer for medium size miner's lamp (height 170mm)")['Størrelse'], undefined)
  assert.equal(attrs('Board for one Royal/large porthole instrument - Acacia wood - 250x250mm - made in India')['Størrelse'], undefined)
})

test('ledningstværsnit er ikke et mål', () => {
  assert.equal(measuresFromText('Kabel 2x2,5mm² sort').measures.length, 0)
  assert.deepEqual(attrs('Kabel 1,5 mm2 rød 10m'), { Mål: '10000 mm', Farve: 'Rød' })
})

// ── Variant eller data ───────────────────────────────────────────────────────
const group = (...names: string[]) => names.map(name => extractAttributes({ name }, DEFS))

test('varianter: det der er forskelligt og kan være variant', () => {
  const s = splitVariantAttributes(group(
    'Bulkhead lamp - round - brass - clear glass - ø190mm',
    'Bulkhead lamp - round - brass - clear glass - ø215mm',
  ), DEFS)
  assert.deepEqual(s.variantNames, ['Diameter'])
  assert.deepEqual(s.shared, [{ name: 'Farve', value: 'Transparent' }, { name: 'Form', value: 'Rund' }, { name: 'Materiale', value: 'Messing/Glas' }])
  assert.deepEqual(s.perMember, [[{ name: 'Diameter', value: '190 mm' }], [{ name: 'Diameter', value: '215 mm' }]])
  assert.deepEqual(s.clashes, [])
})

test('varianter: materiale kan ikke være variant — det bliver data pr. vare', () => {
  const s = splitVariantAttributes(group(
    'Clock - Clausen - polished stainless steel case/white dial',
    'Clock - Clausen - brass case/white dial',
  ), DEFS)
  assert.deepEqual(s.variantNames, [])
  assert.deepEqual(s.shared, [{ name: 'Farve', value: 'Hvid' }])
  assert.deepEqual(s.memberData, [[{ name: 'Materiale', value: 'Rustfrit stål' }], [{ name: 'Materiale', value: 'Messing' }]])
  assert.deepEqual(s.clashes, [[0, 1]])          // intet at vælge imellem → admin skal se på dem
})

test('varianter: tal sammenlignes i samme enhed (1 m = 100 cm)', () => {
  const a = extractAttributes({ name: 'Tov', fields: [{ name: 'Længde', value: 1, unit: 'm' }] }, DEFS)
  const b = extractAttributes({ name: 'Tov', fields: [{ name: 'Length', value: 100, unit: 'cm' }] }, DEFS)
  const s = splitVariantAttributes([a, b], DEFS)
  assert.deepEqual(s.shared, [{ name: 'Længde', value: '100 cm' }])
  assert.deepEqual(s.variantNames, [])
})

test('varianter: størrelse og farve fra feed — og hvem mangler en værdi', () => {
  const kh = (farve: string, size?: string) => extractAttributes({ name: 'Sejlerjakke', fields: [
    { name: 'Farve', value: farve }, ...(size ? [{ name: 'Size', value: size }] : []),
  ] }, DEFS)
  const s = splitVariantAttributes([kh('Red', 'M'), kh('Red', 'L'), kh('Navy', 'M'), kh('Navy')], DEFS)
  assert.deepEqual(s.variantNames, ['Størrelse', 'Farve'])
  assert.deepEqual(s.perMember[2], [{ name: 'Størrelse', value: 'M' }, { name: 'Farve', value: 'Marineblå' }])
  assert.deepEqual(s.missing, [{ name: 'Størrelse', members: [3] }])
})

// ── Listen i databasen ───────────────────────────────────────────────────────
test('migration 093 har samme startliste som DEFAULT_ATTRIBUTE_DEFS', () => {
  const sql = readFileSync(join(__dirname, '../../supabase/migrations/093_attribute_engine.sql'), 'utf8')
  for (const d of DEFS) {
    const row = sql.split('\n').find(l => l.startsWith(`  ('${d.name}', '${d.kind}', `))
    assert.ok(row, `${d.name} mangler i migration 093`)
    assert.ok(row!.includes(`'${JSON.stringify(d.values).replace(/'/g, "''")}'::jsonb, ${d.can_be_variant}, ${d.filterable}, ${d.sort_order})`),
      `${d.name} er anderledes i migration 093`)
  }
})

test('før migration 093: butikkens egne rækker + startlistens regler', () => {
  const own = normalizeDefs([
    { name: 'Farve', values: [{ value: 'Rød', synonyms: [] }], sort_order: 2 },
    { name: 'Længde', unit: 'm', values: [], sort_order: 10 },
    { name: 'Model', values: [], sort_order: 10 },
  ])
  const m = mergeWithDefaults(own)
  assert.equal(m.find(d => d.name === 'Længde')?.unit, 'm')                  // butikkens enhed bevares
  assert.deepEqual(m.find(d => d.name === 'Farve')?.values, [{ value: 'Rød', synonyms: [] }])
  assert.ok(m.find(d => d.name === 'Farve')?.aliases.includes('colour'))
  assert.equal(m.find(d => d.name === 'Vægt')?.can_be_variant, false)
  assert.ok(m.some(d => d.name === 'Model'))
})
