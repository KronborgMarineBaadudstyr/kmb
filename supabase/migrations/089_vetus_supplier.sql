-- Migration 089: Vetus leverandør
-- Vetus — motorer, hydraulik, el til motorbåde. Stort potentiale for dropship.
-- Credentials sættes via supabase/local/vetus_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Vetus',
  'unknown',  -- dropship; format og API afklares
  24,
  false,
  'Vetus (vetus.com) — motorer, hydraulik, eldrev, ventilation. Stort dropship-potentiale. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
