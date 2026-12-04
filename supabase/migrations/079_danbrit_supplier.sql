-- Migration 079: Danbrit leverandør
-- Danbrit Direct — bredt sortiment (tov, beslag, sikkerhed).
-- Credentials sættes via supabase/local/danbrit_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Danbrit',
  'unknown',  -- bør kunne lave en fil; format afklares
  24,
  false,
  'Danbrit Direct (danbritdirect.dk) — tov, beslag, sikkerhed. Bør kunne levere datafil. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
