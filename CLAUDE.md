# KronborgMarine Bådudstyr — PIM/Middleware System

Central middleware der forbinder leverandører, Supabase (master database), egen webshop (LoveSailing.dk, `app/(shop)`) og på sigt eget kassesystem (POS). admind-integrationen er droppet.
Ingen WooCommerce — shop og betaling bygges selv, og alle Woo-kolonner er fjernet (migration 072). Den gamle webshops ordrer ligger som `orders.source = 'old_webshop'`; `products.bestillingsnummer` (tidl. `woo_bestillingsnummer`) bruges i søgning. Ordrekilder vises med `orderSourceLabel()` (`lib/order-source.ts`).

## Tech Stack
- **Framework:** Next.js (App Router), TypeScript, Tailwind CSS
- **Database:** Supabase (PostgreSQL) — cloud, service role key til server-side
- **FTP:** `basic-ftp` pakke
- **XML parsing:** `fast-xml-parser`
- **Cron jobs:** Vercel Cron (vercel.json) med `CRON_SECRET` Bearer token auth
- **Sårbarheder (`npm audit --omit=dev`):** kendt og accepteret: `postcss` 8.4.31 ligger fast inde i Next 15 (kun byggetrin, løses med Next 16). Alt andet skal holdes grønt. `xlsx` (SheetJS) hentes fra deres eget CDN (`https://cdn.sheetjs.com/xlsx-<version>/xlsx-<version>.tgz` i package.json) — npm-udgaven 0.18.5 vedligeholdes ikke og har kendte sårbarheder; opdatér ved at skifte versionen i URL'en

## Projekt-struktur
```
app/
  (dashboard)/          # Admin UI
    page.tsx            # Dashboard
    suppliers/          # Leverandøroversigt + manuel import-trigger
    staging/            # Gennemgang af ukendte leverandørprodukter (needs_review + pending_review)
    matching/           # Cross-supplier produktmatch + oprettelse af draft-produkter
    products/           # Produktkatalog
    inventory/          # Lagerbeholdning
  api/
    import/             # kun hf-industri og delite (fil-upload, SSE) — al anden import kører via cron/
    cron/               # Vercel cron endpoints — også det Leverandørers knapper kalder (via /api/admin/cron)
    suppliers/          # CRUD leverandører + PATCH sync_state
    staging/            # GET list, [id]/suggestions, [id]/action
    matching/           # run (SSE), groups (GET), [id] (PATCH), [id]/create-product (POST)
    products/           # Produkter
lib/
  importers/            # columbus.ts, engholm.ts, palby.ts, scanmarine.ts, kaphorn.ts, hf-industri.ts
  matching-engine.ts    # runMatchingEngine() — EAN + fuzzy navn gruppering
  product-creator.ts    # createProductFromGroup() — draft produkt + product_suppliers
  review-checker.ts     # flagRecentlyImportedForReview() — needs_review efter import
  supabase/             # client.ts, server.ts
  cron-auth.ts          # verifyCronRequest() — Bearer CRON_SECRET
supabase/
  migrations/           # 001–011 SQL filer (køres manuelt i Supabase SQL Editor)
  local/                # gitignored — credentials SQL filer
vercel.json             # Cron job schedules
```

## Leverandører

| Navn | Format | Status |
|------|--------|--------|
| Engholm | API (JSON) | ✅ Implementeret |
| Palby | FTP CSV + XML lager | ✅ Implementeret |
| Scanmarine | CSV download (URL) | ✅ Implementeret |
| Columbus Marine | FTP XML | ✅ Implementeret |
| Kap-Horn | FTP XML | ✅ Implementeret |
| HF Industri | FTP CSV | ✅ Implementeret |
| Delite | XLSX-prisliste (upload) | ✅ Implementeret — `lib/importers/delite.ts`, `/api/import/delite` |
| Comstedt | SFTP CSV (Alliance Marine) | ✅ Implementeret — `lib/importers/comstedt.ts`, cron `sync-comstedt` + `sync-comstedt-stock` |

### Palby FTP detaljer
- Host: `52.149.120.1`, Port: 21
- Produktfil: `/webcataloginventitems_flat_da_full.csv` (Windows-1252 encoding, komma-separeret)
- Filter: `CatalogElementType === 'Single'` (skip Master)
- Lagerfil (fuld): `/web_stockstatus_newitemid.xml`
- Lager delta-filer: `/delta/web_stockstatus_newitemid_delta_*.xml`
- Credentials gemmes i `supabase/local/palby_credentials.sql` (gitignored)

### Columbus Marine FTP detaljer
- Host: `webshop.columbus-marine.dk`, Port: 21
- Produktfil: `/V30/ColumbusStock.xml` (UTF-8 XML)
- Felter: ItemId, Text, InStock, SalesPrice, GrossSalesPrice, EAN, Height, Length, Width, NetWeight, PipedItemDetailsText, CatParent, CatChild
- Login (brugernavn + adgangskode, CASE SENSITIVE) ligger på leverandørrækken i databasen — sættes via `supabase/local/columbus_credentials.sql` (gitignored). Skriv aldrig adgangskoden i repoet

### Kap-Horn — priser
- Feltet `VejlInclMoms` står **uden moms** trods navnet (bekræftet af butikken). Importen ganger med 1,25, fordi `recommended_sales_price` overalt er vejl. udsalgspris **inkl. moms** (bruges direkte som salgspris). `extra_data.vejl_excl_moms` = tallet fra filen. Indkøbspris findes ikke i feedet
- Konvention for alle leverandører: `purchase_price` ekskl. moms, `recommended_sales_price` og `sales_price` inkl. moms
- Lager: `supplier_stock_quantity` er heltal — brug `stockQty()` (`lib/import-run.ts`): decimaler (metervarer, Engholm "35.5") rundes ned, negativt → 0. Før gav decimaler fejlen "invalid input syntax for type integer" og varen blev ikke opdateret
- Dubletoversigten viser leverandørens varenr. først (`'Varenr.'` i describe — for Engholm det oprindelige nr. med H) og EAN sidst

### Delite
- Årlig forhandlerprisliste som Excel ("DKK dealer price list 2027.xlsx"), uploades på Leverandører. Kolonner findes på overskrift: Varenr. (tekst — "0065", "480 HT"), navn (kolonnen med årets titel), Indkøbspris (ekskl. moms), Vejl. udsalgspris (inkl. moms), Stregkode (EAN, mangler på ca. 55)
- Intet lager, kategorier, billeder eller minimumsordre. Mål står kun i navnet i blandede enheder — motoren læser dem ud (453 af 714 har mål). Brand pr. vare fra navnet (migration 092 tilføjer VION, Altitude, Barostar, E.S. Sørensen til `known_brands`)

### Comstedt (Alliance Marine)
- Alliance Marine-gruppens partnerkanal (også Plastimo, Kent, VDM, Intermer): SFTP på Azure blob storage, port 22. Login på leverandørrækken (`ftp_host`/`ftp_port` 22/`ftp_user`/`ftp_password`, sat med SQL i Supabase som Palby/Columbus — Kåre 11/12), fallback env `COMSTEDT_SFTP_*` — aldrig i repoet
- Fil: nyeste `/products/comstedt_products_*.csv` — pipe-separeret, punktum som decimal, overskrifter i første linje (kolonner findes på navn), fuld fil. Produktdata/priser dagligt, lager hver halve time (lageropdateringen læser samme fil, kl. 07.15 og 12.15)
- `Public Price Ex VAT` er **uden moms** → ×1,25 (Kåre 11/12, som Kap-Horn); `extra_data.vejl_excl_moms` = filens tal. `Net price Ex VAT` = indkøbspris
- Kategorier Universe › Family › Department (lokalt sprog, ellers EN); `Parent ID` → `parent_sku`; brand, salgsenhed, kolli (`unit_size`), minimumsordre (`moq`), købsmultipla, farligt gods/pyroteknik, oprindelsesland, toldkode og status i `extra_data`. Status `Dead` springes over. EAN-14 med foranstillet 0 gemmes som EAN-13
- Bestillings-API (IP-whitelist — Vercel har ingen fast IP) og ordrestatusfilen i `/orders` er ikke bygget

### Scanmarine
- CSV download URL: `https://scanmarine.dk/api/produkter`
- Semikolon-separeret, dansk talformat (1.234,56)

