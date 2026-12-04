-- Migration 083: Focus Nordic leverandør
-- Focus Nordic — mindre leverandør. Format og sortiment afklares.
-- Credentials sættes via supabase/local/focusnordic_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Focus Nordic',
  'unknown',
  24,
  false,
  'Focus Nordic (focusnordic.dk) — mindre leverandør. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
