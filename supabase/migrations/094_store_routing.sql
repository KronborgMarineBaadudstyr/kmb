-- Migration 094: Routing i kassen + butikkernes egne restsalgskampagner
-- Kræver 090_stores.sql og 091_order_store.sql.
--
-- postal_codes      : danske postnumre med midtpunkt (lat/lng). Bruges til kundens placering i kassen
--                     (postnummeret er påkrævet) og som placering for butikker uden koordinater.
--                     Fyldes fra /admin/butikker ("Hent postnumre" eller upload af CSV) — ingen opslag
--                     hos eksterne tjenester med kundens data.
-- campaigns.store_id: NULL = LoveSailing.dk (alle). Ellers en butiks egen kampagne: i første omgang kun
--                     restsalg af butikkens eget lager, vist og solgt kun i butikkens udgave af shoppen
--                     (fx kronborg.lovesailing.dk). En ordre med butikspriser går altid til den butik.

CREATE TABLE IF NOT EXISTS postal_codes (
  code        text        PRIMARY KEY CHECK (code ~ '^\d{4}$'),
  name        text        NOT NULL,
  lat         double precision NOT NULL CHECK (lat BETWEEN 54 AND 58.5),
  lng         double precision NOT NULL CHECK (lng BETWEEN 7.5 AND 15.5),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE postal_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON postal_codes FROM anon, authenticated;

-- Butikkens eget logo i toppen af butikkens udgave af shoppen (med "by LoveSailing.dk" under). Tom = navnet som tekst.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS logo_url text;

ALTER TABLE campaigns ADD COLUMN IF NOT EXISTS store_id uuid REFERENCES stores(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_campaigns_store_id ON campaigns(store_id) WHERE store_id IS NOT NULL;
