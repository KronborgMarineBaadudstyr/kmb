-- Migration 074: Salg pr. produkt i ét kald
-- Bruges af "Slet oprettede produkter" (/admin/matching/oprettede), der skal vise, om et produkt er solgt.
-- Før talte siden via sales_lines med 100 produkter ad gangen — hver gang blev alle ordrelinjer (inkl. kassesalg)
-- foldet ud, så siden kunne tage flere minutter at åbne. Her gennemløbes ordrerne én gang.

CREATE OR REPLACE FUNCTION product_sales_counts(p_ids uuid[])
RETURNS TABLE(product_id text, line_count int, order_count int)
LANGUAGE sql STABLE AS $$
  SELECT li->>'product_id' AS product_id,
         count(*)::int AS line_count,
         count(DISTINCT o.id)::int AS order_count
  FROM orders o
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.line_items) = 'array' THEN o.line_items ELSE '[]'::jsonb END
  ) li
  WHERE o.status NOT IN ('cancelled', 'refunded')
    AND li->>'product_id' = ANY (SELECT unnest(p_ids)::text)
  GROUP BY li->>'product_id'
$$;

REVOKE ALL ON FUNCTION product_sales_counts(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION product_sales_counts(uuid[]) TO service_role;
