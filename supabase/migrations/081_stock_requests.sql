-- Migration 081: Lagerbestillinger — admin bestiller varer hjem til eget lager (ikke til en kundeordre).
-- Står på Indkøb sammen med varerne til kundeordrer, fordelt på leverandør efter samme regler
-- (foretrukken leverandør, ellers laveste indkøbspris), og markeres som bestilt på samme måde.
-- Når varerne kommer, trykkes "Modtaget" → lagt på eget lager (stock_adjustments, årsag 'received').
--   open      = skal bestilles
--   ordered   = bestilt (ordered = { ref, qty, supplier_id, supplier_name, at, by, supplier_ref? })
--   received  = modtaget og lagt på lager
--   cancelled = fjernet fra listen

CREATE TABLE IF NOT EXISTS stock_requests (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id    uuid        NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variant_id    uuid        REFERENCES product_variants(id) ON DELETE CASCADE,
  qty           integer     NOT NULL CHECK (qty > 0),
  note          text,
  status        text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'ordered', 'received', 'cancelled')),
  ordered       jsonb,
  received_qty  integer,
  received_at   timestamptz,
  received_by   text,
  created_by    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS stock_requests_status_idx ON stock_requests(status);
CREATE INDEX IF NOT EXISTS stock_requests_ref_idx ON stock_requests((ordered->>'ref'));

ALTER TABLE stock_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stock_requests FROM anon, authenticated;
GRANT ALL ON stock_requests TO service_role;
