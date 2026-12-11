-- Migration 091: Ordrer tilhører en butik + lagertræk pr. butik
--
-- orders.store_id    : butikken der ejer ordren (pakker/sender eller udleverer). Alle eksisterende
--                      ordrer (webshop, gamle ordrer, kassesalg) → hovedlageret (Kronborg).
-- orders.fulfillment : 'ship' (send) / 'pickup' (hent i butikken). Udfyldes for nye ordrer.
-- orders.commission_*: LoveSailings andel fastfryst ved oprettelse (ekskl. moms), så senere
--                      ændringer på butikken ikke ændrer gamle afregninger.
-- orders.routing     : hvorfor ordren gik til butikken (kundens placering, kandidater, begrundelse).
--
-- order_stock_apply() reserverer/trækker/frigiver nu i store_stock for ordrens butik.
-- Hver linje husker butikken den reserverede i (line_items[].reserved_store_id), så træk og
-- frigivelse rammer samme butik, selv hvis ordren senere flyttes. Totalerne på produkter/varianter
-- følger med via triggerne fra migration 090.

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS store_id                  uuid REFERENCES stores(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS fulfillment               text CHECK (fulfillment IN ('ship', 'pickup')),
  ADD COLUMN IF NOT EXISTS commission_pct            numeric,
  ADD COLUMN IF NOT EXISTS commission_fixed          numeric,
  ADD COLUMN IF NOT EXISTS commission_amount         numeric,
  ADD COLUMN IF NOT EXISTS routing                   jsonb;

UPDATE orders SET store_id = (SELECT id FROM stores WHERE is_main) WHERE store_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_orders_store_id ON orders(store_id, created_at DESC);

-- Nye ordrer uden butik (kassesalg, importerede fakturaer, webshop før routing) → hovedlageret
CREATE OR REPLACE FUNCTION orders_default_store() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.store_id IS NULL THEN NEW.store_id := (SELECT id FROM stores WHERE is_main); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS orders_default_store ON orders;
CREATE TRIGGER orders_default_store BEFORE INSERT ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_default_store();

CREATE OR REPLACE FUNCTION order_stock_apply(p_order uuid, p_action text, p_actor text DEFAULT 'webshop')
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  o       record;
  li      jsonb;
  lines   jsonb := '[]'::jsonb;
  v_new   text;
  v_ref   text;
  v_store uuid;
  v_lstore uuid;
  v_pid   uuid;
  v_vid   uuid;
  v_qty   int;
  v_res   int;
  v_avail int;
  uuid_re constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
BEGIN
  SELECT id, order_number, line_items, stock_state, store_id INTO o FROM orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF    p_action = 'reserve' AND o.stock_state IN ('none', 'released') THEN v_new := 'reserved';
  ELSIF p_action = 'release' AND o.stock_state = 'reserved'           THEN v_new := 'released';
  ELSIF p_action = 'deduct'  AND o.stock_state = 'reserved'           THEN v_new := 'deducted';
  ELSE RETURN o.stock_state;   -- intet at gøre (fx klikket to gange)
  END IF;

  v_store := coalesce(o.store_id, (SELECT id FROM stores WHERE is_main));
  v_ref   := 'Ordre ' || coalesce(o.order_number, o.id::text);

  FOR li IN SELECT value FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END
  ) LOOP
    v_pid := CASE WHEN li->>'product_id' ~* uuid_re THEN (li->>'product_id')::uuid END;
    v_vid := CASE WHEN li->>'variant_id' ~* uuid_re THEN (li->>'variant_id')::uuid END;
    v_qty := CASE WHEN li->>'qty' ~ '^\d+$' THEN (li->>'qty')::int ELSE 0 END;
    v_res := CASE WHEN li->>'reserved_qty' ~ '^\d+$' THEN (li->>'reserved_qty')::int ELSE 0 END;
    -- reservationer fra før butikkerne ligger på hovedlageret
    v_lstore := coalesce(
      CASE WHEN li->>'reserved_store_id' ~* uuid_re THEN (li->>'reserved_store_id')::uuid END,
      (SELECT id FROM stores WHERE is_main));

    IF v_pid IS NOT NULL AND p_action = 'reserve' THEN
      SELECT greatest(quantity - reserved, 0) INTO v_avail
        FROM store_stock
       WHERE store_id = v_store AND product_id = v_pid AND variant_id IS NOT DISTINCT FROM v_vid
       FOR UPDATE;
      v_res := least(v_qty, coalesce(v_avail, 0));
      IF v_res > 0 THEN
        UPDATE store_stock SET reserved = reserved + v_res, updated_at = now()
         WHERE store_id = v_store AND product_id = v_pid AND variant_id IS NOT DISTINCT FROM v_vid;
        INSERT INTO stock_adjustments (product_id, variant_id, store_id, field, delta, reason, note, created_by)
          VALUES (v_pid, v_vid, v_store, 'own_stock_reserved', v_res, 'reservation', v_ref, p_actor);
      END IF;
      li := li || jsonb_build_object('reserved_qty', v_res, 'reserved_store_id', v_store);

    ELSIF v_pid IS NOT NULL AND v_res > 0 THEN
      UPDATE store_stock SET
        reserved   = greatest(reserved - v_res, 0),
        quantity   = CASE WHEN p_action = 'deduct' THEN greatest(quantity - v_res, 0) ELSE quantity END,
        updated_at = now()
       WHERE store_id = v_lstore AND product_id = v_pid AND variant_id IS NOT DISTINCT FROM v_vid;
      INSERT INTO stock_adjustments (product_id, variant_id, store_id, field, delta, reason, note, created_by)
        VALUES (v_pid, v_vid, v_lstore, 'own_stock_reserved', -v_res, 'reservation_release', v_ref, p_actor);
      IF p_action = 'deduct' THEN
        INSERT INTO stock_adjustments (product_id, variant_id, store_id, field, delta, reason, note, created_by)
          VALUES (v_pid, v_vid, v_lstore, 'own_stock_quantity', -v_res, 'sold', v_ref, p_actor);
      ELSE
        li := li || jsonb_build_object('reserved_qty', 0);
      END IF;
    END IF;

    lines := lines || jsonb_build_array(li);
  END LOOP;

  UPDATE orders SET line_items = lines, stock_state = v_new, updated_at = now() WHERE id = p_order;
  RETURN v_new;
END $$;

REVOKE EXECUTE ON FUNCTION order_stock_apply(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION order_stock_apply(uuid, text, text) TO service_role;
