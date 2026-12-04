-- Migration 084: Garmin leverandør
-- Garmin — GPS, elektronik, navigation. Bør kunne hjælpe med fil.
-- Credentials sættes via supabase/local/garmin_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Garmin',
  'unknown',  -- bør kunne levere datafil; format afklares
  24,
  false,
  'Garmin (garmin.com/da-DK) — GPS, elektronik, navigation. Bør kunne levere datafil. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
