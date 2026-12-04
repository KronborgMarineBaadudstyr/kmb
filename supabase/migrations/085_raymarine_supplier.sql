-- Migration 085: Raymarine leverandør
-- Raymarine — elektronik, chartplotters, AIS, autopilot. Top 300 fil aftalt.
-- Credentials sættes via supabase/local/raymarine_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Raymarine',
  'unknown',  -- top 300 fil; format afklares
  24,
  false,
  'Raymarine (raymarine.com/da-dk) — chartplotters, AIS, autopilot, elektronik. Top 300 varer. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
