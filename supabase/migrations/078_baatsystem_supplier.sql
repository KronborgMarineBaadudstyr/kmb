-- Migration 078: Båtsystem leverandør
-- Båtsystem Group — brede sortiment til både sejl- og motorbåd.
-- Credentials sættes via supabase/local/baatsystem_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Båtsystem',
  'unknown',  -- bør kunne lave en fil; format afklares
  24,
  false,
  'Båtsystem Group (boatsystemgroup.com) — bredt sortiment. Bør kunne levere datafil. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
