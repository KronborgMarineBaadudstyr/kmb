-- Migration 077: Palbys katalognumre oversættes ét ad gangen
--
-- Palby sender ingen kategorinavne, kun katalognumre (CatalogNodeIds, fx "12,44"). Før blev hele kombinationen
-- én leverandørkategori ("Katalog 12,44"); nu er hvert nummer sin egen ("Katalog 12", "Katalog 44"), så et nummer
-- kun skal oversættes til vores kategori én gang på Leverandørkategorier — uanset hvilke andre numre varen har.
-- Samme regel som supplierCategoryKeys() i lib/category-suggest.ts — ret begge steder. Kræver migration 076.

CREATE OR REPLACE FUNCTION supplier_category_keys(raw jsonb)
RETURNS SETOF text LANGUAGE sql IMMUTABLE AS $$
  SELECT k FROM (
    SELECT (SELECT string_agg(btrim(e.v), ' > ' ORDER BY e.n)
              FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(raw->'categories') = 'array' THEN raw->'categories' ELSE '[]'::jsonb END) WITH ORDINALITY AS e(v, n)
             WHERE btrim(e.v) <> '') AS k
     WHERE jsonb_typeof(raw->'categories') = 'array'
    UNION ALL
    SELECT NULLIF(btrim(raw->>'categories'), '') WHERE jsonb_typeof(raw->'categories') = 'string'
  ) c WHERE k IS NOT NULL
  UNION ALL
  SELECT DISTINCT 'Katalog ' || n
    FROM regexp_split_to_table(CASE WHEN jsonb_typeof(raw->'catalog_node_ids') = 'string' THEN raw->>'catalog_node_ids' END, '[\s,;|]+') AS n
   WHERE n <> ''
     AND NOT EXISTS (   -- katalognumre bruges kun, når varen ikke har kategorinavne
       SELECT 1 FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(raw->'categories') = 'array' THEN raw->'categories' ELSE '[]'::jsonb END) x
        WHERE btrim(x) <> '')
     AND NOT coalesce(jsonb_typeof(raw->'categories') = 'string' AND btrim(raw->>'categories') <> '', false)
$$;

CREATE OR REPLACE FUNCTION supplier_category_overview()
RETURNS TABLE (supplier_id uuid, supplier_category text, items bigint, open_items bigint, examples text[])
LANGUAGE sql STABLE AS $$
  SELECT s.supplier_id, k.key,
         count(*),
         count(*) FILTER (WHERE s.status = 'pending_review'),
         (array_agg(s.normalized_name ORDER BY s.normalized_name) FILTER (WHERE s.normalized_name IS NOT NULL))[1:3]
  FROM supplier_product_staging s
  CROSS JOIN LATERAL supplier_category_keys(s.raw_data) AS k(key)
  GROUP BY s.supplier_id, k.key
$$;

-- Regler lavet på hele kombinationer ("Katalog 12,44") før denne migration bruges ikke længere
DELETE FROM supplier_category_map WHERE supplier_category ~ '^Katalog .*[\s,;|]';

REVOKE ALL ON FUNCTION supplier_category_keys(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION supplier_category_keys(jsonb) TO service_role;
