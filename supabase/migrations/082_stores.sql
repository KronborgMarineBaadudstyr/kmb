-- Migration 082: Fysiske butikker + lager pr. butik
--
-- stores       : butikkerne. Præcis én er hovedlager (is_main) — LoveSailing.dk's eget lager,
--                som ordrer går til, når ingen lokal butik dækker kunden. Første butik er
--                Kronborg Marine Bådudstyr.
-- store_stock  : beholdning + reserveret pr. butik og vare (variant_id NULL = produktet selv).
--
-- products.own_stock_quantity/own_stock_reserved (og samme på product_variants) bliver
-- TOTALER over alle butikker og holdes opdateret af triggere:
--   * ændres store_stock → totalerne genberegnes
--   * skriver gammel kode direkte i totalerne → forskellen lægges på hovedlageret
-- Så al eksisterende kode virker uændret (som hovedlager), mens kode der kender butikker
-- skriver i store_stock (fx via store_stock_adjust()).

CREATE TABLE IF NOT EXISTS stores (
  id                         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name                       text        NOT NULL,
  slug                       text        NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]+$'),
  is_main                    boolean     NOT NULL DEFAULT false,
  active                     boolean     NOT NULL DEFAULT true,
  -- adresse og placering (lat/lng bruges til afstand; uden koordinater er butikken ikke kandidat)
  address                    text,
  postal_code                text,
  city                       text,
  lat                        double precision,
  lng                        double precision,
  radius_km                  numeric     NOT NULL DEFAULT 75 CHECK (radius_km >= 0),
  phone                      text,
  email                      text,
  opening_hours              jsonb       NOT NULL DEFAULT '{}'::jsonb,
  pickup_enabled             boolean     NOT NULL DEFAULT true,
  ships_enabled              boolean     NOT NULL DEFAULT true,
  -- selskab (hvis butikken bliver selvstændig sælger)
  company_name               text,
  cvr                        text,
  -- indtjening for LoveSailing (alt kan stå på 0; ekskl. moms). Fastfryses på ordren.
  commission_pct_ship        numeric     NOT NULL DEFAULT 0 CHECK (commission_pct_ship   BETWEEN 0 AND 100),
  commission_pct_pickup      numeric     NOT NULL DEFAULT 0 CHECK (commission_pct_pickup BETWEEN 0 AND 100),
  commission_fixed_per_order numeric     NOT NULL DEFAULT 0 CHECK (commission_fixed_per_order >= 0),
  commission_fixed_monthly   numeric     NOT NULL DEFAULT 0 CHECK (commission_fixed_monthly >= 0),
  sort_order                 int         NOT NULL DEFAULT 0,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS stores_one_main ON stores (is_main) WHERE is_main;
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stores FROM anon, authenticated;

INSERT INTO stores (name, slug, is_main, sort_order)
SELECT 'Kronborg Marine Bådudstyr', 'kronborg', true, 0
WHERE NOT EXISTS (SELECT 1 FROM stores WHERE is_main);

CREATE TABLE IF NOT EXISTS store_stock (
  store_id    uuid        NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
  product_id  uuid        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id  uuid        REFERENCES product_variants(id) ON DELETE CASCADE,
  quantity    int         NOT NULL DEFAULT 0,
  reserved    int         NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT store_stock_key UNIQUE NULLS NOT DISTINCT (store_id, product_id, variant_id)
);
CREATE INDEX IF NOT EXISTS store_stock_product_idx ON store_stock (product_id);
CREATE INDEX IF NOT EXISTS store_stock_variant_idx ON store_stock (variant_id) WHERE variant_id IS NOT NULL;
ALTER TABLE store_stock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON store_stock FROM anon, authenticated;

-- Butik på lagerlog, lagerbestillinger og kunder
ALTER TABLE stock_adjustments ADD COLUMN IF NOT EXISTS store_id uuid REFERENCES stores(id) ON DELETE SET NULL;
ALTER TABLE stock_requests    ADD COLUMN IF NOT EXISTS store_id uuid REFERENCES stores(id) ON DELETE SET NULL;
ALTER TABLE shop_users        ADD COLUMN IF NOT EXISTS primary_store_id uuid REFERENCES stores(id) ON DELETE SET NULL;
UPDATE stock_adjustments SET store_id = (SELECT id FROM stores WHERE is_main) WHERE store_id IS NULL;
UPDATE stock_requests    SET store_id = (SELECT id FROM stores WHERE is_main) WHERE store_id IS NULL;

