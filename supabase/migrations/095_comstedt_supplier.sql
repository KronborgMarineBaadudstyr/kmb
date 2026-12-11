-- Migration 095: Comstedt leverandør (Alliance Marine-gruppen)
-- Alliance Marine lægger én pipe-separeret CSV pr. datterselskab på en SFTP-server til os: /products/comstedt_products_*.csv
-- (fuld fil; produktdata og priser dagligt, lager hver halve time). "Public Price Ex VAT" er UDEN moms og ganges med 1,25
-- i importøren; "Net price Ex VAT" er indkøbsprisen. Importeres af /api/cron/sync-comstedt (nat) og
-- /api/cron/sync-comstedt-stock (lager, morgen og middag).
--
-- SFTP-login står IKKE her. Sæt det på rækken i Supabase SQL Editor (som Palby/Columbus/Kap-Horn) med værdierne fra
-- Alliance Marines "SFTP Access"-dokument:
--   UPDATE suppliers SET ftp_host = '<Host>', ftp_port = 22, ftp_user = '<Username>', ftp_password = '<Password>'
--   WHERE name = 'Comstedt';
-- Kan køres flere gange: opretter rækken, hvis den mangler, ellers opdateres opsætningen (login røres ikke).
UPDATE suppliers
SET data_format = 'ftp', sync_interval_hours = 24, active = true,
    notes = 'Alliance Marine partner-SFTP (comstedt_products_*.csv, pipe-separeret). Vejl. pris er ekskl. moms (×1,25 i importen), indkøbspris ekskl. moms.'
WHERE name = 'Comstedt';

INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
SELECT
  'Comstedt',
  'ftp',
  24,
  true,
  'Alliance Marine partner-SFTP (comstedt_products_*.csv, pipe-separeret). Vejl. pris er ekskl. moms (×1,25 i importen), indkøbspris ekskl. moms.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
WHERE NOT EXISTS (SELECT 1 FROM suppliers WHERE name = 'Comstedt');