## Database migrations
Køres **manuelt** i Supabase SQL Editor i denne rækkefølge:
- `001_initial_schema.sql` — alle kernetabeller
- `002_supplier_staging.sql` — `supplier_product_staging` tabel
- `003_fuzzy_search_rpc.sql` — `fuzzy_product_search()` RPC (kræver pg_trgm extension)
- `004_palby_supplier.sql` — Palby leverandør-række
- `005_supplier_sync_state.sql` — `sync_state jsonb` kolonne på suppliers
- `006_scanmarine_supplier.sql` — Scanmarine leverandør-række
- `007_columbus_supplier.sql` — Columbus Marine leverandør-række ✅ kørt
- `008_hf_industri_supplier.sql` — HF Industri leverandør-række ✅ kørt
- `009_kaphorn_supplier.sql` — Kap-Horn leverandør-række ✅ kørt
- `010_needs_review_status.sql` — `needs_review` status på staging ✅ kørt
- `011_staging_match_groups.sql` — `staging_match_groups` tabel + `normalize_for_matching()` + `find_fuzzy_staging_matches()` RPC ✅ kørt
- … (012–049 ✅ kørt)
- `050_variant_of_product.sql` — `products.variant_of_product_id` (skjuler absorberede varianter fra grids) ✅ kørt
- `051_shop_users_saved_carts.sql` — `shop_users` (kunder, ikke admin) + `saved_carts` ✅ kørt
- `052_shop_orders.sql` — `orders` udvidet til webshop-ordrer (ordrenr. LS-10001+, betalingsstatus, access_token) ✅ kørt
- `053_rls_lockdown.sql` — RLS på alle tabeller + fjerner anon/authenticated-rettigheder (appen bruger kun service role) ✅ kørt
- `054_customer_accounts_lifecycle.sql` — kundelogin (tokens/sessioner), `shop_users.phone`, `orders.ordered_at`, `products.expected_lifespan_months`, `customer_product_lifecycle` view, `lifecycle_reminders` ✅ kørt
- `055_pay_at_pickup.sql` — `shop_users.pay_at_pickup_allowed`, `orders.payment_method/ready_at/paid_at` ✅ kørt
- `056_admin_users.sql` — admin-konti med e-mail + magic link (`admin_users`, `admin_login_tokens`, `admin_sessions`), første ejer ✅ kørt
- `057_order_stock.sql` — `orders.stock_state` + `order_stock_apply()` (reservér/træk/frigiv eget lager pr. ordre, logges i `stock_adjustments`) ✅ kørt
- `058_price_history.sql` — `price_history` + triggere der logger hver ændring af salgs-/tilbudspris (produkter og varianter) ✅ kørt
- `059_sales_analytics.sql` — view `sales_lines` + `analytics_*()` (dækning, kategorier, topsælgere, måned, sæson, sæsontoppe, købes sammen, kategori-affinitet, prisændringer, kampagner, stk. pr. ordre) + `ai_conversations`/`ai_messages` ✅ kørt
- `060_ai_knowledge.sql` — `ai_knowledge` (butikkens egen viden til AI-assistenten) ✅ kørt
- `061_app_settings.sql` — `app_settings` (krypterede indstillinger, fx butikkens Anthropic-nøgle) ✅ kørt
- `062_fuzzy_matching_v2.sql` — `normalize_for_matching()` v2 + `matching_numbers()`/`numbers_compatible()` (talværn) i `find_fuzzy_staging_matches()` og `auto_match_staging_to_products()` ✅ kørt
- `063_category_performance.sql` — GIN-index på `products.categories` + `product_category_counts()` (alle brugte kategorier med antal i ét kald) ✅ kørt
- `064_match_group_variants.sql` — `staging_match_groups.create_as` ('same'/'variants') + `member_attributes` (egenskaber pr. vare) — admins valg i Saml ens varer ✅ kørt
- `065_variant_attributes.sql` — `variant_attributes` (fælles variant-egenskaber: navn, enhed, værdier med synonymer og rækkefølge), forudfyldt med Størrelse, Farve og varetypernes egenskaber ✅ kørt
- `066_follow_supplier_price.sql` — prisændringer slår igennem: følger vores salgspris leverandørens gamle vejl. pris (og leverandøren er foretrukken), sættes den til den nye; ellers beholdes vores egen pris. `import_change_log.price_action/our_price_old/our_price_new/variant_id` ✅ kørt
- `067_store_settings.sql` — `store_settings` (én række, `data` jsonb): firmanavn, CVR, adresse, kontakt, åbningstider, leveringstid, returfragt — redigeres på `/admin/butik` ✅ kørt
- `068_customer_payment_refs.sql` — `customer_payment_refs` (kunde ↔ delvist kortnummer: sidste 4 + evt. første 6, type, udløb, kilde pos/online/manual) + `orders.payment_card` ✅ kørt
- `069_shop_user_boats.sql` — `shop_user_boats` (kundens båd: navn, sejlbåd/motorbåd, længde i fod — én pr. kunde) ✅ kørt
- `070_payment_events.sql` — `payment_events` (log pr. ordre: oprettet, reserveret, trukket, annulleret, fejl) + index på `orders.payment_reference` ✅ kørt
- `071_sales_lines_returns.sql` — `sales_lines` læser negative antal (returer) og decimalantal (afrundes) korrekt — før talte en retur som +1 ✅ kørt
- `072_remove_woo.sql` — fjerner WooCommerce: dropper `woo_product_id`/`woo_sync_status`/`last_synced_woo_at`/`woo_variation_id`/`woo_order_id`/`woo_created_at`, omdøber `woo_bestillingsnummer` → `bestillingsnummer`, `orders.source` 'woo' → 'old_webshop' (ordrerne bevares) ✅ kørt
- `073_supplier_ordering.sql` — `suppliers.ordering` jsonb: bestillingsoplysninger pr. leverandør (portal-link, kundenr., bestillings-e-mail/-telefon, frist, leveringstid, minimumsordre, fragtfri-grænse, noter) — redigeres på Indkøb ✅ kørt
- `074_product_sales_counts.sql` — `product_sales_counts(uuid[])`: salg (linjer + ordrer) pr. produkt i ét gennemløb af ordrerne — bruges af Slet oprettede produkter (uden den vises salg som "?") ✅ kørt
- `075_category_learning.sql` — `supplier_category_map` (leverandørkategori → vores kategori, lært af admins valg) + `staging_match_groups.category/subcategory` ✅ kørt
- `076_category_overview_priority.sql` — indeholder også 075 (tabellen fandtes ikke i databasen) + `supplier_category_map.auto_confirm`, `supplier_category_key()` (= `supplierCategoryKey()` i TS — ret begge), `supplier_category_overview()`, `staging_match_groups.sold_qty/max_price` + `sku_key()` + `refresh_match_group_priority()` (vigtigste først)
- `077_palby_catalog_numbers.sql` — `supplier_category_keys()` (= `supplierCategoryKeys()` i TS — ret begge): Palbys katalognumre er hver sin leverandørkategori ("Katalog 44"), `supplier_category_overview()` bruger den; sletter regler på hele kombinationer ("Katalog 12,44")
- `078_product_cleanup.sql` — oprydning af oprettede produkter: `our_category_names()`, `replace_product_category(old, new[])` (skifter et kategorinavn ud på alle produkter, samme plads; tom liste = fjern), `product_issues()` (mangler kategori/billede/beskrivelse/brand/pris), `foreign_category_overview()` (kategorinavne uden for vores træ)
- `079_merge_sync_state.sql` — `merge_sync_state(id, patch)`: fletter i `suppliers.sync_state` i én UPDATE (`mergeSyncState()` bruger den; falder tilbage til læs-flet-skriv uden migrationen) — livstegn, sammendrag og importørens nøgler overskriver ikke hinanden
- `080_frontpage_banners.sql` — `campaigns.show_on_frontpage` + `banner_image_url` + `banner_text` (kampagne-banner på forsiden) ✅ kørt
- `081_stock_requests.sql` — `stock_requests` (lagerbestillinger: admin bestiller varer hjem til eget lager — open/ordered/received/cancelled, `ordered` = bestillingsposten) ✅ kørt
- `082_motor_olie_sejlbaad.sql` — "Motor & Olie" også under Sejlbåd (`boat_types` begge) + varer i kategorien med `boat_type` kun motorbåd får begge (trin 2 kan springes over)
- `090_stores.sql` — `stores` (fysiske butikker, ét hovedlager `is_main` = Kronborg), `store_stock` (lager pr. butik; nuværende eget lager flyttes til Kronborg), `store_stock_adjust()`, `store_id` på `stock_adjustments`/`stock_requests`, `shop_users.primary_store_id`. Triggere holder `own_stock_*` som totaler ✅ kørt
- `091_order_store.sql` — `orders.store_id` (alle eksisterende → Kronborg; nye uden butik → hovedlageret via trigger), `fulfillment`, `commission_pct/_fixed/_amount`, `routing`; `order_stock_apply()` pr. butik (`line_items[].reserved_store_id`) ✅ kørt
- `092_delite_supplier.sql` — Delite leverandør-række (excel, manuelt upload) + Delites brands i `known_brands` (kan køres flere gange). 083–089 er ikke brugt, 090/091 er multi-butik
- `093` er reserveret til egenskabsmotoren
- `094_store_routing.sql` — `postal_codes` (postnr. → midtpunkt, importeres på `/admin/butikker`), `stores.logo_url`, `campaigns.store_id` (butikkens egne restsalgskampagner) ✅ kørt
- `095_comstedt_supplier.sql` — Comstedt leverandør-række (SFTP; login sættes med UPDATE på rækken, ikke i migrationen) ✅ kørt. 093 er reserveret til egenskabsmotoren, 094 til multi-butik

## Cron Jobs (vercel.json — tider i UTC; dansk tid = +1 om vinteren, +2 om sommeren)
| Endpoint | UTC | Beskrivelse |
|----------|-----|-------------|
| `/api/cron/sync-engholm` | 23:00 | Engholm produktimport |
| `/api/cron/sync-scanmarine` | 23:15 | Scanmarine produktimport |
| `/api/cron/sync-palby-products` | 23:30 | Palby produktimport (fuld CSV) |
| `/api/cron/sync-columbus` | 23:45 | Columbus Marine produktimport |
| `/api/cron/sync-kaphorn` | 00:00 | Kap-Horn produktimport |
| `/api/cron/sync-comstedt` | 00:15 | Comstedt produktimport (SFTP) |
| `/api/cron/sync-palby-stock` | 07:00 | Palby lager (delta) |
| `/api/cron/sync-comstedt-stock?slot=…` | 06:15, 11:15 | Comstedt lager (samme fil — lageret opdateres hos dem hver halve time) |
| `/api/cron/sync-kaphorn-stock` | 07:30 | Kap-Horn lager |
| `/api/cron/continue-imports?slot=…` | :10 og :40 kl. 23–05 (14 daglige jobs — Hobby-planen tillader kun daglige cron-jobs, og de rammer et sted i timen) | Fortsætter opdelte produktimporter, der står stille (`lib/import-resume.ts`) |

**Én måde at importere på:** al import (undtagen HF Industris fil) kører via cron-ruterne — om natten fra Vercel, og fra Leverandørers knapper ("Importér produkter", "Opdatér lager", Palbys "Fuld opdatering" = `?full=1`) via `POST /api/admin/cron`, der kalder samme rute med `CRON_SECRET`. Kørslen sker på serveren i dele uden browseren; siden henter status hvert 5. sekund, til et færdigt resultat er gemt. De gamle browser-importer (`/api/import/{engholm,palby,scanmarine,columbus,kaphorn}`) og `sync-all` er fjernet.

**Livstegn:** `trackImport()` gemmer `sync_state.<kind>_heartbeat` (start, del, fase, behandlet/i alt) ved start og hvert 15. sek, og fjerner det, når delen er færdig. Leverandører viser en blå boks pr. type, der tæller op live med fremdriftsbjælke (livstegn < 60 sek; siden henter status hvert 5. sek, mens noget kører; produktimport altid øverst) eller "Stoppet" med hvor langt den nåede — ingen gæt ud fra tiden. Alle cron-ruter svarer straks 202 og kører i `after()` (`backgroundCronImport()` i `lib/import-chain.ts`), så knapperne ikke venter (før: "Fejl: 504").

**Fejlbeskeder:** en opdelt kørsel, der ikke er færdig, har sine fejl i `products_cursor.error_log`, en færdig i `last_import_errors` (alle opdelte importører, også Kap-Horn). "Se fejl" på Leverandører samler dem efter type (varenr./id skjules) med antal.

**Fasetider:** sammendraget har `timing` for seneste del (`fetch_s` hent og læs fil, `prep_s` opslag + første batch, `items_s`, `items`) — vises under statusboksen, så man kan se, hvor tiden går i en opdelt kørsel.

**Registrering af kørsler:** alle `/api/import/*` og `/api/cron/*` går gennem `trackImport()` (`lib/import-run.ts`), som gemmer `sync_state.last_run_started_at` ved start og `last_import_summary` + `last_products_summary`/`last_stock_summary` (resultat, kilde manuel/automatisk, varighed) ved slut — før done/error sendes til browseren. Leverandører (`/admin/suppliers`) viser automatiske tider læst fra `vercel.json` (`lib/cron-schedule.ts` — nye cron-ruter skal tilføjes i `ROUTES` dér), seneste kørsel pr. type og "Ufuldført" hvis en kørsel startede uden at blive færdig (fx Vercels tidsgrænse). Leverandørens `sync_interval_hours` bruges ikke til visning.

