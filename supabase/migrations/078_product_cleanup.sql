-- Migration 078: Oprydning af oprettede produkter (/admin/oprydning)
--
-- 1. our_category_names() — alle navne i vores kategoritræ (kategorier + underkategorier, aktive)
-- 2. replace_product_category(gammel, nye[]) — erstatter et kategorinavn på alle produkter med vores kategori
--    (+ evt. underkategori) på samme plads i listen (første = primær), eller fjerner det (nye = '{}').
--    Bruges til at rydde leverandørernes kategorinavne væk, som tidligere importer lagde på produkterne.
-- 3. product_issues() — produkter (ikke arkiveret/afvist, ikke absorberede varianter) der mangler noget:
--    kategori fra vores træ, billede, beskrivelse, brand eller pris.

CREATE OR REPLACE FUNCTION our_category_names()
RETURNS SETOF text LANGUAGE sql STABLE AS $$
  SELECT name FROM categories WHERE active
  UNION
  SELECT s->>'name' FROM categories, jsonb_array_elements(CASE WHEN jsonb_typeof(subcategories) = 'array' THEN subcategories ELSE '[]'::jsonb END) s
   WHERE active AND coalesce(s->>'name', '') <> ''
$$;

CREATE OR REPLACE FUNCTION replace_product_category(p_old text, p_new text[])
RETURNS int LANGUAGE plpgsql AS $$
DECLARE n int;
BEGIN
  UPDATE products p
     SET categories = (
           SELECT coalesce(array_agg(v ORDER BY first_pos), '{}')
             FROM (SELECT v, min(pos) AS first_pos
                     FROM (SELECT e.v, t.o * 1000 + e.n AS pos
                             FROM unnest(p.categories) WITH ORDINALITY AS t(c, o)
                             CROSS JOIN LATERAL unnest(CASE WHEN t.c = p_old THEN coalesce(p_new, '{}') ELSE ARRAY[t.c] END) WITH ORDINALITY AS e(v, n)) z
                    WHERE v IS NOT NULL AND v <> ''
                    GROUP BY v) y),
         updated_at = now()
   WHERE p.categories @> ARRAY[p_old];
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

CREATE OR REPLACE FUNCTION product_issues()
RETURNS TABLE (
  id uuid, name text, internal_sku text, status text, categories text[], brand text, sales_price numeric,
  created_at timestamptz,
  no_category boolean, no_image boolean, no_description boolean, no_brand boolean, no_price boolean
) LANGUAGE sql STABLE AS $$
  WITH ours AS (SELECT array_agg(n) AS names FROM our_category_names() n),
  base AS (
    SELECT p.id, p.name, p.internal_sku, p.status, p.categories, p.brand, p.sales_price, p.created_at,
           NOT coalesce(p.categories && (SELECT names FROM ours), false)                                     AS no_category,
           NOT EXISTS (SELECT 1 FROM product_images i WHERE i.product_id = p.id)                             AS no_image,
           length(btrim(regexp_replace(coalesce(p.description, ''), '<[^>]+>', '', 'g'))) < 20               AS no_description,
           coalesce(btrim(p.brand), '') = ''                                                                AS no_brand,
           coalesce(p.sales_price, 0) <= 0
             AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.status = 'active' AND coalesce(v.sales_price, 0) > 0) AS no_price
      FROM products p
     WHERE p.status NOT IN ('archived', 'rejected') AND p.variant_of_product_id IS NULL
  )
  SELECT * FROM base WHERE no_category OR no_image OR no_description OR no_brand OR no_price
$$;

-- 4. foreign_category_overview() — kategorinavne på produkter, der ikke er i vores træ, med antal og eksempler
CREATE OR REPLACE FUNCTION foreign_category_overview()
RETURNS TABLE (name text, product_count int, examples text[]) LANGUAGE sql STABLE AS $$
  SELECT c, count(*)::int, (array_agg(p.name ORDER BY p.name))[1:3]
    FROM products p, unnest(p.categories) AS c
   WHERE p.status NOT IN ('archived', 'rejected') AND c IS NOT NULL AND c <> ''
     AND c NOT IN (SELECT our_category_names())
   GROUP BY c
   ORDER BY count(*) DESC, c
$$;

REVOKE ALL ON FUNCTION foreign_category_overview()             FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION foreign_category_overview()            TO service_role;
REVOKE ALL ON FUNCTION our_category_names()                    FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION replace_product_category(text, text[])  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION product_issues()                        FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION our_category_names()                   TO service_role;
GRANT EXECUTE ON FUNCTION replace_product_category(text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION product_issues()                       TO service_role;
