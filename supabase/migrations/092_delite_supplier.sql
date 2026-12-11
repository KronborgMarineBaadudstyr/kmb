-- Migration 092: Delite leverandør (lamper, barometre, ure, skibsklokker m.m. — delite.dk)
-- Delite sender en årlig forhandlerprisliste som Excel ("DKK dealer price list 2027.xlsx"): Varenr., navn,
-- Indkøbspris (ekskl. moms), Vejl. udsalgspris (inkl. moms) og Stregkode (EAN). Ingen lager, mål eller kategorier.
-- Importeres ved upload på Leverandører (/api/import/delite) — ingen automatisk kørsel.
-- Kan køres flere gange: opretter rækken, hvis den mangler, ellers opdateres opsætningen.
UPDATE suppliers
SET data_format = 'excel', sync_interval_hours = 8760, active = true,
    notes = 'Manuelt upload af Delites forhandlerprisliste (XLSX). Vejl. udsalgspris er inkl. moms, indkøbspris ekskl. moms.'
WHERE name = 'Delite';

INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
SELECT
  'Delite',
  'excel',
  8760, -- manuelt upload — ingen automatisk sync
  true,
  'Manuelt upload af Delites forhandlerprisliste (XLSX). Vejl. udsalgspris er inkl. moms, indkøbspris ekskl. moms.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM suppliers WHERE name = 'Delite');

-- Brands i Delites prisliste, så importen kan sætte brand pr. vare ud fra varenavnet (lib/extract-brand.ts).
-- Varer uden et af disse i navnet får intet brand (listen blander Delites egne varer med andre mærker).
INSERT INTO known_brands (name, aliases)
SELECT b.name, b.aliases
FROM (VALUES
  ('VION',          ARRAY[]::text[]),
  ('Altitude',      ARRAY[]::text[]),
  ('Barostar',      ARRAY[]::text[]),
  ('E.S. Sørensen', ARRAY['E.S.Sørensen', 'ES Sørensen', 'E.S. Sorensen'])
) AS b(name, aliases)
WHERE NOT EXISTS (SELECT 1 FROM known_brands k WHERE lower(k.name) = lower(b.name));
