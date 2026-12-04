-- Migration 077: Pfeiffer Marine leverandør
-- Pfeiffer Marine — rorgear, beslag, dekoudstyr. Har prisliste.
-- Credentials sættes via supabase/local/pfeiffer_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Pfeiffer',
  'unknown',  -- opdateres når filformat er aftalt
  24,
  false,
  'Pfeiffer Marine (pfeiffer-marine.de) — rorgear, blokke, beslag, dekoudstyr. Har prisliste. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
