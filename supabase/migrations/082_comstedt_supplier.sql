-- Migration 082: Comstedt leverandør
-- Comstedt — format og sortiment afklares.
-- Credentials sættes via supabase/local/comstedt_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Comstedt',
  'unknown',
  24,
  false,
  'Comstedt (comstedt.dk). Format og sortiment afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
