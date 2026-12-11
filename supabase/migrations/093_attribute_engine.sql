-- Migration 093: Fælles egenskaber — én liste for alle leverandører og produkter (udvider variant_attributes fra 065)
-- Motoren (lib/attributes/extract.ts) finder egenskaberne i leverandørens felter, specifikationer og varenavne og
-- gemmer dem ens. Listen her siger, hvad den leder efter, og hvad en egenskab må bruges til:
--   kind            'number' (tal med enhed — omregnes til egenskabens enhed og sorteres som tal),
--                   'list' (faste værdier med synonymer: Farve, Form, Materiale …), 'text' (fx Gevind M8)
--   unit            enheden værdien gemmes og vises i (mm, cm, kg, l, W, V, Ah, A) — fx 1 m = 100 cm
--   aliases         andre navne: leverandørernes feltnavne og ord foran tal i varenavne ("Ø", "diam.", "colour")
--   can_be_variant  må adskille varianter (Diameter, Farve). Nej for Vægt, Materiale, Brudstyrke → data/filter
--   filterable      foreslås som søgefilter
-- Startlisten = DEFAULT_ATTRIBUTE_DEFS i lib/attributes/defs.ts (ret begge). Butikkens egne rækker bevares:
-- de får kun type, aliaser og manglende værdier fra startlisten. Kan køres flere gange.

ALTER TABLE variant_attributes ADD COLUMN IF NOT EXISTS kind           text;
ALTER TABLE variant_attributes ADD COLUMN IF NOT EXISTS aliases        text[]  NOT NULL DEFAULT '{}';
ALTER TABLE variant_attributes ADD COLUMN IF NOT EXISTS can_be_variant boolean NOT NULL DEFAULT true;
ALTER TABLE variant_attributes ADD COLUMN IF NOT EXISTS filterable     boolean NOT NULL DEFAULT true;

DROP TABLE IF EXISTS attr_start;
CREATE TEMP TABLE attr_start (name text, kind text, unit text, aliases text[], values jsonb, can_be_variant boolean, filterable boolean, sort_order int);
INSERT INTO attr_start VALUES
  ('Størrelse', 'list', NULL, ARRAY['str', 'size', 'size1', 'size1-2']::text[], '[{"value":"XXS","synonyms":["2xs"]},{"value":"XS","synonyms":["x-small","extra small"]},{"value":"S","synonyms":["small"]},{"value":"M","synonyms":["medium"]},{"value":"L","synonyms":["large"]},{"value":"XL","synonyms":["x-large","extra large"]},{"value":"XXL","synonyms":["2xl","xx-large"]},{"value":"XXXL","synonyms":["3xl","xxx-large"]}]'::jsonb, true, true, 1),
  ('Farve', 'list', NULL, ARRAY['color', 'colour', 'farver']::text[], '[{"value":"Hvid","synonyms":["white","hvide","hvidt"]},{"value":"Sort","synonyms":["black","sorte"]},{"value":"Grå","synonyms":["grey","gray"]},{"value":"Sølv","synonyms":["silver"]},{"value":"Blå","synonyms":["blue","blåt"]},{"value":"Marineblå","synonyms":["navy","marine","mørkeblå"]},{"value":"Lyseblå","synonyms":["light blue","lightblue"]},{"value":"Turkis","synonyms":["turquoise"]},{"value":"Grøn","synonyms":["green","grønt"]},{"value":"Gul","synonyms":["yellow","gule"]},{"value":"Orange","synonyms":[]},{"value":"Rød","synonyms":["red","røde","rødt"]},{"value":"Pink","synonyms":["rosa"]},{"value":"Lilla","synonyms":["purple"]},{"value":"Brun","synonyms":["brown"]},{"value":"Beige","synonyms":["sand"]},{"value":"Guld","synonyms":["gold"]},{"value":"Bordeaux","synonyms":["wine red","vinrød","burgundy"]},{"value":"Transparent","synonyms":["klar","clear"]}]'::jsonb, true, true, 2),
  ('Længde', 'number', 'cm', ARRAY['length', 'lgd', 'l']::text[], '[]'::jsonb, true, true, 3),
  ('Bredde', 'number', 'cm', ARRAY['width', 'b', 'w']::text[], '[]'::jsonb, true, true, 4),
  ('Højde', 'number', 'cm', ARRAY['height', 'h']::text[], '[]'::jsonb, true, true, 5),
  ('Dybde', 'number', 'cm', ARRAY['depth', 'd']::text[], '[]'::jsonb, true, true, 6),
  ('Diameter', 'number', 'mm', ARRAY['ø', 'diam', 'dia', 'Ø (mm)']::text[], '[]'::jsonb, true, true, 7),
  ('Mål', 'number', 'mm', ARRAY['dimension', 'dimensioner']::text[], '[]'::jsonb, true, true, 8),
  ('Godstykkelse', 'number', 'mm', ARRAY['godstyklelse', 'tykkelse', 'thickness']::text[], '[]'::jsonb, true, true, 9),
  ('Vægt', 'number', 'kg', ARRAY['weight', 'netweight', 'grossweight', 'weight-kg', 'vaegt']::text[], '[]'::jsonb, false, true, 10),
  ('Volumen', 'number', 'l', ARRAY['volume', 'indhold', 'rumfang', 'kapacitet (l)']::text[], '[]'::jsonb, true, true, 11),
  ('Effekt', 'number', 'W', ARRAY['power', 'watt']::text[], '[]'::jsonb, true, true, 12),
  ('Spænding', 'number', 'V', ARRAY['voltage', 'volt']::text[], '[]'::jsonb, true, true, 13),
  ('Kapacitet', 'number', 'Ah', ARRAY['capacity']::text[], '[]'::jsonb, true, true, 14),
  ('Strøm', 'number', 'A', ARRAY['current', 'ampere']::text[], '[]'::jsonb, true, true, 15),
  ('Brudstyrke', 'number', 'kg', ARRAY['breaking strength', 'breaking load', 'mbl', 'brudbelastning']::text[], '[]'::jsonb, false, true, 16),
  ('Gevind', 'text', NULL, ARRAY['thread']::text[], '[]'::jsonb, true, true, 17),
  ('Form', 'list', NULL, ARRAY['shape']::text[], '[{"value":"Rund","synonyms":["round","runde","rundt"]},{"value":"Firkantet","synonyms":["square","kvadratisk"]},{"value":"Rektangulær","synonyms":["rectangular"]},{"value":"Oval","synonyms":["ovale"]},{"value":"Trekantet","synonyms":["triangular"]},{"value":"Sekskantet","synonyms":["hexagonal","hex"]},{"value":"Flad","synonyms":["flat","flade"]},{"value":"Lige","synonyms":["straight"]},{"value":"Vinkel","synonyms":["angled","vinklet","90°"]}]'::jsonb, true, true, 18),
  ('Materiale', 'list', NULL, ARRAY['material', 'materiel']::text[], '[{"value":"Rustfrit stål","synonyms":["rustfri","rustfrit","stainless","stainless steel","inox","aisi 316","aisi316","a4","aisi 304","a2"]},{"value":"Galvaniseret","synonyms":["galv","galv.","galvanized","galvanised","varmgalvaniseret"]},{"value":"Messing","synonyms":["brass"]},{"value":"Bronze","synonyms":[]},{"value":"Kobber","synonyms":["copper"]},{"value":"Aluminium","synonyms":["alu","aluminum"]},{"value":"Krom","synonyms":["forkromet","chrome","chromed"]},{"value":"Plast","synonyms":["plastic","plastik"]},{"value":"Nylon","synonyms":["polyamid"]},{"value":"Gummi","synonyms":["rubber"]},{"value":"Træ","synonyms":["wood"]},{"value":"Teak","synonyms":[]},{"value":"Polyester","synonyms":[]},{"value":"Dyneema","synonyms":["dyneema®"]},{"value":"Glasfiber","synonyms":["fiberglass","glasfiberarmeret"]},{"value":"Glas","synonyms":["glass"]}]'::jsonb, false, true, 19)