**Opdelte kørsler (Engholm, Palby, Columbus, Kap-Horn, Comstedt):** produktimporten kan ikke nå alle varer på Vercels 5 min, så den kører i dele á ca. 3½ min (`trackImport({ resumable, resume })` → `RunContext { resume, deadline }`). Varerne behandles sorteret efter varenummer (`remainingAfterCursor()`); når deadline er nået, melder importøren `partial` med en cursor (sidste varenummer + tællere), som gemmes i `sync_state.products_cursor`. Næste del kaldes med `?continue=1`: cron-ruterne svarer straks 202 og kører delen i `after()`, og kalder så sig selv (`lib/import-chain.ts`, Bearer CRON_SECRET). Afslutning (sidst synkroniseret, review-tjek fra kørslens start) sker kun i sidste del. Maks 100 dele; en ny kørsel uden `continue` starter forfra. **Vercels løkkespærre:** en funktion, der kalder sig selv, stoppes efter 3–4 kald i træk (HTTP 508 INFINITE_LOOP_DETECTED) — kæden når derfor kun 3–4 dele. `/api/cron/continue-imports` (14 gange om natten) finder kørsler, der står stille (`isStalled()`: cursor, seneste del 'partial' > 2 min, intet levende livstegn) og kører næste del direkte (`runPart()`), hvilket starter en ny kæde. Leverandører gør det samme, mens siden er åben (kun ved 508). Om næste del blev startet, gemmes i `sync_state.products_chain` (ok, host, HTTP-status/fejl pr. forsøg — 2 forsøg pr. adresse, `after_part`, `run_started_at`, `elapsed_s` = sekunder inde i delen) og de seneste 10 i `products_chain_log`. **Delloggen:** hver del gemmes i `parts` på cursoren og sammendraget (`PartLog`: nr., start, slut, varer, `by` = hvem der startede den: `cron` Vercel / `chain` forrige del / `pickup` continue-imports / `manual` knappen / `resume` Fortsæt herfra — sendes som `?by=`). Leverandører viser hver del med tider, pausen siden forrige del, og om kæden fejlede, samt seneste kædeforsøg. Kørsler startet med knapperne står nu som Manuel (før altid Automatisk); Statusboksene hedder Produktimport/Lageropdatering (hver sin kørsel); `sync_state.last_run_kind` gør, at "Ufuldført" kun sammenlignes med samme type. Leverandører viser en kørsel uden ny del i 15 min som "⚠ Kørslen gik i stå" med årsagen og knappen **Fortsæt herfra** (`POST /api/admin/cron { path, resume: true }` → `?continue=1`). "Sidst gennemført" (`last_synced_at`) sættes kun, når en kørsel når alle varer Nye store importører: tag `RunContext` som option og brug `batchClock(deadline).timeUp()` før hver batch — den stopper, hvis næste batch risikerer at løbe over (langsomste batch × 1,5, mindst 10 s); kun at tjekke `Date.now() > deadline` lod én langsom batch ramme Vercels 5 min, så delen blev dræbt. Batches á 200

