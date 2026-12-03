-- Migration 075: Kategorier lærer af admins valg
-- Produkter skal ligge i VORES kategoritræ (categories), aldrig i leverandørens egne kategorier.
-- Når admin vælger kategori på et kort i Saml ens varer, gemmes valget som en regel:
-- "leverandør X's kategori Y hører til vores kategori Z (+ underkategori)". Næste import/matching bruger reglen,
-- så varer fra samme leverandørkategori placeres rigtigt af sig selv.

CREATE TABLE IF NOT EXISTS supplier_category_map (
  supplier_id        uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  supplier_category  text NOT NULL,          -- leverandørens kategori-sti, fx "Ankring > Kæder"
  category           text NOT NULL,          -- vores kategori (categories.name)
  subcategory        text,                   -- vores underkategori (categories.subcategories[].name)
  times_used         int  NOT NULL DEFAULT 1,
  updated_by         text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (supplier_id, supplier_category)
);

-- Admins valg på kortet (bruges når produktet oprettes)
ALTER TABLE staging_match_groups
  ADD COLUMN IF NOT EXISTS category    text,
  ADD COLUMN IF NOT EXISTS subcategory text;

ALTER TABLE supplier_category_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supplier_category_map FROM anon, authenticated;
GRANT ALL ON supplier_category_map TO service_role;
