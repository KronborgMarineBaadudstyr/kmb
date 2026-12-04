-- Migration 076: Leverandørkategorier (én beslutning pr. kategori) + vigtigste først i Saml ens varer
--
-- 1. supplier_category_map.auto_confirm — må pipelinen bekræfte Samme EAN-forslag automatisk, når kategorien
--    kommer fra denne regel? Slås fra på Leverandørkategorier, hvis en kategori skal gennemgås vare for vare.
-- 2. supplier_category_key(raw_data) — leverandørens kategori-sti, samme regel som supplierCategoryKey()
--    i lib/category-suggest.ts (ret begge steder): categories-listen samlet med " > ", ellers Palbys
--    katalognumre som "Katalog <numre>".
-- 3. supplier_category_overview() — alle leverandørkategorier med antal varer, antal ubehandlede og eksempler.
-- 4. staging_match_groups.sold_qty / max_price + refresh_match_group_priority() — "vigtigste først":
--    stk. solgt i butikken/på fakturaer af varer, der endnu ikke er oprettet (ordrelinjer uden produkt,
--    koblet via varenr. eller EAN), og højeste vejl. pris i gruppen.

-- 0. Indholdet fra migration 075 (hvis den ikke er kørt) — alt er "IF NOT EXISTS", så det er sikkert at køre igen
CREATE TABLE IF NOT EXISTS supplier_category_map (
  supplier_id        uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  supplier_category  text NOT NULL,
  category           text NOT NULL,
  subcategory        text,
  times_used         int  NOT NULL DEFAULT 1,
  updated_by         text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (supplier_id, supplier_category)
);
ALTER TABLE staging_match_groups
  ADD COLUMN IF NOT EXISTS category    text,
  ADD COLUMN IF NOT EXISTS subcategory text;
ALTER TABLE supplier_category_map ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supplier_category_map FROM anon, authenticated;
GRANT ALL ON supplier_category_map TO service_role;

ALTER TABLE supplier_category_map ADD COLUMN IF NOT EXISTS auto_confirm boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION supplier_category_key(raw jsonb)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    CASE jsonb_typeof(raw->'categories')
      WHEN 'array' THEN NULLIF((
        SELECT string_agg(btrim(e.v), ' > ' ORDER BY e.n)
        FROM jsonb_array_elements_text(raw->'categories') WITH ORDINALITY AS e(v, n)
        WHERE btrim(e.v) <> ''
      ), '')
      WHEN 'string' THEN NULLIF(btrim(raw->>'categories'), '')
    END,
    CASE WHEN jsonb_typeof(raw->'catalog_node_ids') = 'string' AND btrim(raw->>'catalog_node_ids') <> ''
      THEN 'Katalog ' || btrim(raw->>'catalog_node_ids') END
  )
$$;

CREATE OR REPLACE FUNCTION supplier_category_overview()
RETURNS TABLE (supplier_id uuid, supplier_category text, items bigint, open_items bigint, examples text[])
LANGUAGE sql STABLE AS $$
  SELECT s.supplier_id, k.key,
         count(*),
         count(*) FILTER (WHERE s.status = 'pending_review'),
         (array_agg(s.normalized_name ORDER BY s.normalized_name) FILTER (WHERE s.normalized_name IS NOT NULL))[1:3]
  FROM supplier_product_staging s
  CROSS JOIN LATERAL (SELECT supplier_category_key(s.raw_data) AS key) k
  WHERE k.key IS NOT NULL
  GROUP BY s.supplier_id, k.key
$$;

ALTER TABLE staging_match_groups
  ADD COLUMN IF NOT EXISTS sold_qty  int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_price numeric;
CREATE INDEX IF NOT EXISTS idx_match_groups_priority ON staging_match_groups (status, sold_qty DESC, supplier_count DESC, max_price DESC NULLS LAST);

-- Varenr. uden præfiks (PM-, AB) og foranstillede nuller — som skuCandidates() i lib/old-orders/pos-import.ts
CREATE OR REPLACE FUNCTION sku_key(s text)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT NULLIF(regexp_replace(regexp_replace(upper(btrim(coalesce(s, ''))), '^[A-Z]{1,3}-?(?=[0-9])', ''), '^0+(?=[0-9])', ''), '')
$$;

CREATE OR REPLACE FUNCTION refresh_match_group_priority()
RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  WITH sold AS (
    SELECT sku_key(li->>'sku') AS k,
           sum(CASE WHEN jsonb_typeof(li->'qty') = 'number' THEN GREATEST((li->>'qty')::numeric, 0) ELSE 1 END) AS qty
    FROM orders o
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END
    ) li
    WHERE o.status NOT IN ('cancelled', 'refunded')
      AND nullif(li->>'product_id', '') IS NULL
      AND length(btrim(coalesce(li->>'sku', ''))) >= 4
    GROUP BY 1
  ), members AS (
    SELECT s.match_group_id AS gid, s.normalized_sku, s.normalized_ean, s.raw_data
    FROM supplier_product_staging s
    JOIN staging_match_groups g ON g.id = s.match_group_id AND g.status = 'pending_review'
  ), keys AS (
    SELECT gid, sku_key(normalized_sku) AS k FROM members WHERE length(sku_key(normalized_sku)) >= 4
    UNION
    SELECT gid, normalized_ean FROM members WHERE normalized_ean IS NOT NULL AND normalized_ean <> ''
  ), qty AS (
    SELECT keys.gid, sum(sold.qty) AS qty FROM keys JOIN sold ON sold.k = keys.k GROUP BY keys.gid
  ), price AS (
    SELECT gid, max(CASE WHEN jsonb_typeof(raw_data->'recommended_sales_price') = 'number'
                         THEN (raw_data->>'recommended_sales_price')::numeric END) AS p
    FROM members GROUP BY gid
  )
  UPDATE staging_match_groups g
     SET sold_qty = coalesce(round(qty.qty), 0)::int, max_price = price.p
    FROM price LEFT JOIN qty ON qty.gid = price.gid
   WHERE g.id = price.gid
     AND (g.sold_qty IS DISTINCT FROM coalesce(round(qty.qty), 0)::int OR g.max_price IS DISTINCT FROM price.p);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION supplier_category_key(jsonb)        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION supplier_category_overview()        FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION sku_key(text)                       FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION refresh_match_group_priority()      FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION supplier_category_key(jsonb)     TO service_role;
GRANT EXECUTE ON FUNCTION supplier_category_overview()     TO service_role;
GRANT EXECUTE ON FUNCTION sku_key(text)                    TO service_role;
GRANT EXECUTE ON FUNCTION refresh_match_group_priority()   TO service_role;

SELECT refresh_match_group_priority();