**Kun ændrede varer skrives** (`lib/importers/batch-writer.ts`, bruges af Engholm, Palby, Columbus, Kap-Horn og Scanmarine — nye importører skal også bruge den): importøren bygger pr. vare et `WriteItem` (leverandørrække, billeder, berigelse, Nye varer-række) og kalder `writeBatch()`. Hver vare får et fingeraftryk `import_hash` (i `product_suppliers.extra_data` / `supplier_product_staging.raw_data`). `loadImportState()` henter kun lette kolonner side for side efter id (keyset — aldrig offset); fingeraftrykket hentes pr. batch på id (`hashesFor()`) — at læse det fra de store jsonb-felter for alle rækker gav "statement timeout" for Palby. Uændret → kun `updated_at` (+ `supplier_stock_updated_at` for Columbus/Kap-Horn) i samlede kald á 100 — "sidst set" bruges af udgåede varer og review-tjekket, så det skal stadig opdateres. Ændret → én UPDATE (højst 20 samtidige); nye rækker indsættes samlet (én ad gangen ved fejl, så fejlloggen siger hvilken). Berigelse og billeder kun for ændrede/nye varer, for hele batchen med ét opslag (`enrichProductsBatch()` / ren `planEnrichment()` i `product-enrichment.ts`). `variant_id` røres ikke på eksisterende rækker (blev før nulstillet hver nat). Palbys produktfil sætter ikke lager på eksisterende rækker (`onlyOnInsert` — lageret kommer fra lagerfilen). **Nye leverandører** bruger `lib/importers/import-engine.ts`: leverandørens egen importør (fx `delite.ts`) henter og læser filen og oversætter hver linje til `NormalizedItem` (vejl. pris inkl. moms; filens egne mål angives med den enhed filen bruger — motoren omregner til kg/cm; mangler de, udleder motoren selv mål fra varenavnet med `measuresFromText()` (`lib/importers/measures-from-text.ts`, ren funktion): vægt, mål med ord foran ("length 430mm") og L × B × H bliver til produktfelter, diameter/andre mål gemmes i `extra_data.measures`/`raw_data.measures`; lampelinier (10''') og gevind (M5x16, E14) er ikke mål. Brand pr. vare: filens brand, ellers fundet i navnet via `known_brands` (`extractBrand()`), `brand_source` 'feed'/'name'; minimumsordre kun hvis filen har den); `runSupplierImport()` klarer dubletter, opdelt kørsel, EAN-opslag, `writeBatch()` og afslutning — leverandørernes filer siger ikke, hvad der er ændret, så vi tjekker selv med fingeraftrykket. Leverandørens migration skrives først, når vi arbejder på leverandøren, med næste ledige nummer (undgår sammenfald). Ændres importens regler uden at de skrevne data ændres: hæv `HASH_VERSION`. Første kørsel efter en ændring af felterne skriver alt igen. Lager: Palby samler opdateringer pr. lagertal; Kap-Horn fletter `first_free`/`supplier_status` ind i `extra_data` (overskrev før produktimportens felter)

**Automatiske kørsler virker kun med `CRON_SECRET` sat i Vercel (Production) + redeploy** — ellers afviser cron-ruterne Vercels kald med 401. Leverandører viser en rød advarsel, når den mangler (`GET /api/admin/cron`), og knapperne kalder cron-ruterne via `POST /api/admin/cron`

## Butikker (multi-store, `/admin/butikker`, kun ejere — migration 090/091, `lib/stores.ts`)
- **Hovedlager** (`stores.is_main`, præcis én) = LoveSailing.dk's eget lager — ordrer går dertil, når ingen lokal butik dækker kunden. Første butik: Kronborg Marine Bådudstyr. Kan flyttes ("Gør til hovedlager")
- **Lager pr. butik** i `store_stock` (`variant_id` NULL = produktet). `products`/`product_variants.own_stock_quantity/_reserved` er **totaler** over alle butikker, holdt af triggere: ændres `store_stock`, genberegnes totalerne; skriver gammel kode direkte i totalerne, lægges **forskellen** på hovedlageret (og totalen sættes = summen). Ny kode skal skrive pr. butik: `adjustStoreStock()` (RPC `store_stock_adjust`, logger i `stock_adjustments` med `store_id`; falder tilbage til totalerne uden migrationen). Bruges af Lagerbeholdning (butiksvælger), modtagelse af lagerbestillinger (`stock_requests.store_id`) og returlager ved refusion (ordrens butik). Produktredigeringens lagerfelter skriver stadig totalen (= hovedlageret)
- **Ordrer** har `store_id` (ejer ordren — pakker/sender eller udleverer), `fulfillment` 'ship'/'pickup', LoveSailings andel fastfryst (`commission_*`, ekskl. moms) og `routing` (begrundelse). `order_stock_apply()` reserverer i ordrens butik og husker butikken pr. linje
- **LoveSailings andel** pr. butik: % af ordre (Send/Hent), fast pr. ordre, fast pr. måned — alt kan stå på 0
- **Kunder:** kendt globalt (betal ved afhentning gælder på tværs af butikker), men har en primær butik (`shop_users.primary_store_id`)
- **Routing i kassen** (`lib/shop/store-routing.ts` rene funktioner, `lib/shop/routing.ts` DB, `POST /api/shop/checkout/stores`): postnr. påkrævet (cookie `ls_loc`); placering = postnummerets midtpunkt (`postal_codes`, migration 094 — hentes på `/admin/butikker` fra URL eller fil, DAWA er lukket); butik uden lat/lng bruger sit eget postnr. **Send til mig** = nærmeste aktive butik inden for egen `radius_km` med HELE kurven på ledigt lager (primær butik vinder blandt dem), ellers hovedlageret — aldrig delte ordrer, intet postnr.-trin (godkendt af Kåre 11/12). **Hent i butik** = kundens valgte butik (standard primær, ellers nærmeste) uanset lager — mangler bestilles hjem. Ordren gemmer `routing` (begrundelse, kandidater) og andel; første afhentning/ikke-hovedlager sætter `primary_store_id`. Kvittering/mails: "[Butik] by LoveSailing.dk"
- **Butiksundersider:** `<slug>.lovesailing.dk` (env `STORE_BASE_DOMAIN`, kræver wildcard-DNS + domæne i Vercel) eller `/butik/<slug>` (cookie `ls_store`, `/butik/forlad` rydder). Middleware sætter `x-ls-store` (klientens kopi slettes altid) og omskriver værtens `/` til `/butik/<slug>`. `lib/shop/store-context.ts` `currentStore()`/`storeBrand()`: logo (`stores.logo_url`) + "by LoveSailing.dk", butiksbjælke, footer med adresse og åbningstider, forside med butikskort og "Restsalg i butikken"
- **Butikkens restsalg** (`campaigns.store_id`, oprettes på `/admin/tilbud` med "Gælder: Restsalg i X"): kun type tilbud, behandles altid som restsalg (ingen slutdato, førpris + 30-dagesregel gælder), kun så længe butikken har ledigt lager, vises kun i butikkens kontekst og aldrig som forsidebanner. `priceCart()` bruger butiksprisen kun når antal ≤ butikkens ledige lager og låser så ordren til butikken (`lockedStoreId`, 409 hvis routingen giver en anden)
- **Næste trin:** C) butiksadmins (`admin_users.store_id`) + `store_settlements`. Senere: kundens fulde adresse til mere præcis afstand, fragtleverandør

## Sortiment (Indstillinger → Sortiment, `/admin/sortiment?tab=…`)
Erstatter de tidligere sider Kategorier, Produkttyper og Kategori-søgefiltre (gamle URL'er viderestiller). Faner i `sortiment/_tabs/`:
1. **Kategorier** (`categories` tabel) — kategorier/underkategorier + nøgleord til auto-kategorisering
2. **Varetyper** (`product_types`, tidl. "Produkttyper") — nøgleord, kategori og variant-egenskaber pr. type; egenskaber vælges fra den fælles liste (enhed er valgfri — uden enhed bruges de kun som forslag)
3. **Variant-egenskaber** (`variant_attributes`, migration 065) — fælles liste: navn, enhed, værdier i visningsrækkefølge med synonymer ("Marineblå = navy, marine"). `lib/variant-attributes.ts`: `classifyWord()` / `canonicalValue()`. Bruges af Saml ens varer (forslag, rullelister, synonymer oversættes), søgefiltre og shoppens variantvælger (rækkefølge: `getAttrOrder()` i `lib/shop/variant-order.ts` + `sortVariantsByAttributes()` / `compareAttrValues()` — egenskaber i listens rækkefølge, værdier i den definerede rækkefølge, ukendte værdier bagefter i naturlig orden, fx 8mm før 10mm)
4. **Søgefiltre** (`category_attribute_filters`) — hvilke filtre kunden ser i venstre side af hver kategori, og rækkefølgen (`position`). Faste filtre har reserverede navne `@brand`/`@price`/`@stock` og er med, til de slås fra (`use_for_search = false`). Egenskaber vælges ud fra det, kategoriens varer har (`GET /api/category-filters/attributes?c=…`). Underkategorier har nøglen `"Kategori > Underkategori"` og arver kategoriens filtre, til de får egne rækker (`POST { copy_from, category }`). Fjern = slå fra (rækken bevares). `lib/shop/filter-defs.ts` `resolveFilterDefs()` (ren funktion, også i admin)

## Import-flow i admin (menu → Import)
Rækkefølge og navne (trin-bjælke `_import-flow.tsx` øverst på hver side, samme som menuen i `_sidebar.tsx`):
1. **Leverandører** (`/admin/suppliers`) — import af varer/priser/lager
2. **Import-ændringer** (`/admin/changes`) — prisændringer, nye og udgåede varer fra seneste import
3. **Saml ens varer** (`/admin/matching`, tidl. "Produkt match") — forslag om samme vare hos flere leverandører; faner: Samme EAN / Lignende navn / Varianter
   - **Slet oprettede produkter** (`/admin/matching/oprettede`, `lib/matching-reset.ts`): lister produkter med en `staging_match_groups.product_id` (varianter, leverandørvarer, salg, eget lager) og sletter de valgte — leverandørvarerne sættes tilbage til `pending_review` uden produkt/gruppe, grupperne slettes, `stock_reservations` ryddes (RESTRICT). Salg af slettede produkter forsvinder fra `sales_lines` til de er oprettet igen (kassesalg: "Opdatér koblinger")
   - **Placering i shoppen** (`lib/category-suggest.ts`): produkter får KUN kategorier fra vores træ (`categories`) — aldrig leverandørens egne. `suggestCategory()` (ren funktion): valgt på kortet → **lært** regel (`supplier_category_map`: leverandør + leverandørkategori-sti fra `raw_data.categories`) → vores kategoriers nøgleord → varetype → ingen. Kortet har kategori/underkategori-vælger med kilde-mærke; Bekræft kræver kategori. Valget gemmes på gruppen og som regel for hver leverandørkategori i gruppen (`learnCategory()` i `PATCH /api/matching/[id]`), så næste import placerer af sig selv. Bruges af alle oprettelsesveje (`bulkCreateProductsFromGroups`, `createProductFromGroup*`, auto-stage, Nye varer, link-variants); uden forslag oprettes varen uden kategori og som kladde. Importens berigelse (`applyCategoriesToProduct`) tilføjer kun navne fra vores træ — før kom leverandørkategorier ind på produkterne ved hver import
   - **Forhåndsvisning i shoppen** pr. kort (`lib/match-preview.ts` `planPreview()` = samme regler som oprettelsen + `matching/_shop-preview.tsx` tegnet med shoppens CSS og skrifttyper): brødkrumme, billeder, brand, navn, pris, variantvalg, beskrivelse + tjekliste (fejl: navn/kategori/pris; mangler: billede/beskrivelse/brand; obs: EAN, VERSALER, varenr. i navnet, forskellige leverandørpriser på varianter — varianter får produktets pris) og "% komplet"
   - **Leverandørkategorier** (`/admin/matching/kategorier`, `GET/PUT /api/supplier-categories`): leverandørens kategorier smides ikke væk — de gemmes som leverandørinfo (`raw_data.categories`; Palby sender kun katalognumre (`catalog_node_ids`) — hvert nummer er sin egen nøgle "Katalog <nr>" og oversættes én gang; har en vare flere numre med regler, vinder en regel med underkategori; kortene lærer kun af Palby-varer med ét nummer. Numrene oversættes manuelt efterhånden — vi henter ikke navne hos Palby. Scanmarines CSV har ingen kategori-kolonne; importen bruger automatisk en kolonne med kategori/gruppe i navnet, hvis den dukker op, og gemmer filens kolonner i `sync_state.feed_columns` (vises på siden)) men vises aldrig i shoppen. Én beslutning pr. leverandørkategori → regel i `supplier_category_map` (samme som læringen fra kortene). Ukoblede med flest varer står øverst = kategorier vi måske mangler. "Automatisk" (`auto_confirm`) kan slås fra pr. kategori
   - **Ord i UI:** sig "kategori", ikke "placering"
   - **Automatisk bekræftelse** (`lib/auto-confirm.ts` `decideAutoConfirm()` — ren funktion, bruges af pipelinen og `/api/matching/auto-confirm`): kun Samme EAN (samme vare, tallene i navnene modsiger ikke hinanden) og leverandør-varianter (`parent_sku`) med vejl. pris, når kategorien er **lært** (eller valgt) og reglen har `auto_confirm`. Kategorien gemmes på gruppen. Resten venter i Saml ens varer med begrundelse i `notes` ("Ikke auto-bekræftet: …"). Enkelt-leverandør-grupper bekræftes som før; varianter fundet på navn og lignende navn aldrig. (Før blev alle EAN-/variantgrupper bekræftet uden kategori)
   - **Vigtigste først** (standard-sortering, `?sort=important|suppliers|newest`): `sold_qty` (stk. solgt i kassen/på fakturaer — ordrelinjer uden produkt koblet via `sku_key()`/EAN) → flest leverandører → højeste vejl. pris. `refresh_match_group_priority()` kører i pipelinen og højst hvert 10. min. fra side 1. Kortet viser "🛒 Solgt N stk."
   - **Tastaturgenveje** (hjælpebjælke vises til den lukkes, `?` viser den igen): ←/→ (eller J/K) kort, Enter bekræft, Delete/Backspace (eller X) afvis (EAN: vælg fejl-EAN først), ↑ / Shift alene (eller P) forhåndsvisning; ↓ scroller som normalt, V varer, 1/2 samme vare/varianter, Esc. Kortene registrerer deres handlinger hos siden (`registerActions`); efter bekræft/afvis går den til næste ventende kort
   - **Arbejdstempo:** fremdriftsbjælke (gennemgået = bekræftet + oprettet + afvist af alle forslag), leverandørfilter (`GET /api/matching/groups?supplier=<id>` — grupper med mindst én vare fra leverandøren) og filtre på den hentede side: Mangler kategori / Klar til bekræftelse. **Klar** (`isReadyGroup()`) = Samme EAN, oprettes som samme vare, og forhåndsvisningen har ingen fejl (navn, kategori, pris). "Bekræft N klare…" viser en liste med navn, placering (med kilde), pris og % komplet; de valgte bekræftes fire ad gangen med samme PATCH som kortet (kategorien læres). Lignende navn og varianter skal altid ses på kortet
   - På hvert kort vælger admin **Samme vare** (ét produkt, flere leverandører) eller **Varianter** (ét produkt med varianter). Ved varianter angives egenskaber pr. vare i en tabel (forudfyldt fra `supplier_variant_attributes` eller forskellen i navnene, `inferVariantSetup()`). Gemmes som `create_as` + `member_attributes` på gruppen; `bulkCreateProductsFromGroups()` laver én variant pr. forskellig egenskabs-kombination (samme variant fra flere leverandører = én variant med flere leverandører, prioritet pr. variant)
4. **Nye varer** (`/admin/staging`, tidl. "Opret produkter") — varer uden match: opret, tilknyt eller afvis
   - Import-ændringer viser pr. prisændring også **Vores pris**: fulgte med / egen pris beholdt (knap "Brug X kr" → `POST /api/import-changes/[id]/apply`) / anden leverandør foretrukken / ingen salgspris. Samme varenummer flere gange i en leverandørfil behandles kun én gang (ellers skifter prisen frem og tilbage hver nat): `prepareImportItems()` (`lib/import-run.ts`, Engholm/Palby/Columbus) gemmer dubletterne med deres felter i `sync_state.duplicate_skus`, og Leverandører viser dem ("Vis og vælg"), hvor admin vælger hvilken linje der bruges — `sync_state.duplicate_choice` = { varenr: nummer i filens rækkefølge }. Uden valg afgør leverandørens `DuplicatePolicy`: standard `identicalOnly` (helt ens linjer → første, løses stille); **Engholm** bruger `sameProductCheapest('Indkøbspris', …, { mustMatch: ['EAN'], stockKey: 'Lager' })` — udgaven med og uden bagkort/hænger ("H" i varenr.) er samme vare for butikken: findes både `20645100` og `20645100H` i API'et, lægges H-linjen under nummeret uden H, og dubletter med samme varenr. løses ved billigste indkøbspris (uafgjort → mest på lager). Kun forskellig EAN kræver admins valg. Rapporten har `attention` (kræver valg) og `auto` (begrundelse) pr. varenr.; Leverandører viser dem der kræver valg først og de automatiske sammenfoldet
- **Oprydning** (`/admin/oprydning`, menu under Produkter, `lib/product-cleanup.ts`, migration 078): produkter oprettet før kategorireglerne kan have leverandørernes kategorinavne. Fane *Fremmede kategorinavne*: hvert navn uden for vores træ med antal produkter og forslag (regel fra Leverandørkategorier, ellers nøgleord) → "Skift til vores kategori" / "Fjern" / "Brug alle forslag fra Leverandørkategorier" (`POST /api/cleanup/category`). Fane *Mangler i produkterne* (`GET /api/cleanup/products?issue=`): uden kategori (kan sættes direkte), billede, beskrivelse, brand, pris
- **"Hvad gør du her?"** — sammenfoldelig forklaring øverst på hver import-side (`HelpBox` i `app/admin/(dashboard)/_help.tsx`): Leverandører, Import-ændringer, Saml ens varer, Leverandørkategorier, Nye varer, Automatik-log. Nye import-sider skal have en
- **Automatik-log** (`/admin/auto-log`) — hvad pipelinen selv har gjort

## Staging-flow
1. Import matcher på EAN mod `products` tabellen
2. Match → opdaterer `product_suppliers`; `review-checker` flagger matchede produkter med manglende data som `needs_review`
3. Ingen match → indsætter i `supplier_product_staging` med `status = 'pending_review'`
4. Admin reviewer i `/staging` UI:
   - Fuzzy navn-søgning via `fuzzy_product_search()` RPC
   - Actions: match til eksisterende produkt / opret nyt / afvis / genåbn / marker som set (needs_review)

## Matching-flow (cross-supplier produktoprettelse)
1. Kør `/matching` → "Kør matching" → `runMatchingEngine()` kører tre faser:
   - **EAN-fase**: Grupper staging-rækker med samme EAN på tværs af leverandører (høj konfidens)
   - **Fuzzy-fase**: `find_fuzzy_staging_matches()` RPC + union-find clustering (medium konfidens, ≥0.65 på normaliseret navn)
   - **Singles-fase**: Resterende rækker uden gruppe → enkelt-leverandør grupper
2. Admin gennemgår grupper i `/matching` UI:
   - Vælger navn (manuelt fra dropdown af leverandørnavne)
   - Sætter leverandørprioritet (priority 1 = tages fra først)
   - Bekræfter → "Opret produkt" → `createProductFromGroup()`
3. `createProductFromGroup()` opretter `products` (status: draft) + `product_suppliers` med priority
4. Staging-rækker sættes til `matched`

### normalize_for_matching() (v2, migration 062)
SQL-funktion der renser navne inden fuzzy-sammenligning. Samme regler i `lib/matching-normalize.ts` (bruges af `/api/matching/auto-confirm`) — ret begge steder:
- Fjerner farver (inkl. bøjninger og mørke-/lyse-), retning/side (venstre/højre/bagbord/styrbord), størrelsesord (lille/stor/S–XXL), ny/original, emballage (stk/pk/pakke) og fyldord (og/med/til/for …)
- Ens tal: `2,5` → `2.5`, `10 mm` → `10mm`, `10 x 20` → `10x20`, `Ø10` → `10`; tegnsætning fjernes
- **Talværn** (`matching_numbers()` + `numbers_compatible()`): to navne kan kun matche, hvis tallene i det ene er en delmængde af tallene i det andet. `"Ankerkæde 10mm"` vs `"Ankerkæde 12mm"` matcher ikke (gav 0,74 i lighed før), `"Fender 15x58"` vs `"Lalizas 70123 Fender 15x58"` gør. I auto-confirm sendes EAN-grupper med modstridende tal til manuel gennemgang

## Env Variables (.env.local)
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
CRON_SECRET=          # Bruges af verifyCronRequest() — sæt også i Vercel dashboard
ENGHOLM_API_KEY=      # Engholms produkt-API (header ApiKey) — importen fejler med klar besked, hvis den mangler
COMSTEDT_SFTP_HOST=   # Valgfri. Comstedts SFTP-login ligger normalt på leverandørrækken (ftp_*); bruges kun hvis den er tom
COMSTEDT_SFTP_USER=
COMSTEDT_SFTP_PASSWORD=
RESEND_API_KEY=       # Login-links, ordremails, påmindelser, "Gem kurv"
EMAIL_FROM=           # Valgfri. Afsender — standard "LoveSailing <no-reply@lovesailing.dk>" (domænet er verificeret i Resend)
SETTINGS_ENCRYPTION_KEY= # Valgfri. Krypterer app_settings (ellers afledt af SUPABASE_SERVICE_ROLE_KEY — skift = gemte nøgler skal indtastes igen)
GATEWAYAPI_TOKEN=     # Valgfri. SMS-login — sættes hellere på /admin/sms (GATEWAYAPI_REGION=eu for EU-konto, SMS_SENDER=afsendernavn)
NEXT_PUBLIC_SITE_URL= # Valgfri. Links i mails peger ellers på det domæne brugeren står på (fx kmb-nine.vercel.app)
```

## TODO — Udestående opgaver

### I gang / næste skridt
- [ ] **Kør matching** — åbn `/matching`, tryk "Kør matching", vurder grupperingskvalitet
- [ ] **Gennemgå match-grupper** — bekræft høj-konfidens grupper, opret draft-produkter
- [x] **Sync interval** — Kap-Horn sat til dagligt (migration 041)

### Fremtidige features
- [x] **Produktredigering** — `/products/[id]` inline-redigering (navn, beskrivelse, pris, billeder inkl. overtag leverandørbilleder, varianter, SEO). Kategorier vælges med `_category-picker.tsx` (chips, primær først, forslag fra `/api/products/category-options`). Variantkortene viser attributterne som chips og markerer tomme værdier med gult — en variant uden udfyldte attributter kan ikke skelnes i shoppen
- [x] **Checkout uden betaling** — `/checkout` → `POST /api/shop/orders` → `/checkout/bekraeftelse/[id]?t=` + admin `/admin/orders`
- [ ] **Betalingsudbyder** — Swedbank Pay bygget (`lib/shop/swedbankpay.ts` + `lib/shop/payment.ts`); afventer testadgang (Payee ID + access token) → testkøb → skift til produktion på `/admin/betaling`
- [x] **Handelsbetingelser-side** — `/handelsbetingelser` (forbrugeraftaleloven/købeloven: fortrydelse 14 dage inkl. standardformular og undtagelse for varer skåret i længde, reklamation 24 mdr., klage via Nævnenes Hus, persondata). Firmaoplysninger fra Butiksoplysninger; mangler CVR/adresse/e-mail, ser admin en advarsel på siden
- [x] **Kundelogin + levetid + påmindelser** — `/konto`, `/admin/lifecycle`, levetid på produkter
- [x] **Verificér lovesailing.dk i Resend** — afsender er `no-reply@lovesailing.dk` (`lib/shop/email.ts`)
- [x] **Salgsindsigt + AI-assistent** — `/admin/insights` og `/admin/ai` (se afsnit nedenfor)
- [x] **Egen AI-nøgle til butikken** — `/admin/ai-noegle` (kun ejere); krypteret i `app_settings`, fallback til `ANTHROPIC_API_KEY`
- [x] **Anthropic SDK 1.x** — `@anthropic-ai/sdk` 1.6 (API-version 2026-10-21: ingen `temperature`/`top_p`/`top_k`, nøglen sendes som `Authorization: Bearer`). AI-chat har server-side fallback ved afvisning
- [x] **SMS-udbyder** — GatewayAPI (`lib/shop/sms.ts`): token, konto (.com/.eu) og afsendernavn sættes af ejere på `/admin/sms` (krypteret i `app_settings` 'gatewayapi', fallback env `GATEWAYAPI_TOKEN`/`GATEWAYAPI_REGION`/`SMS_SENDER`), med test-SMS
- [x] **Import af gamle ordrer** — Ordrer → Importér gamle ordrer (`/admin/gamle-ordrer`): PDF med salgsbilag (én faktura pr. side, "Salgsbilag.pdf") læses i browseren med pdf.js (`pdfjs-dist/legacy/build/pdf.min.mjs` — den almindelige ESM-udgave fejler i Next' bundler; typer i `types/pdfjs-legacy.d.ts`). `lib/old-orders/invoice-parser.ts` (ren funktion, kolonner ud fra overskrifternes placering, fragtlinjer uden varenr., flersidede fakturaer, kontrol linjer+fragt = total). `lib/old-orders/import.ts`: varer kobles via EAN/varenr./leverandørens varenr.; mulige dubletter (samme total ±1 dag, fx den gamle webshops ordrer) vises ved siden af fakturaen med kunde, varer (navne slås op via produkt-id — den gamle webshops linjer har kun id/varenr./pris) og link, og `compareWithOrder()` vurderer samme handel (varer går igen eller samme kundenavn → fravalgt) / anden handel (anden kunde og ingen fælles varer → valgt) / uafklaret (fravalgt); ordrer gemmes som `source 'import'`, `order_number` = fakturanr. (kan ikke importeres to gange), betalt/afsluttet, `ordered_at` = bilagsdato, `customer_info.phone` fra Kundenr. hvis det er et telefonnummer (ellers ingen kobling til kundekonto). Fakturaerne har hverken e-mail eller telefon — kun Kundenr.
- [x] **Import af kassesalg (løssalg)** — samme side, "Kassesalg (CSV)": kassens journaludtræk (`Salg_Kronborg-*.txt`, semikolon, kan være delt i flere filer — kun første har overskriftslinjen; vælg alle på én gang). Læses i browseren (`lib/old-orders/pos-parser.ts`, ren funktion: én bon = DocNo, varelinjer + betalingslinjer, DocType 3 bon / 1 FAK / 2 KRE, returer = negativt antal). Udtrækket er ASCII — æøå er erstattet med mellemrum. `lib/old-orders/pos-import.ts`: `matchPosItems()` kobler kassens varenr. via leverandørens varenr. (uden foranstillede nuller / præfiks som `PM-`, foretrækker leverandøren der passer til varegruppen), EAN, vores/producentens varenr.; generiske knapper (TOVVÆRK, DIV, Skruer/Bolte A–O, gavekort) forbliver ukoblede. Gemmes som `source 'pos'`, `order_number` = `POS-<bonnr>` (idempotent), afsluttet/betalt, `ordered_at` = bonens tid (dansk tid → UTC), betalingsmåder i `payment_provider`, ingen lager/mails. Kundenr. der ligner et telefonnummer → `customer_info.phone` (knyttes ved SMS-login). Analysen viser ukoblede varer, der ligger i Nye varer (`findStagedPosItems()`, `supplier_product_staging.normalized_sku`). Genimport med "Opdatér koblinger" (`importPosReceipts(…, update)`) opdaterer varelinjerne på eksisterende bonner (uden `access_token`, så id/kvitteringslink/kundekobling bevares). Kassesalg skjules i `/admin/orders` (vis med `?kilde=pos`), i dashboardets ordretal og i dublet-tjekket for PDF-fakturaer
- [x] **Lagertræk ved salg (webshop)** — reservation ved ordre, træk ved afhentning, frigivelse ved annullering (`order_stock_apply`, migration 057)
- [x] **Eget lager justering** — lageroptælling med årsagskode og log (`/admin/inventory`)
- [x] **Staging batch-behandling** — opret/afvis mange ad gangen (`/admin/staging`)
- [ ] **Fragtleverandør** (DAO / GLS / PostNord eller samler som Shipmondo) — labels til ordrer og valg af pakkeshop/pakkeboks i kassen
- [x] **Indkøbsliste pr. leverandør** — `/admin/purchasing` (+ CSV pr. leverandør via `/api/purchasing/export`). Logik i `lib/purchasing.ts`: foretrukken (priority 1) → ellers billigst for det der skal bestilles (pris × max(antal, minimumsordre)); udgåede springes over; varianter i variantfamilier finder leverandør via det oprindelige produkt med samme EAN. "Markér som bestilt" pr. leverandør skriver `line_items[].ordered` (ref, antal, leverandør, tid, admin) på ordrelinjerne — trækkes fra det manglende antal; kan fortrydes. Opdateringer sker kun hvis ordren ikke er ændret siden læsning (optimistisk lås på `orders.updated_at`). **Pr. ordre** (`?visning=ordrer`): samme varer fordelt på ordrer med kunde, leveringsform og adresse — til bestilling med levering direkte til kunden via leverandørens B2B-portal; "Markér ordre som bestilt" pr. ordre. `markSupplierOrdered(supplier, by, { orderId?, lineKeys?, supplierRef? })`: flueben pr. vare (alle valgt fra start — fjern ved varer leverandøren ikke har) og leverandørens ordrenr. (`ordered[].supplier_ref`, vises under Bestilt). Ordrenumre linker til `/admin/orders?q=<ordrenr>`. Bestillinger sker manuelt i leverandørernes B2B-portaler. **Bestillingsoplysninger** pr. leverandør (`suppliers.ordering`, migration 073, `saveSupplierOrdering()`) vises øverst i hver leverandørs kort og redigeres samme sted: knap til B2B-portal, kundenr. (kopiér), bestillings-e-mail (mailto med varerne i brødteksten, `orderMailBody()`), telefon, frist, leveringstid, noter, og fremdrift mod minimumsordre/fragtfri. "Kopiér varenr. + antal" (`portalPaste()`, tab-separeret) til portalernes hurtigbestilling; "Kopiér adresse" ved levering direkte til kunden. Overblik øverst med én boks pr. leverandør (antal, værdi, under minimum, frist). Siden virker også før migration 073 (læser `ordering` med fallback). **Restordre og forventet hjemkomst** (`lib/supplier-availability.ts`, rene funktioner): Engholms negative lager = restordrekø → `extra_data.backorder_qty` (`backorderQty()`; `stockQty()` runder stadig til 0); forventet hjemkomst i `product_suppliers.in_stock_expected_date` fra Columbus (InStockExpected), Palbys lagerfil (InStockConfirmed før InStockBestGuess) og Kap-Horns lagerfil (First-Free) via `parseSupplierDate()`. Indkøb viser pr. vare `describeAvailability()` i Lev. lager (rød = for få, orange = restordre, dato i fortiden ignoreres), andre aktive leverandører med nok på lager (`alternatives` — valget skiftes ikke automatisk) og antal i overblikket. **Bestil til eget lager** (`stock_requests`, migration 081): øverst på Indkøb (`_stock-request.tsx`, søgning via `GET /api/stock-requests/search`, `POST /api/stock-requests`; genvej "+ Bestil til lager" på produktets Lagerbeholdning → `?bestil=<varenr>`). Lagerbestillinger lægges på samme linje som kundeordrernes varer (`stock_qty`/`stock_sources`, "Lager N stk" med ✕ fjern), samme leverandørvalg, og markeres som bestilt med samme knapper (Pr. ordre: kortet "Til eget lager", `orderId = STOCK`). Under Bestilt har de **Modtaget** (antal; færre = delvis levering, resten står som bestilt) → `receiveStockRequest()` lægger på `own_stock_quantity` (variant eller produkt) med `stock_adjustments` årsag 'received'; betinget opdatering forhindrer dobbelt modtagelse. Fortryd sætter dem tilbage til åbne. Uden migrationen vises siden som før
- [x] **Tilbud i shoppen efter reglerne for prismarkedsføring** — `lib/shop/offers.ts`. Kilde: kampagner af typen `individual` med status `active` og start-/slutdato; **alle kampagner oprettes og styres på `/admin/tilbud` ("Tilbud & kampagner", `_create-campaign.tsx`: tilbud / mængderabat / sæt, varer, rabat, datoer, status)**, som også viser pr. vare om tilbuddet vises og hvorfor ikke. Prissætning justerer kun salgsprisen (ingen kampagner/tilbudspris længere — siden er fra før salgsprisen fulgte leverandørernes vejl. pris), og Bundler & Kampagner (`/admin/bundles`) viderestiller hertil; gamle bundles (`record_type 'bundle'`) vises som sæt og styres via `is_active`. Regler (prismærkningsbekendtgørelsen § 9 a + Forbrugerombudsmandens retningslinjer 2022, pkt. 3–4), i `evaluateOffer()` (ren funktion):
  - **Førpris** = laveste pris i de 30 dage før start, inkl. tidligere tilbudspriser (fra `price_history` + kampagnerne)
  - Normalprisen skal have gjaldt **mindst 30 dage i træk** før start (prisændring eller tidligere tilbud starter forfra)
  - Varighed **højst halvdelen af normalprisperioden**; shoppen viser altid "Tilbud t.o.m. <dato>" (derfor må tilbud vare over 10 dage inden for den grænse) — kampagner uden slutdato vises ikke
  - Tilbudsprisen skal være lavere end førprisen. Rabat beregnes af den aktuelle normalpris (procent/kronebeløb); fast pris kun på varer uden varianter (`campaign_products.sale_price` bruges kun ved fast pris)
  - Opfyldes reglerne ikke, sælges varen til normalpris uden tilbudsvisning
  - Visning: kortet (`/api/products` → `offer`), produktsiden (Tilbud-mærke, pris, overstreget førpris, "Spar", slutdato) og variantvælgeren pr. udgave. `products.sale_price` bruges ikke af shoppen (Prissætnings "anvend priser" er fjernet)
  - **Restsalg** (pkt. 4.5, `clearanceStock()`): varer uden aktiv leverandør (alle `product_suppliers` udgået/inaktive) med ledigt eget lager må være nedsat til udsolgt — ingen slutdato/tidsgrænse, mærket "Restsalg", "så længe lager haves". Førpris og 30-dagesreglen gælder stadig. Tilbuddet forsvinder, når ledigt eget lager er 0
- [x] **Sæt og mængderabat i shoppen** — `lib/shop/deals.ts`: kampagner type `bundle_qty` (mindst N stk. af samme vare → procent/kronebeløb pr. stk./fast stykpris; tæller på tværs af varianter) og `bundle_kit` / bundles fra Bundler & Kampagner (`record_type 'bundle'`, `is_active`) (alle varer samlet → `kit_price` eller procent af summen). `applyDeals()` (ren funktion): sæt først, derefter mængderabat på resten; en enhed får aldrig begge; sætrabatten fordeles i øre på varerne, så ordrelinjerne deles (`cart_id#…`) og stykpriserne summer præcis. **Al kurvberegning går gennem `priceCart()`** (`lib/shop/cart-pricing.ts`: normalpris → tilbud → sæt/mængde) — bruges af `POST /api/shop/cart/price` (kurv/kasse viser rabatlinjer via `useCartDeals()`) og `POST /api/shop/orders` (kurven gemmer stykprisen før sæt-/mængderabat; den sammenlignes, rabatten lægges på; linjer får `deal`). Produktsiden viser mængderabat og sæt med "Læg sættet i kurven". "Spar"/"normalt X kr." kun når enkeltpriserne har gjaldt 30 dage og ingen er på tilbud (pkt. 8–9, `claimAllowed()`). Aktiveres (status/datoer, slutdato valgfri) på `/admin/tilbud`
- [x] **Kategoriknapper + kategori-hero** — kategorigrids (forsiden, bådtypesider, `/kategorier`, underkategorier) viser kun navnet i en knap (`_category-tile.tsx`, `ls-btn ls-catbtn`). **Fold-ud med underkategorier** (`_category-grid.tsx`, forsiden/bådtypesider/`/kategorier`): klik på en kategori med underkategorier (pil i knappen) åbner et mist-panel i fuld bredde under knappens række, så rækkerne nedenunder skubbes ned — underkategorier med varer og antal + "Se alt i … →" (lille link, ikke knap); Esc/Luk lukker, Ctrl/⌘-klik åbner kategorisiden. Antal kolonner måles i browseren (auto-fill). Data via `gridCategories()` (`lib/shop/categories.ts`, `?baad=` følger med). Kategoriens billede (`categories.image_url`) er et **hero-billede i bredformat** (fx 1920 × 600) øverst på kategorisiden med navy-toning; underkategorier bruger kategoriens. Upload under Sortiment → Kategorier (`POST /api/categories/[id]/image` → Storage `product-images/categories/…`). Afventer grafikerens billeder
- [x] **Bådtyper med billede** — forsidens Sejlbåd/Motorbåd er billedknapper (billedet som baggrund, navy toning), og billedet er hero på `/sejlbaad` og `/motorbaad`. Sættes i Sortiment → **Bådtyper** (`POST/DELETE /api/boat-types/[slug]/image` → Storage `product-images/boat-types/…`). Gemmes i `store_settings.data.boats` (`lib/shop/boat-settings.ts`, ingen ny migration) — Butiksoplysninger fletter i samme række, så de ikke overskriver hinanden. Uden billede: farvet felt med ikon som før
- [x] **Forsiden** — under "Hvilken båd har du?" vises de `TOP_CATEGORIES` (8) kategorier med flest varer som knapper. **Kampagne-banner** i hero'ens højre side (til højre for tekst og knapper; mobil: under teksten) (`lib/shop/banners.ts` `pickFrontpageBanner()`): én af de kørende kampagner med flueben "Vis på forsiden" (`/admin/tilbud`, `_frontpage-banner.tsx`: flueben, bannertekst, billede via `POST /api/campaigns/[id]/banner`), tilfældigt valgt ved hver visning. Kørende = `isLive()` (status Aktiv + datoer; gamle sæt: `is_active` + `starts_at/ends_at`); tilbud kræver slutdato og mindst én vare, der faktisk vises med tilbud. Banneret linker til `/kampagne/[id]` (kampagnens varer — tilbud kun dem med gyldigt tilbud). Uden migration 080 vises intet banner. Er ingen kampagne sat på forsiden, vises et **eksempel-banner** (`DummyBanner`, stiplet kant, mærket "Eksempel") — kun mens kodeordet før lancering er slået til (`siteGateEnabled()`), så det forsvinder af sig selv ved lancering. Kortdata hentes med `fetchCards()` (`lib/shop/product-cards.ts`)
- **Fremtidsplaner** står på dashboardet (`ROADMAP` i `app/admin/(dashboard)/page.tsx`, adskilt fra opsætningsstatus `STEPS`): automatiske bestillinger, eget POS-system, kampagnekataloger som PDF (bygget på kampagnemodulet: kampagnens varer til tryk eller digital udgivelse — større opgave, ikke nu). Hold listen opdateret, når noget bliver aktuelt eller færdigt
- [ ] **Eget POS-system** (fremtidsplan — admind er droppet) — scan (kamera/Bluetooth-scanner → EAN-opslag), kurv via `priceCart()`, kort (først terminal ved siden af + markér betalt/sidste 4 cifre, senere Swedbank Pay-terminal via nexo Retailer-protokollen på lokalnettet), kontanter, kasserapporter X/Z, kvittering, returer, lagertræk. Tjek først om butikken er omfattet af Skattestyrelsens krav til digital salgsregistrering
- [ ] **Automatiske bestillinger pr. leverandør** (fremtidsplan) — opsætning pr. leverandør (fx hver aften) der samler indkøbslisten og sender den. **Afklares først:** hvordan hver leverandør modtager bestillinger (e-mail, CSV/Excel, portal, EDI/API), tidsfrist, minimumsordre/fragtfri grænse, og om varer bestilt markeres så de ikke bestilles igen
- [x] **Fuzzy match udvidelse** — flere fyldord/farver/størrelser, ens talformat og talværn (migration 062, `lib/matching-normalize.ts`)

## Checkout-flow
- Kurv ligger i `localStorage` (`ls_cart`); linje-id er `produktId` eller `produktId__variantId`
- `POST /api/shop/orders` genberegner pris via `priceCart()` (`lib/shop/cart-pricing.ts`: variant `sales_price` ?? produkt `sales_price` → gældende tilbud → sæt-/mængderabat) og fragt (`lib/shop/shipping.ts`) — stol aldrig på klientens pris. 409 = priser ændret / vare utilgængelig (klienten retter kurven), 503 = databasefejl
- Betaling: `online` = **Swedbank Pay** (Checkout v3.1, redirect; kort/MobilePay) eller `pickup` = betal ved afhentning. Opsætning på `/admin/betaling` (kun ejere; token + Payee ID krypteret i `app_settings` 'swedbankpay', fallback env `SWEDBANK_PAY_TOKEN`/`SWEDBANK_PAY_PAYEE_ID`/`SWEDBANK_PAY_ENV`). **Testmiljø: online betaling vises kun for admins** (`onlinePaymentAvailable(forAdmin)`), produktion: for alle
  - Flow: ordre oprettes → `startPayment()` (POST /psp/paymentorders, `payment_reference` = paymentOrder-id) → Swedbanks betalingsside → `completeUrl`/`cancelUrl` = `/checkout/betaling/[id]?t=` → `syncPayment()` (GET ?$expand=paid) → `payment_status` unpaid → **authorized** (reserveret) / paid (Sale) / failed / cancelled. Kortets maskedPan gemmes via `rememberCard(source 'online')`. Ordrebekræftelse sendes først ved reservation (`lib/shop/order-email.ts`). Callback `POST /api/shop/payments/swedbank` stoler ikke på indholdet — slår op og kalder `syncPayment()`. **Prøv igen** (retursiden): `startPayment()` lukker først ordrens forrige betaling med Abort (`abortPaymentOrder()`, PATCH via operationens href) — er den nået at blive betalt, registreres det, og kunden sendes til kvitteringen (`AlreadyPaidError`) i stedet for at få en ny betaling. Alle kald sender `Session-Id` (ny UUID) og ved oprettelse `Forwarded: for=<kundens IP>`. Gennemgået mod developer.swedbankpay.com/checkout-v3/ (payment-request, validate-status, capture, cancel, abort, callback)
  - **Træk ved levering:** admin "Sendt til kunden" / "Afhentet" / status Afsluttet → `captureOrderPayment()` (capture-operationen); Annulleret → `cancelOrderPayment()`. Fejler Swedbank, ændres ordrens status ikke (fejlen vises øverst). Hændelser logges i `payment_events` (migration 070)
  - **Varelinjer (orderItems):** `toOrderItems()` laver Swedbanks varelinjer (øre, moms 2500, fragt som SHIPPING_FEE) ved oprettelse, capture og reversal. Summer linjerne ikke præcis til beløbet, sendes ingen linjer — et køb blokeres aldrig af dem
  - **Refundér** (`/admin/orders`, betalt Swedbank-ordre → "Refundér…", `_refund-form.tsx` → `refundOrderPayment()`): vælg antal pr. linje og evt. fragt; beløbet beregnes på serveren ud fra ordrens priser og afvises, hvis det overstiger Swedbanks `remainingReversalAmount`. Reversal via operationens href. Refunderet antal gemmes som `line_items[].refunded_qty`, refusionen logges i `payment_events` ('refunded': beløb, linjer, fragt, årsag, admin) og vises på ordren. Fuld refusion (status Reversed) → `payment_status 'refunded'`. Flueben "Læg varerne tilbage på eget lager" lægger til `own_stock_quantity` med `stock_adjustments` årsag 'returned'. Delvise refusioner trækkes ikke fra salgsanalysen
- Betal ved afhentning kræver login (alle kunder, der er logget ind — `payAtPickupEligible`; admin kan spærre en kunde i `/admin/customers`) + afhentning i butik — tjekkes på serveren. Uden login kan man vælge det i kassen; knappen "Log ind og bestil" sender en til login (kurven bevares). Valg af "Afhentning i butikken" vælger betal ved afhentning, hvis der ingen betaling er valgt
- Uden online betaling skal kunden logge ind for at bestille (betal ved afhentning); kun en spærret konto ser knappen låst
- Afhentningsflow i `/admin/orders`: Ny → Klar til afhentning (mail til kunden, én gang) → Afhentet og betalt
- **Plukliste og pakkesedler** (`/admin/udskriv?ordrer=<id,id>&vis=begge|plukliste|pakkesedler&priser=1`, `app/admin/(print)/` — eget layout uden admin-menuen, kræver admin; `lib/packing.ts`): uden `ordrer` = alle åbne ordrer (Ny/Under behandling, ikke kassesalg). Ordrer har knappen "🖨 Plukliste og pakkesedler (N)" øverst og "Udskriv pakkeseddel" pr. ordre. Udskrives på A4 fra browseren (`@page`, hver pakkeseddel på egen side). **Plukliste** (`buildPickList()`, ren): samme vare på flere ordrer = én linje med fordeling, sorteret efter primær kategori → navn (ingen hyldeplacering), billede, varenr., EAN, lager: reserveret / bestilt hos leverandør / mangler. **Pakkeseddel** (`slipLines()`, ren): butik (Butiksoplysninger), kunde/levering, varer (refunderet trukket fra), priser valgfrit (gaver), returinfo. "Eftersendes" sættes automatisk ved varer, der hverken er reserveret eller bestilt, og kan rettes med flueben før udskrift (CSS `group-has-[:checked]`, fluebenene printes ikke) — bestilt-men-ikke-reserveret markeres ikke, fordi modtagelse af kundeordrers varer ikke opdaterer `reserved_qty`
- **Kortreference** (`lib/payment-refs.ts`, migration 068): ved "Afhentet og betalt" kan kortets sidste 4 cifre (fra terminalens kvittering) indtastes → `orders.payment_card` + `customer_payment_refs`. Kunder → "Find kunde via kort" (sidste 4, evt. første 6) viser "Er det en af disse?". Hele kortnummeret gemmes/accepteres aldrig (`parseCardInput()` afviser det). `rememberCard()`/`fromMaskedPan()` er klar til eget POS og Swedbank Pay (maskedPan)
- Lager: ny ordre reserverer min(antal, ledigt) pr. linje (`line_items[].reserved_qty`); resten skal bestilles hos leverandør (vises i admin). Afsluttet → træk fra beholdning, annulleret → frigiv, genåbnet → reservér igen. Én transaktion pr. ordre med rækkelåse, idempotent via `orders.stock_state`
- Butiksoplysninger (navn, CVR, adresse, kontakt, åbningstider, leveringstid, returfragt): `getStore()` / `getStoreSettings()` i `lib/shop/store.ts` (tabel `store_settings`, redigeres på `/admin/butik`, falder tilbage til standardværdier). Bruges af handelsbetingelser, sidefoden (`app/(shop)/_footer.tsx`), kvittering og ordremails
- Kvittering kræver `orders.access_token` i URL (kunden er ikke logget ind)
- E-mails via Resend (`lib/shop/email.ts`) — sendes kun hvis `RESEND_API_KEY` er sat
- **Admin-login:** `/login` → e-mail → magic link `/login/bekraeft?token=` → knap → cookie `kmb_admin` (session i `admin_sessions`, 14 dage). Ejere opretter/deaktiverer admins på `/admin/admins`. Kan mailen ikke sendes, logges linket i serverloggen (Vercel) som nødadgang
- **`middleware.ts` (Node.js-runtime) kræver admin-session på alt under `/api`**, undtagen `/api/shop/*`, `/api/cron/*` (egen Bearer), `/api/auth/login`, `/api/health` og `GET /api/products?shop=1`. Nye offentlige ruter skal lægges under `/api/shop/`. **Forsvar i dybden:** hver admin-rute begynder desuden med `const denied = await requireAdmin(); if (denied) return denied` (`lib/api-admin.ts`) — Next.js har haft middleware-bypass-sårbarheder. Nye admin-ruter skal have begge dele
- **Kodeord før lancering** (`lib/site-gate.ts`): middleware sender besøgende på shoppens sider til `/adgang`, til de har tastet koden (cookie `ls_preview`, 30 dage; store/små bogstaver ligegyldige). Koden står kun som SHA-256 i koden. Admins (logget ind) slipper igennem. Ikke omfattet: `/admin`, `/login`, `/adgang`, `/afmeld`, alt under `/api` (egne regler — shop-API, cron og betalings-callbacks virker), statiske filer. Env `SITE_PASSWORD` overstyrer koden, `SITE_PASSWORD=off` slår den fra. **Ved lancering:** `SITE_GATE_ENABLED = false`
- Server actions går ikke gennem middleware — kald selv `isAdmin()` (`lib/admin-auth.ts`)
- **Redigering fra shoppen:** er man logget ind som admin, viser produktsiden (`/produkt/[id]`) en "✏️ Rediger produkt"-knap → panel (`_admin-edit.tsx`) med navn, brand, pris, status, kategorier (første = primær; forslag hentes først når panelet åbnes, via `GET /api/products/category-options`) og beskrivelser. Gemmer kun ændrede felter via `PATCH /api/products/[id]`
- **Kategorisider:** `/kategorier` og bådtypesiderne viser kun de overordnede kategorier fra Sortiment → Kategorier (`getCategoryTree()` i `lib/shop/categories.ts`, i `sort_order`). `/kategorier/<kategori>` viser underkategorierne (`categories.subcategories`, kun dem med varer) som fliser + alle kategoriens varer; `/kategorier/<kategori>/<underkategori>` filtrerer på begge navne (`/api/products?category=A&category=B` = alle skal passe). Fælles liste i `kategorier/_listing.tsx`. **Filtre i venstre side** (`kategorier/_filter-sidebar.tsx`, på mobil bag "Filtrér"): `lib/shop/facets.ts` henter hele kategoriens varer + aktive varianter, oversætter værdier til den definerede stavemåde (`canonicalValue`), tæller pr. værdi med de andre valgte filtre og finder varerne — en vare passer på egenskaber, hvis én variant har alle valgte værdier (rød + L). Sortering og sidedeling sker i appen; kortene hentes via `/api/products?ids=` (maks 100). URL: `f_<egenskab>` (flere), `brand` (flere), `min_price`/`max_price`, `in_stock=1` Store/små bogstaver tæller ikke (`spellings` i træet — gamle produkter har fx "Komfort Ombord", træet "Komfort ombord"; `.overlaps()` pr. gruppe). Oprydning foreslår den rigtige stavemåde først (kilde `stavemåde`, med i "Brug alle sikre forslag"). Gamle links til en underkategori viderestilles; navne uden for træet virker stadig som side, men står ikke i oversigten. Produktsidens brødkrumme viser underkategorien
- **Forsiden → bådtype → kategori:** forsiden viser Sejlbåd / Motorbåd (`/sejlbaad`, `/motorbaad`, `app/(shop)/_boat-categories.tsx`). Hver viser kategorierne, hvis `categories.boat_types` indeholder bådtypen (styres i Sortiment → Kategorier; tom = begge), sorteret efter `sort_order`. Kategorilinks får `?baad=`: brødkrumme via bådtypen, og produkter hvis `products.boat_type` kun er den anden bådtype skjules (`/api/products?boat_type=`). `lib/shop/boat-types.ts`
- **Min båd-profil:** vælger en besøgende Sejlbåd/Motorbåd, huskes det i browseren (`localStorage` `ls_boat_profile`, `inferred: true` — `lib/shop/boat-storage.ts`). Bådtypesiden og kurven viser `BoatPrompt` (`app/(shop)/_boat-prompt.tsx`): "Har du en sejlbåd? Giv den navn og længde" — kun e-mail kræves. Ikke logget ind → login-link med `purpose: 'boat'` og `next=/min-baad?gem=1`; efter klik gemmer Min båd båden på kontoen (`PUT /api/shop/boat`, tabel `shop_user_boats`, migration 069). Logget ind → gemmes direkte. Skjules når båden er gemt, linket er sendt, eller "Ikke nu" (30 dage)
- **Ingen "Fra"-priser (`lib/shop/variant-pricing.ts`, `splitOutlet()`):** et produkts pris er dets egen salgspris, ellers den pris flest varianter deler (uafgjort → laveste). Varianter med en anden pris er **outlet-varer**: de tæller ikke i kortets pris (`/api/products` → `display_price`, `outlet_count`; kortet viser "Outlet"-mærke), vises adskilt under variantvælgeren som links til `/produkt/[id]?variant=<id>`, der viser varianten som et selvstændigt produkt (eget navn med attributter, variantens pris, kurvlinje `produktId__variantId`, link tilbage). Deler ingen varianter en pris og produktet har ingen egen, er der ingen outlet (laveste vises). Variant-egenskaber der er *filtre på tværs af produkter* (ikke valg under ét produkt) styres i Sortiment → Søgefiltre
- **Shop-søgning (`/soeg`)** kalder `/api/products`-handleren direkte med `shop=1&search=` — samme søgning som admin: navn, varenr., bestillingsnr., EAN, producentens varenr. (`manufacturer_sku`, `original_number`), brand, leverandørens varenr./navn, variant-EAN/stregkoder
- **Produktsiden viser brand, ikke leverandør** (leverandører er intern viden). "Producentens varenr." = `manufacturer_sku`, ellers `original_number` hvis kilden er producenten — aldrig leverandørens varenr.
- **Prisudvikling på produktsiden** (`lib/shop/price-history.ts` + `produkt/[id]/_price-chart.tsx`): trinvis kurve over salgsprisen de seneste 90 dage (`PRICE_WINDOW_DAYS`) fra `price_history` (migration 058 — logges ved hver prisændring; før logningen startede kendes prisen ikke). Følger den pris kunden ser: outlet-varianten, produktets egen pris, ellers en variant med normalprisen. Viser pris nu, **laveste pris de seneste 30 dage** (prismærkningsreglerne ved prisnedsættelse) og laveste/højeste i perioden, krydshår med tooltip og en tabel med ændringerne. `buildPriceSeries()` er en ren funktion. Streames ind med Suspense
- **Shop-hastighed:** produktsiden henter produkt, varianter og admin-tjek samtidig (`cache()` deler opslaget med metadata) og streamer "Flere i …" ind bagefter; `loading.tsx` på produkt- og kategorisider. Kategorier slås op via `getCategoryCounts()` (`lib/shop/categories.ts`, RPC fra migration 063 med fallback) — hent aldrig alle produkters kategorier til appen (Supabase giver kun 1000 rækker pr. kald). Kategorisiden kalder `/api/products`-handleren direkte i stedet for over HTTP

## Designguide (shoppen)
Shoppen (`app/(shop)`) følger grafikerens designguide v5 — **læs `docs/designguide.md` før du ændrer eller bygger noget i shoppen.** Levende udgave med de rigtige komponenter på `/designguide` (kun admins, `app/(shop)/designguide/_guide.tsx`). Kort:
- **Farver:** kun `--kmb-white` #FFFFFF, `--kmb-offwhite` #FEFEFE, `--kmb-navy` #1A2543, `--kmb-mist` #E7EBF1 (+ afledte `--ink-2/3`, `--line`). Statusfarver (`--stock`/`--warn`/`--danger`) kun til status. Ingen orange/accentfarver
- **Skrift:** H1–H2 Playfair Display, alt andet Source Sans. Størrelser via tokens `--fs-h1`…`--fs-h6`, `--fs-body` (16), `--fs-small` (14 = mindste tekst) — tablet/mobil skifter automatisk. Vægte 400/600/700
- **Hvor guiden ikke er detaljeret nok, følges kronborgmarinebaadudstyr.dk** (butikkens nuværende site) — dog uden runde hjørner og uden orange
- **Knapper:** én type — hvid, navy tekst, 1 px navy kant, 0 px hjørner, padding 15/26, 14 px fed versaler med 1 px spatiering; hover navy med hvid tekst. Klassen `ls-btn` (de gamle knapklasser deler reglerne); `ls-on-dark` vender farverne på navy
- **Sektionsoverskrift:** `ls-section-header` = lille Playfair 14 px versaler med 3 px spatiering + "Se alle" som `ls-btn`. **Produktkort:** centreret, lyst nederste felt, pris "249,00 kr.", knap "Tilføj til kurv", mærkat øverst til højre
- **0 px hjørner**, kun let skygge på produktkort; sektioner som fuldbredde-bånd (`ls-section--mist` / `ls-section--navy`)
- Alle værdier er tokens øverst i `app/(shop)/shop.css` — skriv aldrig hex, px-skriftstørrelser eller border-radius direkte. Admin (`/admin`) er ikke omfattet

## Kundekonto & levetid
- Login uden adgangskode: `/konto` → `POST /api/shop/auth/request` (e-mail eller telefon) → mail med `/konto/login?token=` → knap → server action `verifyLogin` → cookie `ls_session`
- Linket kræver et klik på siden (mail-scannere må ikke bruge engangstokenet). Tokens 30 min, maks 5 pr. time pr. kunde
- Telefon-login: SMS via GatewayAPI (`POST https://gatewayapi.{com|eu}/rest/mtsms`, `Authorization: Token …`). Token gemmes før afsendelse; fejler SMS'en eller er GatewayAPI ikke sat op, sendes linket til kundens e-mail (og tokenets kanal sættes til 'email', så kun den bekræftede kanal knytter ordrer)
- Ved login knyttes gamle ordrer til kunden via `link_orders_to_shop_user()` — kun via den kanal kunden har bekræftet
- Importerede ordrer: sæt `ordered_at` (købsdato), `email` og/eller `customer_info.phone`, `line_items[].product_id` = vores produkt-UUID
- Levetid: `products.expected_lifespan_months` (+ `lifespan_note`). Forfald = `ordered_at` + levetid (view `customer_product_lifecycle`)
- `/admin/lifecycle` sender påmindelser (kun samtykke + e-mail, én gang pr. kunde/ordre/produkt). Afmelding via `/afmeld?t=`

## Salgsanalyse & AI-assistent
- Prishistorik logges automatisk af triggere (`price_history`, migration 058) — grundlag for prisfølsomhed
- `sales_lines` (view) folder alle ordrelinjer ud; annullerede/refunderede udelades; varianter under et overprodukt tælles som overproduktet (`family_id`)
- `lib/ai/analytics.ts`: wrappers om `analytics_*()` + simuleringer (`simulatePriceChange`, `simulateBundle` → ren `bundleScenarios`). Elasticitet estimeres med log-log-regression og bruges kun hvis pålidelig (≥4 mdr., ≥5 % prisvariation), ellers antagelse -1,2 — antagelserne returneres altid
- `lib/ai/tools.ts`: værktøjer til modellen (kun læsning/beregning) med egen inputvalidering (input streames og valideres ikke af API'et)
- `POST /api/ai/chat`: manuel værktøjsløkke med streaming (SSE) via `client.beta.messages.stream`, model `claude-opus-5-5`, effort `high`, `fallbacks: 'default'` (beta `server-side-fallback-2026-07-01` — afviser Opus, kører API'et selv svaret på en anden model; før sidste `fallback`-blok gemmes kun tekst, `echoContent()`), cache på systemprompt og historik. Samtaler gemmes i `ai_messages` som rå content-blokke (append-only — thinking-blokke skal sendes uændret tilbage). Dato sendes i brugerens tur, ikke i systemprompten (cache)
- Nøgle: `anthropicClient()` (`lib/ai/key.ts`) — butikkens egen nøgle fra `/admin/ai-noegle` (AES-256-GCM via `lib/secrets.ts`, testes mod Anthropic før den gemmes), ellers `ANTHROPIC_API_KEY`. Bruges af AI-chat og produkttype-/kategoriforslag
- Viden: systemprompt = grundinstruks + branchekendskab (`lib/ai/knowledge.ts`, i koden) + butikkens egen viden (`ai_knowledge.id='shop'`, redigeres på `/admin/ai-viden`). Cache-breakpoint på sidste blok — cachen brydes kun når butikkens viden ændres

## Vigtige kodningsmønstre

### SSE import route (standard skabelon)
```typescript
export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function GET(request: Request) {
  const encoder = new TextEncoder()
  let ctrl: ReadableStreamDefaultController<Uint8Array> = null!
  const stream = new ReadableStream({ start(c) { ctrl = c } })
  const send = (data: object) => ctrl.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`))
  ;(async () => {
    try { await importXxx(send, options) }
    catch (e) { send({ stage: 'error', message: String(e), ... }) }
    finally { ctrl.close() }
  })()
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } })
}
```

### Cron route (standard skabelon)
```typescript
import { verifyCronRequest } from '@/lib/cron-auth'
export async function GET(request: Request) {
  if (!verifyCronRequest(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // ...
}
```

### FTP download (standard)
```typescript
async function downloadFile(client: ftp.Client, remotePath: string): Promise<Buffer> {
  const chunks: Buffer[] = []
  const writable = new Writable({ write(chunk, _, cb) { chunks.push(chunk); cb() } })
  await client.downloadTo(writable, remotePath)
  return Buffer.concat(chunks)
}
```
