-- Migration 080: Kampagner på forsiden
-- Forsidens hero viser én kampagne ad gangen (tilfældig ved hver visning) blandt dem, der er markeret
-- "Vis på forsiden" i Tilbud & kampagner og er aktive lige nu. Banneret har eget billede (liggende) og tekst.
ALTER TABLE campaigns
  ADD COLUMN IF NOT EXISTS show_on_frontpage boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS banner_image_url  text,
  ADD COLUMN IF NOT EXISTS banner_text       text;
