-- Migration 076: Seldén leverandør
-- Seldén Mast — master/spiler, sejlbådstilbehør. Har prisfil (format afklares).
-- Credentials sættes via supabase/local/seldon_credentials.sql (gitignored).
INSERT INTO suppliers (name, data_format, sync_interval_hours, active, notes, field_mapping)
VALUES (
  'Seldén',
  'unknown',  -- opdateres når filformat er aftalt (CSV/XML/FTP/URL)
  24,
  false,      -- aktiveres når import er konfigureret
  'Seldén Mast — master, spilere, sejlbådstilbehør. Har prisfil. Format og adgang afklares.',
  '{"match_on":[{"supplier_field":"ean","supabase_field":"products.ean","confidence":"high"}]}'::jsonb
)
;