-- ── Triggere ──────────────────────────────────────────────────────────────────

-- store_stock ændret → genberegn totalerne på produkt/variant
CREATE OR REPLACE FUNCTION store_stock_sync_totals() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r record;
BEGIN
  IF current_setting('kmb.stock_from_total', true) = '1' THEN RETURN NULL; END IF;
  PERFORM set_config('kmb.stock_from_store', '1', true);
  FOR r IN
    SELECT DISTINCT k.product_id, k.variant_id FROM (
      SELECT NEW.product_id, NEW.variant_id WHERE TG_OP <> 'DELETE'
      UNION ALL
      SELECT OLD.product_id, OLD.variant_id WHERE TG_OP <> 'INSERT'
    ) k(product_id, variant_id)
  LOOP
    IF r.variant_id IS NULL THEN
      UPDATE products p SET
        own_stock_quantity = s.q, own_stock_reserved = s.r, updated_at = now()
      FROM (SELECT coalesce(sum(quantity), 0)::int q, coalesce(sum(reserved), 0)::int r
              FROM store_stock WHERE product_id = r.product_id AND variant_id IS NULL) s
      WHERE p.id = r.product_id;
    ELSE
      UPDATE product_variants v SET
        own_stock_quantity = s.q, own_stock_reserved = s.r
      FROM (SELECT coalesce(sum(quantity), 0)::int q, coalesce(sum(reserved), 0)::int r
              FROM store_stock WHERE variant_id = r.variant_id) s
      WHERE v.id = r.variant_id;
    END IF;
  END LOOP;
  PERFORM set_config('kmb.stock_from_store', '', true);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS store_stock_sync_totals ON store_stock;
CREATE TRIGGER store_stock_sync_totals AFTER INSERT OR UPDATE OR DELETE ON store_stock
  FOR EACH ROW EXECUTE FUNCTION store_stock_sync_totals();

-- Gammel kode skriver i totalerne → læg forskellen på hovedlageret og sæt totalen = summen
CREATE OR REPLACE FUNCTION stock_total_to_main() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_main uuid;
  v_pid  uuid;
  v_vid  uuid;
  dq     int;
  dr     int;
BEGIN
  IF current_setting('kmb.stock_from_store', true) = '1' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    dq := coalesce(NEW.own_stock_quantity, 0); dr := coalesce(NEW.own_stock_reserved, 0);
  ELSE
    dq := coalesce(NEW.own_stock_quantity, 0) - coalesce(OLD.own_stock_quantity, 0);
    dr := coalesce(NEW.own_stock_reserved, 0) - coalesce(OLD.own_stock_reserved, 0);
  END IF;
  IF dq = 0 AND dr = 0 THEN RETURN NEW; END IF;
  SELECT id INTO v_main FROM stores WHERE is_main;
  IF v_main IS NULL THEN RETURN NEW; END IF;

  IF TG_TABLE_NAME = 'product_variants' THEN v_pid := NEW.product_id; v_vid := NEW.id;
  ELSE v_pid := NEW.id; v_vid := NULL; END IF;

  PERFORM set_config('kmb.stock_from_total', '1', true);
  INSERT INTO store_stock AS s (store_id, product_id, variant_id, quantity, reserved)
    VALUES (v_main, v_pid, v_vid, greatest(dq, 0), greatest(dr, 0))
  ON CONFLICT ON CONSTRAINT store_stock_key DO UPDATE SET
    quantity   = greatest(s.quantity + dq, 0),
    reserved   = greatest(s.reserved + dr, 0),
    updated_at = now();
  PERFORM set_config('kmb.stock_from_total', '', true);

  IF TG_OP = 'UPDATE' THEN   -- totalen = summen over butikker (så den aldrig kommer ud af trit)
    SELECT coalesce(sum(quantity), 0), coalesce(sum(reserved), 0)
      INTO NEW.own_stock_quantity, NEW.own_stock_reserved
      FROM store_stock WHERE product_id = v_pid AND variant_id IS NOT DISTINCT FROM v_vid;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS products_stock_to_main ON products;
