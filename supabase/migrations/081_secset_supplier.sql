-- Migration 081: Sec-Set leverandør
-- Sec-Set — undersøger hvad de kan levere. Format og sortiment afklares.
-- Credentials sættes via supabase/local/secset_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Sec-Set',
  'unknown',
  24,
  false,
  'Sec-Set (sec-set.dk) — undersøger sortiment og datafeedmuligheder. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
