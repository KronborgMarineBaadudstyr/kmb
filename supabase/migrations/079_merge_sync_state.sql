-- Migration 079: atomisk fletning af suppliers.sync_state
--
-- Importen gemmer flere ting i sync_state på samme tid (livstegn hvert 15. sek, sammendrag, cursor, dubletter,
-- filens kolonner, og en lageropdatering kan køre samtidig med en produktimport). Før blev sync_state læst,
-- flettet i appen og skrevet tilbage — to skrivninger tæt på hinanden kunne overskrive hinandens nøgler.
-- merge_sync_state() fletter i én UPDATE (øverste niveau: nøglerne i p_patch erstatter de eksisterende).
-- Bruges af mergeSyncState() i lib/import-run.ts (falder tilbage til den gamle måde, hvis funktionen mangler).

CREATE OR REPLACE FUNCTION merge_sync_state(p_id uuid, p_patch jsonb)
RETURNS void LANGUAGE sql AS $$
  UPDATE suppliers SET sync_state = coalesce(sync_state, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb) WHERE id = p_id
$$;

REVOKE ALL ON FUNCTION merge_sync_state(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION merge_sync_state(uuid, jsonb) TO service_role;
