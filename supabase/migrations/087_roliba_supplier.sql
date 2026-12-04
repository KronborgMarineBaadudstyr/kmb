-- Migration 087: Roliba leverandør
-- Roliba — mindre leverandør (roliba.dk).
-- Credentials sættes via supabase/local/roliba_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Roliba',
  'unknown',
  24,
  false,
  'Roliba (roliba.dk) — mindre leverandør. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
