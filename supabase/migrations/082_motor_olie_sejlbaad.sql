-- 082: "Motor & Olie" vises også under Sejlbåd (sejlbåde har også påhængs-/indenbordsmotor).
-- Kategorien var kun til motorbåd (migration 044).

-- 1. Kategorien: til både sejlbåd og motorbåd (og aktiv)
UPDATE categories
SET boat_types = ARRAY['sejlbåd', 'motorbåd'],
    active     = true
WHERE lower(name) = lower('Motor & Olie');

-- 2. Varerne i kategorien, der automatisk har fået bådtypen "kun motorbåd" (standard for kategorien ved oprettelse),
--    skjules ellers, når man kommer fra Sejlbåd. De får begge bådtyper. Varer med "kun sejlbåd" eller begge røres ikke.
--    Spring dette trin over, hvis nogle varer bevidst skal være kun til motorbåd.
UPDATE products
SET boat_type = ARRAY['sejlbåd', 'motorbåd']
WHERE boat_type = ARRAY['motorbåd']
  AND EXISTS (SELECT 1 FROM unnest(categories) c WHERE lower(c) = lower('Motor & Olie'));

-- Kontrol: kategorien og antal varer i den pr. bådtype
SELECT name, boat_types, active FROM categories WHERE lower(name) = lower('Motor & Olie');
SELECT boat_type, count(*) FROM products
WHERE EXISTS (SELECT 1 FROM unnest(categories) c WHERE lower(c) = lower('Motor & Olie'))
GROUP BY boat_type;
