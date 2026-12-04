-- Migration 080: Delite leverandør
-- Delite — udstyr til friluft og marine. Har prisliste.
-- Credentials sættes via supabase/local/delite_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Delite',
  'unknown',  -- har prisliste; format afklares
  24,
  false,
  'Delite (delite.dk) — friluft og marine udstyr. Har prisliste. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
