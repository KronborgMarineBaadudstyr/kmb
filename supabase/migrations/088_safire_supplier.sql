-- Migration 088: Safire leverandør
-- Safire (campingagenten.dk) — friluft/camping-udstyr til brug på båd. Mindre leverandør.
-- Credentials sættes via supabase/local/safire_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Safire',
  'unknown',
  24,
  false,
  'Safire / Campingagenten (campingagenten.dk) — friluft og camping, relevant til båd. Mindre leverandør. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