CREATE TRIGGER products_stock_to_main BEFORE UPDATE OF own_stock_quantity, own_stock_reserved ON products
  FOR EACH ROW EXECUTE FUNCTION stock_total_to_main();
DROP TRIGGER IF EXISTS products_stock_to_main_ins ON products;
CREATE TRIGGER products_stock_to_main_ins AFTER INSERT ON products
  FOR EACH ROW EXECUTE FUNCTION stock_total_to_main();
DROP TRIGGER IF EXISTS variants_stock_to_main ON product_variants;
CREATE TRIGGER variants_stock_to_main BEFORE UPDATE OF own_stock_quantity, own_stock_reserved ON product_variants
  FOR EACH ROW EXECUTE FUNCTION stock_total_to_main();
DROP TRIGGER IF EXISTS variants_stock_to_main_ins ON product_variants;
CREATE TRIGGER variants_stock_to_main_ins AFTER INSERT ON product_variants
  FOR EACH ROW EXECUTE FUNCTION stock_total_to_main();

-- ── Flyt nuværende eget lager til hovedlageret (Kronborg) ─────────────────────
SELECT set_config('kmb.stock_from_total', '1', false);
INSERT INTO store_stock (store_id, product_id, variant_id, quantity, reserved)
SELECT (SELECT id FROM stores WHERE is_main), id, NULL, own_stock_quantity, greatest(own_stock_reserved, 0)
  FROM products WHERE own_stock_quantity <> 0 OR own_stock_reserved <> 0
ON CONFLICT ON CONSTRAINT store_stock_key DO NOTHING;
INSERT INTO store_stock (store_id, product_id, variant_id, quantity, reserved)
SELECT (SELECT id FROM stores WHERE is_main), product_id, id, own_stock_quantity, greatest(own_stock_reserved, 0)
  FROM product_variants WHERE own_stock_quantity <> 0 OR own_stock_reserved <> 0
ON CONFLICT ON CONSTRAINT store_stock_key DO NOTHING;
SELECT set_config('kmb.stock_from_total', '', false);

-- ── Justér lager i én butik (bruges af admin, modtagelse, returer) ────────────
-- Lægger delta på butikkens beholdning/reservation (aldrig under 0), logger i stock_adjustments
-- og returnerer den nye værdi.
CREATE OR REPLACE FUNCTION store_stock_adjust(
  p_store uuid, p_product uuid, p_variant uuid, p_field text, p_delta int,
  p_reason text, p_note text DEFAULT NULL, p_actor text DEFAULT NULL
) RETURNS int LANGUAGE plpgsql AS $$
DECLARE v_new int;
BEGIN
  IF p_field NOT IN ('own_stock_quantity', 'own_stock_reserved') THEN
    RAISE EXCEPTION 'Ukendt felt %', p_field;
  END IF;
  INSERT INTO store_stock AS s (store_id, product_id, variant_id, quantity, reserved)
    VALUES (p_store, p_product, p_variant,
            CASE WHEN p_field = 'own_stock_quantity' THEN greatest(p_delta, 0) ELSE 0 END,
            CASE WHEN p_field = 'own_stock_reserved' THEN greatest(p_delta, 0) ELSE 0 END)
  ON CONFLICT ON CONSTRAINT store_stock_key DO UPDATE SET
    quantity   = CASE WHEN p_field = 'own_stock_quantity' THEN greatest(s.quantity + p_delta, 0) ELSE s.quantity END,
    reserved   = CASE WHEN p_field = 'own_stock_reserved' THEN greatest(s.reserved + p_delta, 0) ELSE s.reserved END,
    updated_at = now()
  RETURNING CASE WHEN p_field = 'own_stock_quantity' THEN quantity ELSE reserved END INTO v_new;

  INSERT INTO stock_adjustments (product_id, variant_id, store_id, field, delta, reason, note, created_by)
    VALUES (p_product, p_variant, p_store, p_field, p_delta, p_reason, p_note, p_actor);
  RETURN v_new;
END $$;

REVOKE EXECUTE ON FUNCTION store_stock_adjust(uuid, uuid, uuid, text, int, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION store_stock_adjust(uuid, uuid, uuid, text, int, text, text, text) TO service_role;
