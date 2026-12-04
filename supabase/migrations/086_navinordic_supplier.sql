-- Migration 086: NaviNordic leverandør
-- NaviNordic — navigation, elektronik. Mindre leverandør.
-- Credentials sættes via supabase/local/navinordic_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'NaviNordic',
  'unknown',
  24,
  false,
  'NaviNordic (navinordic.com) — navigation og elektronik. Mindre leverandør. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