;

-- Eksisterende rækker (Størrelse, Farve og varetypernes egenskaber) — kun første gang (kind er tom)
UPDATE variant_attributes va SET
  kind           = CASE WHEN va.unit IS NOT NULL THEN 'number' ELSE s.kind END,
  aliases        = ARRAY(SELECT DISTINCT unnest(va.aliases || s.aliases)),
  can_be_variant = s.can_be_variant,
  filterable     = s.filterable,
  values         = va.values || coalesce((
    SELECT jsonb_agg(x) FROM jsonb_array_elements(s.values) x
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_array_elements(va.values) y WHERE lower(y->>'value') = lower(x->>'value'))
  ), '[]'::jsonb)
FROM attr_start s
WHERE lower(va.name) = lower(s.name) AND va.kind IS NULL;

-- Nye egenskaber fra startlisten
INSERT INTO variant_attributes (name, kind, unit, aliases, values, can_be_variant, filterable, sort_order)
SELECT s.name, s.kind, s.unit, s.aliases, s.values, s.can_be_variant, s.filterable, s.sort_order
FROM attr_start s
WHERE NOT EXISTS (SELECT 1 FROM variant_attributes va WHERE lower(va.name) = lower(s.name));

-- Butikkens egne egenskaber uden for startlisten: tal hvis de har enhed, liste hvis de har værdier
UPDATE variant_attributes SET kind = CASE WHEN unit IS NOT NULL THEN 'number' WHEN jsonb_array_length(values) > 0 THEN 'list' ELSE 'text' END
WHERE kind IS NULL;

ALTER TABLE variant_attributes ALTER COLUMN kind SET DEFAULT 'text';
ALTER TABLE variant_attributes ALTER COLUMN kind SET NOT NULL;
DO $$ BEGIN
  ALTER TABLE variant_attributes ADD CONSTRAINT variant_attributes_kind_check CHECK (kind IN ('number', 'list', 'text'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DROP TABLE attr_start;
