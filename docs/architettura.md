# EDILCONTROL — Architettura

Documento tecnico della versione 1 (demo interattiva) e della predisposizione per
la versione reale su Supabase + Vercel.

## 1. Panoramica

| Livello | Demo (oggi) | Versione reale (predisposta) |
|---|---|---|
| UI | Next.js 16 App Router, React 19, Tailwind 4, shadcn/ui | invariata |
| Logica di dominio | `src/features/**`: funzioni pure `(db, input, ctx) => ActionResult` | stesse regole replicate nelle RPC PostgreSQL |
| Dati strutturati | `LocalStorageRepository` (JSON versionato, chiave `edilcontrol:db`) | PostgreSQL Supabase, tabelle con `organization_id` e RLS |
| File | `IndexedDbBlobRepository` | Supabase Storage, bucket privati |
| Identità | selettore di ruolo **simulato** (`edilcontrol:session`) | Supabase Auth + `profiles.user_id` (**attivo** con `NEXT_PUBLIC_DEMO_MODE=false`) |
| Autorizzazione | matrice permessi nel browser (`src/lib/permissions`) | policy RLS + controlli nelle funzioni `SECURITY DEFINER` |

Le pagine (`src/app/(app)/**/page.tsx`) sono Server Components minimi che esportano
`metadata` e montano un componente client. Tutto lo stato vive nello store client
(`src/store/app-store.ts`, `useSyncExternalStore`): nessun dato passa dal server
nella demo, quindi il deploy su Vercel è di fatto statico.

## 2. Flusso dei dati nella demo

```
componente → useActions().run(azione, input)
           → azione pura (features/…) valida input, permessi, regole
           → nuovo DemoDatabase immutabile + audit log + notifiche
           → store → LocalStorageRepository.save() → re-render
```

- **Versionamento.** `schemaVersion` nel documento; all'avvio il repository applica le
  migrazioni in sequenza e rifiuta un documento più recente dell'app.
- **Validazione.** Ogni input passa da schemi Zod (`src/lib/validation/schemas.ts`)
  sia nei form (React Hook Form) sia nelle azioni.
- **Sincronizzazione tra schede.** L'evento `storage` ricarica lo store se un'altra
  scheda modifica i dati.
- **File.** Foto e documenti stanno in IndexedDB; in localStorage resta solo il riferimento.
  Le immagini vengono ridimensionate prima del salvataggio.
- **Ripristino.** `appStore.resetDemo()` svuota localStorage e IndexedDB e ricarica il seed.

## 3. Regole di magazzino

La giacenza **non è un campo**: è la somma dei movimenti per prodotto e magazzino.

- Tipi: `carico`, `acquisto`, `scarico` (consumo in cantiere), `trasferimento`, `reso`,
  `reso_fornitore`, `rettifica`.
- Nessun movimento può portare una giacenza sotto zero (controllo prima della scrittura).
- **Idempotenza**: ogni movimento generato da un processo ha una `operationKey` univoca;
  ripetere l'operazione non crea un secondo movimento.
  - movimento manuale: `manual:{uuid}`; consumo diretto: `consumo:{uuid}`;
  - operazione: testata `op:{uuid}`, righe ordinate per articolo `op:{uuid}:line:{n}`;
  - riga di rapportino: `report:{id}:line:{lineId}` (scritta all'invio del rapportino);
  - consegna richiesta: `request:{id}:delivery:{uuid}:{itemId}`;
  - ricevimento ordine: `order:{id}:delivery:{uuid}:{itemId}`.

  Il client genera solo l'UUID (`useOperationKey`); prefisso e parti fisse li aggiunge il server, che rifiuta
  qualunque chiave non UUID (`EC_CHIAVE`) e confronta le chiavi solo per uguaglianza.
- **Approvare** una richiesta materiali non muove la merce; solo la **consegna** (anche
  parziale) crea lo scarico. Il **ricevimento** di un ordine crea il carico `acquisto`.
- I materiali "già in cantiere" in un rapportino sono registrati ma non toccano il magazzino.
- **Stessa chiave, contenuto diverso = errore.** Se una `operationKey` esiste già ma prodotto, quantità, tipo o
  magazzini sono diversi, `applyMovements` rifiuta l'intera scrittura: un movimento registrato non viene mai
  sostituito né modificato.

### Modello v3 (schema demo versione 3 e migrazioni 0005–0007)

Dominio locale e schema SQL applicano le stesse regole (migrazioni `20261210000005`–`…07`, vedi § 4 e § 5).
Non ci sono ancora schermate dedicate.

- **Magazzini con tipo** (`Warehouse.kind`): permanenti `principale` e `deposito`; temporanei `furgone`,
  `squadra`, `cantiere`. I temporanei hanno sempre un responsabile; il furgone può avere targa (maiuscolo, senza
  spazi) e collegamento al mezzo (categoria veicoli); il magazzino di cantiere ha il suo cantiere, uno solo aperto
  per cantiere. `isMain` resta per compatibilità (vero solo per `principale`). Chiusura solo a giacenza zero; il
  principale non si chiude. I menu esistenti propongono solo i magazzini permanenti attivi.
- **Ubicazioni** (`WarehouseLocation`): due livelli al massimo, padre nello stesso magazzino, nome unico tra
  fratelli senza distinzione di maiuscole. `ProductLocation` dice dove si trova un articolo in un magazzino (una
  riga per coppia): la giacenza resta per magazzino. `Product.location` resta come «Nota ubicazione (vecchia)».
- **Operazioni** (`StockOperation`, numerate `MOV-AAAA-NNN`): testata con più righe; ogni riga è un movimento con
  `operationId`; chiavi `op:{uuid}` e `op:{uuid}:line:{n}` (righe ordinate per articolo), come sul server. Atomiche, idempotenti, articoli duplicati
  rifiutati (`src/features/inventory/operations.ts`).

  | Operazione | Movimento | Da → A | Obbligatorio |
  |---|---|---|---|
  | carico | `carico_iniziale` | → permanente | |
  | acquisto | `acquisto` | → permanente | fornitore |
  | trasferimento | `trasferimento` | permanente → permanente | |
  | affidamento | `affidamento` | permanente → temporaneo attivo | responsabile |
  | rientro | `rientro` | temporaneo → permanente | |
  | consumo | `scarico_cantiere` | temporaneo → cantiere | cantiere dell'operazione |
  | rettifica | `rettifica` | un solo magazzino | motivo |
  | reso_fornitore | `reso_fornitore` | permanente → | fornitore |
  | reso_cantiere | `reso_cantiere` | cantiere → permanente | entro il netto consegnato |

  Il consumo resta `scarico_cantiere`: i costi di cantiere continuano a basarsi su quel tipo.
- **Permessi** (`stock.<tipo>`): titolare tutto; capocantiere consumo e rientro dai temporanei dei suoi cantieri o
  di cui è responsabile, reso dei suoi cantieri, **nessun affidamento** finché il titolare non risponde alla
  domanda 2; operaio solo consumo dai temporanei di cui è responsabile o del suo cantiere, sul suo cantiere e a
  suo nome. Carico, acquisto, trasferimento, rettifica e reso a fornitore: solo titolare.
- **Migrazione 2→3** dei dati locali: tipo dei magazzini da `isMain`, nuove collezioni vuote, movimenti invariati.
  I movimenti precedenti non hanno `operationId`/`employeeId` (si leggono come `null`). La migrazione 3→4 è
  riservata al modulo Sopralluoghi.

## 4. Modello dati (Supabase)

Migrazioni in `supabase/migrations/`, da applicare in ordine:

1. `…0001_schema.sql` — tabelle, chiavi esterne, vincoli `CHECK`, indici.
2. `…0002_security.sql` — funzioni di supporto, RLS su ogni tabella, bucket e policy Storage.
3. `…0003_functions.sql` — trigger (`updated_at`, audit, numerazione), funzioni RPC.
4. `…0004_security_hardening.sql` — messa in sicurezza (vedi § 5, "Migrazione 0004").
5. `20261210000005_magazzino_v3.sql` — tipi di magazzino, ubicazioni, operazioni, nuove colonne dei movimenti.
6. `20261210000006_integrita_registro.sql` — registro immutabile, chiavi, costi riservati, visibilità (§ 5).
7. `20261210000007_operazioni_magazzino.sql` — RPC delle operazioni e dell'anagrafica dei magazzini.

Tabelle principali (tutte con `organization_id`): `organizations`, `profiles`,
`employees`, `sites`, `site_assignments`, `site_issues`, `activities`, `warehouses`,
`suppliers`, `products`, `stock_movements`, `daily_reports` (+ `_workers`, `_works`,
`_materials`, `daily_report_incidents`), `photos`, `material_requests` (+ righe,
consegne), `purchase_orders` (+ righe, ricevimenti), `procurement_events`, `equipment`,
`equipment_assignments`, `documents`, `expenses`, `notifications`,
`notification_reads`, `audit_logs`, `document_counters`.

Scelte rilevanti:

- `profiles.user_id` è nullable e punta ad `auth.users`: i profili del seed non hanno
  un login. Le colonne "autore" puntano a `profiles(id)`.
- Gli **infortuni** sono in una tabella separata (`daily_report_incidents`) con policy
  dedicate: li vedono solo l'autore del rapportino e il titolare.
- `stock_movements` ha `unique (organization_id, operation_key)` e `quantity > 0`; dalla 0005 anche
  `operation_id`, `employee_id`, `client_recorded_at` (ora del dispositivo, solo informativa) e
  `seq bigint generated always as identity`: l'ordine di registrazione, crescente nell'ordine di commit grazie al
  lock dei movimenti (§ 5). L'API legge "dopo l'ultimo `seq`".
- **Magazzino v3**: `warehouses.kind` ∈ `principale | deposito | furgone | squadra | cantiere` (stessi valori di
  `WarehouseKind` in TS) con `active`, `closed_at`, `responsible_employee_id`, `plate`, `site_id`, `equipment_id`
  e i vincoli del dominio (responsabile dei temporanei aperti, targa solo furgoni, un principale aperto, un
  magazzino di cantiere aperto per cantiere, mezzo della categoria veicoli). `warehouse_locations` (due livelli,
  padre nello stesso magazzino garantito da FK sulla terna organizzazione‑magazzino‑id, nome unico tra fratelli)
  e `product_locations` (una per articolo e magazzino, ubicazione dello stesso magazzino). `stock_operations` è
  la testata delle operazioni (`unique (organization_id, number)` e `(organization_id, operation_key)`).
- Numerazione progressiva per anno (`RAP-2026-001`, `RIC-…`, `ORD-…`, `MOV-…`) assegnata da
  trigger o RPC con un upsert atomico su `document_counters`: nessun doppione in concorrenza.
  Tre cifre fino a 999, poi il numero intero (`…-1000`, nessun troncamento); anno di `Europe/Rome`.
- Tipi TypeScript generati in `src/types/database.ts` (`npm run db:types`).

## 5. Sicurezza

**Nella demo non c'è sicurezza reale**: tutto gira nel browser e chiunque può
cambiare ruolo o modificare localStorage. I permessi servono a mostrare le schermate
giuste per ogni ruolo.

Nella versione reale:

- **RLS attiva su tutte le tabelle**, nessun accesso per `anon`. Ogni policy filtra per
  `organization_id = auth_org_id()`: nessun accesso tra organizzazioni.
- Funzioni di supporto `SECURITY DEFINER` con `search_path` fissato:
  `auth_profile_id()`, `auth_org_id()`, `auth_role()`, `auth_employee_id()`,
  `has_role(...)`, `can_access_site(site)`, `can_edit_report(id)`, `can_view_report(id)`,
  `storage_path_allowed(path, bucket)`.
- Visibilità per ruolo:
  - **titolare**: tutta l'organizzazione;
  - **capocantiere**: i cantieri di cui è responsabile o a cui è assegnato; niente
    fornitori, costi, ordini;
  - **operaio**: il proprio cantiere, le proprie attività; nessun rapportino altrui.
- **Le scritture critiche passano solo da RPC** (`SECURITY DEFINER`, verificano ruolo e
  cantiere): `stock_movements` non ha policy di insert, quindi un client non può creare
  movimenti direttamente.

  | RPC | Effetto |
  |---|---|
  | `register_stock_movement(p_movement)` | movimento manuale (consumo, carico, rettifica…) |
  | `submit_daily_report(p_report)` | invia il rapportino e crea gli scarichi, una volta sola |
  | `review_daily_report(p_report, p_decision, p_reason)` | presa in carico / approvazione / rifiuto |
  | `update_site_status(p_site, p_status, p_progress)` | stato e avanzamento cantiere |
  | `update_activity_progress(...)` | stato, avanzamento e ore di un'attività |
  | `deliver_material_request(...)` | consegna (anche parziale), un movimento per riga |
  | `receive_purchase_order(...)` | ricevimento merce con DDT, carico `acquisto` |
  | `stock_levels()` | giacenze dei magazzini visibili all'utente |
  | `register_stock_operation(p_operation)` | operazione a più righe (carico, scarico, trasferimento, affidamento, rientro, consumo, reso, rettifica, storno) |
  | `create_warehouse(p_warehouse)` / `close_warehouse(p_warehouse)` | crea un magazzino; chiude un magazzino a giacenza zero |
  | `set_warehouse_responsible(p_warehouse, p_employee)` | cambia il responsabile di un temporaneo |
  | `create_location(...)` / `set_product_location(...)` | ubicazioni (due livelli) e ubicazione di un articolo |
  | `product_costs()` / `movement_costs(p_after_seq)` / `employee_costs()` | costi, solo titolare |

  Il controllo di giacenza avviene dentro la transazione, dopo il lock dei movimenti
  dell'organizzazione e il lock `FOR UPDATE` sulle righe dei prodotti, così due consumi
  simultanei non possono mandare sotto zero.
- **Audit log** via trigger sulle tabelle rilevanti e dentro le RPC (`write_audit`).
- **Storage**: bucket privati `site-photos` (5 MB) e `documents` (10 MB); percorso
  `{organization_id}/{site_id|generale}/…` verificato dalle policy. Download con URL
  firmati a scadenza breve.
- **Chiavi**: nel browser solo `NEXT_PUBLIC_SUPABASE_ANON_KEY`. La service role non ha
  mai il prefisso `NEXT_PUBLIC_` e non è usata dall'app.
- Password gestite da Supabase Auth (mai salvate dall'app); nessun dato sensibile nei log.

### Migrazione 0004 — messa in sicurezza

- **Colonne di workflow protette da trigger** (`*_00_guard`): quantità consegnate e
  ricevute, stati di consegna, revisione dei rapportini e numerazione si modificano solo
  dentro le funzioni `SECURITY DEFINER` (`is_privileged_context()`), mai via API.
- **Richieste materiali**: righe modificabili solo da titolare (richiesta in attesa o
  approvata) o dal capocantiere richiedente (propria richiesta in attesa, cantiere
  accessibile); l'operaio mai. `quantity_approved` solo dal titolare. Testata: cantiere,
  richiedente e numero immutabili; il richiedente può solo modificare note/scadenza/priorità
  o annullare; il titolare segue transizioni di stato esplicite.
- **Segnalazioni**: scrittura solo sui cantieri accessibili; `resolved_by`/`resolved_at`
  impostati dal sistema.
- **Rapportini**: modificabili solo in bozza; stato, revisione e numero solo tramite RPC.
  Un rapportino respinto torna bozza con `reopen_daily_report(id)` (solo l'autore).
- **Integrità tra organizzazioni**: 74 FK composite `(organization_id, colonna)` →
  `(organization_id, id)`; `notification_reads` verificata da trigger. Valgono anche per
  service_role e SQL Editor.
- **Cancellazione di un'organizzazione**: vietata salvo consenso esplicito
  (`set_config('edilcontrol.allow_org_delete', 'on', true)` nella stessa transazione);
  elimina tutti i dati. Le FK in RESTRICT sono diventate NO ACTION e l'audit non scrive
  durante la cascata, così la cancellazione non fallisce a metà.
- **Privilegi**: `anon` non ha alcun privilegio su tabelle e funzioni; `authenticated` ha
  solo i comandi per cui esiste una policy (tabelle scritte solo da RPC: sola lettura;
  `document_counters`: nessuno); `EXECUTE` solo su RPC e funzioni usate dalle policy.
  I privilegi predefiniti per oggetti futuri sono revocati: **ogni nuova migrazione deve
  concedere esplicitamente** i privilegi alle tabelle e funzioni che crea.

### Migrazioni 0005–0007 — magazzino v3 e blindatura del registro

Regola assoluta: nessun movimento può essere perso, modificato o cancellato; i dati riservati non arrivano a chi
non li deve vedere.

- **Registro immutabile.** Trigger `BEFORE UPDATE OR DELETE` (per riga) e `BEFORE TRUNCATE` (per istruzione) su
  `stock_movements`, `stock_operations` e `audit_logs` sollevano **sempre** un errore, anche per `service_role` e
  per il proprietario nel SQL Editor. Unica eccezione: la `DELETE` a cascata di un'organizzazione già eliminata
  con `edilcontrol.allow_org_delete = 'on'`. Le correzioni si fanno con nuovi movimenti (storno, rettifica).
  **Limite**: il proprietario del database può ancora disattivare i trigger (`ALTER TABLE … DISABLE TRIGGER`,
  `session_replication_role = replica`) o ripristinare un backup. Per questo serve anche il **backup esterno**
  del registro (pacchetto 10): i trigger proteggono dagli errori e dai client, non da chi possiede il database.
- **FK del registro in NO ACTION.** `stock_movements.user_id`, `supplier_id` e `audit_logs.profile_id` erano
  `ON DELETE SET NULL` (la cancellazione di un profilo avrebbe riscritto il registro). Resta solo la cascata
  dall'organizzazione. Profili, dipendenti, fornitori, magazzini e articoli **non si cancellano**: nessun
  privilegio né policy di `DELETE` (le policy "for all" sono diventate `insert` + `update`); si disattivano
  (`active = false`, stato `non_attivo`, `close_warehouse`). L'interfaccia non offriva già "Elimina" per queste
  anagrafiche (fornitori: "Disattiva fornitore"; articoli e dipendenti: stato attivo/non attivo).
- **Rapportini**: una bozza con movimenti collegati (riaperta dopo un rifiuto) non si cancella.
- **Audit**: `audit_row` salva `details = {old, new}`; inserimenti in `stock_movements`, `stock_operations`,
  `warehouses`, `warehouse_locations` e `product_locations` sono registrati.
- **Ordine dei movimenti.** Ogni RPC che scrive movimenti esegue come prima istruzione
  `pg_advisory_xact_lock(hashtext('mov:' || org))`, poi blocca gli articoli `FOR UPDATE` in ordine di id: i
  movimenti di un'organizzazione si registrano uno alla volta e `seq` cresce nell'ordine di commit.
  **Ordine dei lock (0017/0018):** chi prende entrambi prende `lav:` (lavori degli operai, 0018) **prima** di
  `mov:`; nessuna funzione prende `lav:` dopo `mov:` (controllo da catalogo in `db:verify`).
- **Consumi solo da materiale affidato (0017).** Uno `scarico_cantiere` parte solo da un magazzino temporaneo
  attivo (furgone, squadra, magazzino del cantiere) ammesso da `_consume_allowed` nel contesto (`rapportino`,
  `consumo`, `lavoro`); replica TS in `src/lib/domain/allowed-sources.ts`, con matrice di coerenza in
  `db:verify`. Il movimento conserva `user_id` (chi esegue, sempre `auth_profile_id()`) ed `employee_id` (chi ha
  usato il materiale). Nel consumo capocantiere e operaio indicano solo sé stessi; il titolare indica una persona
  attiva. Le altre operazioni (affidamento, rientro…) non hanno questa regola. I resi del rapportino ricostruiscono
  origine e utilizzatore dai movimenti immutabili, mai dal client. Le consegne delle richieste sono affidamenti al
  magazzino del cantiere. «Affida e consuma» (titolare) registra affidamento + consumo, anche a più righe, in una
  transazione con una sola chiave (`affcons:{k}:aff` / `:con`).
- **Lavori degli operai (0018).** Tabelle `work_entries`, `work_entry_events` (cronologia append-only) e
  `report_save_requests` (registro immutabile dei salvataggi atomici): solo lettura via RLS (titolare, autore,
  capocantiere del cantiere; `report_save_requests` nessuna policy), nessuna scrittura diretta; UPDATE, DELETE e
  TRUNCATE di eventi e richieste rifiutati da trigger. Scritture solo da quattro RPC SECURITY DEFINER:
  `register_work_entry` (operaio o capocantiere assegnatario dell'attività e assegnato al cantiere; autore da
  `auth_profile_id()`/`auth_employee_id()`, magazzino ammesso nel contesto `lavoro`), `update_work_entry` (solo
  l'autore, da «da verificare» o «da correggere», non collegato), `review_work_entry` (conferma o richiesta di
  correzione: titolare o capocantiere del cantiere) e `save_daily_report_with_work(p, ids, key)`.
  Ogni azione scrive **un** evento con `seq = event_seq + 1` (riga del lavoro `FOR UPDATE`), unique
  `(organization_id, event_key)` e `(work_entry_id, seq)`. Chiavi: dal client `lav:` `lavmod:` `lavrev:` + UUID;
  dal server `link:{lavoro}:{seq}` / `unlink:{lavoro}:{seq}`. Stessa chiave e stesso `content_hash` = duplicato,
  hash diverso = `EC_CHIAVE`. `save_daily_report_with_work` in **una** transazione: lock `lav:`, lock `rep:{id}`,
  idempotenza su `report_save_requests` (hash di rapportino + elenco ordinato dei lavori), `save_daily_report` (id
  definitivo letto dal risultato), collegamenti e scollegamenti con eventi, riga della richiesta; qualsiasi errore
  annulla tutto. Un rapportino con lavori collegati non cambia cantiere e non si elimina (`guard_report_work_links`).
  La disponibilità dei materiali dichiarati si controlla solo all'invio del rapportino (`submit_daily_report`).
  **Client (pacchetto 7c).** Il mapper legge `work_entries` e `work_entry_events` (solo le colonne concesse; gli
  eventi diventano le `reviews`, azioni tradotte con `WORK_EVENT_ACTION`). Registrazione, correzione e verifica
  passano da `register_work_entry` / `update_work_entry` / `review_work_entry` (`remote-commands.ts`, solo online,
  chiave UUID del modulo riusata a ogni nuovo tentativo). Il rapportino si salva con `save_daily_report_with_work`
  (comando di coda omonimo, payload congelato all'accodamento: stessa chiave e stessi byte al reinvio). Se il
  server risponde «funzione inesistente» (PGRST202, o 42883 col nome della funzione) il comando ripiega su
  `save_daily_report` con lo stesso `p` e l'interfaccia avvisa che i lavori non sono collegati; nessun altro
  errore attiva il ripiego. `EC_CHIAVE` (stessa chiave, dati diversi) mostra «Questo invio è già partito con dati
  diversi» con «Nuova chiave e rileggi dal server». Restano fuori: foto dei lavori (Storage), lavori in coda
  offline, stato «In verifica» (solo demo).
- **Righe storiche del rapportino** (scaricate prima della 0017 con chiave non canonica, es. `:submit:`): restano
  bloccate come prima (quantità e rimozione → `EC_STATO`); l'invio le salta.
- **Chiavi non dirottabili.** Il client invia solo un UUID; il server verifica il formato e aggiunge il prefisso.
  Confronti esatti (le consegne e i ricevimenti usavano `LIKE`). In `_post_movement` una chiave esistente con
  articolo, quantità, tipo o magazzini diversi è `EC_CHIAVE`; identica restituisce il movimento esistente. Un
  `23505` sulla chiave da una transazione concorrente diventa "duplicato".
- **Il server decide**: `unit_cost` (dall'articolo o dalla riga d'ordine), `user_id` (`auth_profile_id()`),
  `occurred_at` (`now()`). Dal client conta solo `client_recorded_at`, informativo.
- **Permessi uguali al TS** (`stockOperationPermission`): `register_stock_movement` solo per i tipi storici
  (titolare tutti; capocantiere consumo e reso dei propri cantieri); **l'operaio non scarica via RPC** (dichiara i
  materiali; consuma solo con `register_stock_operation` dai propri temporanei). Il reso da cantiere è limitato
  al netto consegnato a quel cantiere ovunque (`_post_movement`). Le regole sui tipi di magazzino sono quelle di
  `validateDraftStructure`.
- **Codici d'errore stabili**: `EC_GIACENZA`, `EC_PERMESSO`, `EC_DATI`, `EC_CHIAVE`, `EC_STATO`, all'inizio del
  messaggio (`raise exception using errcode = 'P0001'`). Il client li legge con `parseServerError`.
- **Visibilità.** `can_access_warehouse(w)`: titolare tutto; capocantiere i permanenti più i temporanei dei suoi
  cantieri o di cui è responsabile; operaio solo i temporanei di cui è responsabile o del suo cantiere. Un
  movimento (o un'operazione) è visibile se il cantiere è nullo o accessibile **e** ogni magazzino indicato è
  permanente o un temporaneo accessibile **e**, se non riguarda un cantiere, l'utente consulta il magazzino
  (titolare, capocantiere) oppure il movimento tocca un suo temporaneo (`can_see_movement`; stessa regola in
  `movementScope`). L'ultima condizione conserva la regola esistente per l'operaio, che non vede i movimenti
  interni tra magazzini fissi. `stock_levels()` restituisce totali completi solo per i magazzini visibili
  (filtrare i movimenti darebbe giacenze sbagliate).
- **Costi riservati.** `products.unit_cost`, `stock_movements.unit_cost` ed `employees.hourly_cost` non sono
  leggibili da `authenticated` (SELECT concesso colonna per colonna, senza i costi). Il titolare li legge con
  `product_costs()`, `movement_costs(p_after_seq)` ed `employee_costs()` (`SECURITY DEFINER`, solo `admin`).
  **Pacchetto 3**: le letture usano elenchi espliciti di colonne, mai `select *` (rifiutato su queste tabelle);
  le colonne aggiunte in futuro vanno concesse esplicitamente.
- **Magazzini e ubicazioni solo via RPC**: `create_warehouse`, `close_warehouse` (solo a giacenza zero, sotto lo
  stesso lock dei movimenti; il principale non si chiude), `set_warehouse_responsible` (in audit),
  `create_location`, `set_product_location`. Via API il titolare modifica solo nome, codice, indirizzo e targa.
- **`register_stock_operation`**: testata e righe in una transazione, righe ordinate per articolo, articoli
  duplicati rifiutati, reinvio identico → `duplicate: true`. Per affidamento o consumo verso un cantiere senza
  magazzino di cantiere aperto (`site_id` senza magazzino), il server lo crea con responsabile il capocantiere
  del cantiere. Restituisce `{ id, number, duplicate, movements }`.
- **Storage**: un file collegato a una riga di `documents` (o di `photos`) non si cancella finché la riga
  esiste. La cancellazione logica di un documento lascia quindi il file al suo posto.
- **Funzioni**: tutte quelle di `public` revocate a `PUBLIC` e `anon` (nessuna eseguibile da anon); ad
  `authenticated` solo RPC e funzioni usate dalle policy.

### Verifica senza progetto Supabase

`npm run db:verify` applica i privilegi predefiniti di Supabase, poi le migrazioni e il seed in **PGlite** (PostgreSQL in
WebAssembly) con schemi `auth`/`storage` simulati, poi impersona utenti diversi e
controlla RLS e RPC. Esito: [verifiche.md](verifiche.md). **PGlite non è Supabase**:
PostgREST, Auth e Storage reali non sono coinvolti, quindi un collaudo sul progetto
reale resta necessario. Lo stub include `service_role` con `BYPASSRLS`, come in Supabase.
PGlite ha una sola connessione: la concorrenza vera (lock e `seq`) è stata provata a parte su un
PostgreSQL 16 locale (vedi verifiche.md).

## 6. Codice Supabase nell'app

- `src/lib/supabase/client.ts` — client browser (`createBrowserClient`, chiave anon).
- `src/lib/supabase/server.ts` — client server (`createServerClient`, cookie via
  `await cookies()`), marcato `server-only`.
- `src/repositories/supabase/supabase-repository.ts` — `SupabaseDataRepository` (lettura, § 6ter),
  `SupabaseWriter` (scritture, § 6quater), `supabaseCommands()` con le chiamate RPC tipizzate,
  `SupabaseBlobRepository` per Storage (non ancora collegato).
- `src/repositories/supabase/server-errors.ts` — errori EC_* e di rete tradotti in messaggi in italiano.
- `src/store/remote-commands.ts` — lista bianca delle scritture e payload delle RPC.

## 6bis. Autenticazione (Supabase Auth)

Attiva quando `NEXT_PUBLIC_DEMO_MODE=false`. Senza URL e chiave Supabase l'app resta
bloccata sulla pagina di accesso: non ricade mai sul selettore simulato.

| File | Ruolo |
|---|---|
| `src/proxy.ts` + `src/lib/supabase/proxy.ts` | rinnovo della sessione a ogni richiesta (`getClaims()`), redirect a `/login?next=…` senza sessione, da `/login` all'app con sessione |
| `src/app/(app)/layout.tsx` + `src/lib/auth/session.ts` | seconda verifica sul server: utente + profilo attivo letto via RLS; account senza profilo → schermata "Account non abilitato" |
| `src/lib/auth/actions.ts` | Server Action `signIn`, `signOut`, `requestPasswordReset`, `updatePassword` (ognuna verifica da sé) |
| `src/app/(auth)/…` | pagine `/login`, `/password-dimenticata`, `/aggiorna-password` |
| `src/app/auth/confirm/route.ts` | link email (invito, recupero): `token_hash`+`type` oppure `code` |
| `src/lib/auth/paths.ts` | percorsi pubblici e `safeRedirectPath` contro gli open redirect (test in `tests/auth-paths.test.ts`) |

- Il ruolo arriva da `profiles` (RLS), lo store usa quel profilo come utente corrente e il
  selettore di ruolo è sostituito dal menu utente (Cambia password, Esci).
- **Dati dal database** (§ 6ter): nessuna copia nel browser. Scrivono sul server solo magazzino e rapportini
  (§ 6quater); tutto il resto risponde «Disponibile a breve».
- Messaggi d'errore che non rivelano se un'email esiste.

Configurazione Supabase (Authentication):
1. **URL Configuration** → Site URL = dominio dell'app; Redirect URLs: `https://<dominio>/auth/confirm`
   (e `http://localhost:3000/auth/confirm` per lo sviluppo).
2. **Email Templates** → nei modelli *Invite user* e *Reset password* usare
   `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite` (rispettivamente
   `type=recovery`): il link porta a `/aggiorna-password`.
3. Disattivare le registrazioni libere; invitare gli utenti e collegarli a `profiles.user_id`.

## 6ter. Lettura dal database (modalità Supabase)

Con `NEXT_PUBLIC_DEMO_MODE=false` lo store (`src/store/app-store.ts`) usa `SupabaseDataRepository`
(`src/repositories/supabase/supabase-repository.ts`) al posto di `LocalStorageRepository`. Collaudo passo per
passo: [collaudo-supabase.md](collaudo-supabase.md).

- **Mapper condiviso** `src/repositories/supabase/mappers.ts`: `toRows` (dominio → righe, usato da
  `scripts/generate-seed-sql.ts`) e `fromRows` (righe → `DemoDatabase`). Il test di andata e ritorno
  (`tests/supabase-mappers.test.ts`) garantisce che seed e app usino la stessa mappatura.
- **Mai `select *`**: ogni lettura usa `COLUMNS[tabella]`. I costi non leggibili dalle tabelle diventano
  `null` (`unitCost`, `hourlyCost`: valore assente, mostrato come «—»); il titolare li legge con
  `product_costs()`, `movement_costs(p_after_seq)` ed `employee_costs()`.
- **Paginazione**: `range` a pagine di 1000 righe (limite `max-rows` di PostgREST), anche per le funzioni
  che restituiscono tabelle; tutte le letture partono in parallelo. Un errore su una qualsiasi tabella fa
  fallire la lettura: mai dati parziali.
- **Giacenze**: `DemoDatabase.stockLevels` da `stock_levels()`. `stockIndexOf(db)` (e quindi `getStock`) le
  usa quando ci sono: chi non è titolare riceve solo una parte dei movimenti, quindi le giacenze non si
  ricalcolano sommando i movimenti ricevuti.
- **Aggiornamento** (pagina visibile):
  - ogni 30 s, in modo incrementale: movimenti con `seq` maggiore dell'ultimo letto (più i loro costi per
    il titolare), audit con `id` maggiore dell'ultimo, notifiche successive all'ultima (`created_at`, `id`);
    più le giacenze da `stock_levels()`;
  - ogni 60 s e al ritorno sulla finestra (`focus`, `visibilitychange`): anche tutte le altre tabelle per
    intero (anagrafiche, cantieri, rapportini, richieste, ordini…);
  - se cambiano i cantieri o i magazzini visibili, movimenti e notifiche si rileggono per intero;
  - un aggiornamento alla volta; se fallisce restano i dati già letti e la striscia lo segnala.
  La striscia «Database aziendale» mostra «Aggiornato alle hh:mm».
- **Nulla nel browser**: niente `saveSync`, niente sessione simulata, niente IndexedDB
  (`ReadOnlyBlobRepository`). Se nel browser c'è ancora `edilcontrol:db`, l'app si ferma e propone di
  scaricare una copia (JSON con foto e documenti in base64), poi la cancella.
- **Errore di lettura**: schermata «Impossibile caricare i dati dal server» con **Riprova**; mai i dati demo.
- **Scritture**: `dispatch` (sincrona) risponde «Disponibile a breve» senza toccare lo stato; scrivono solo i
  comandi in lista bianca con `dispatchRemote` (§ 6quater). `syncAlerts` è disattivato; «Ripristina dati
  demo» è nascosto.
- **Collezioni senza tabella**: `workEntries` vuota, chiusure dei residui assenti, `counters` vuoto
  (numerazione sul server). Foto e documenti senza file finché Storage non è collegato.

## 6quater. Scritture verso il database (pacchetto 4a)

`appStore.dispatchRemote(action, input, command)` e, nei componenti, `useActions().runAsync` (con `pending`
per disattivare i pulsanti). In modalità locale equivalgono a `dispatch`/`run`.

1. **Una scrittura alla volta.** Lo stesso comando con lo stesso input già in corso restituisce la stessa
   promessa: un doppio clic fa una sola chiamata. Un altro comando riceve «Attendi la conferma della
   registrazione in corso».
2. **Validazione locale.** L'azione di dominio gira sui dati letti solo per validare, con gli stessi messaggi
   della demo. Con un errore il server non viene chiamato. Il risultato dell'azione non entra mai nello stato.
3. **Invio.** `RemoteCommand.send` costruisce il payload dal risultato validato e chiama la RPC, oppure
   insert/update dove le policy RLS lo consentono (solo `products`, senza chiedere la riga indietro).
   - Errori del server: `RemoteWriteError` con il messaggio EC_* in italiano (anche 42501 e 23505).
   - Nessuna risposta: «Connessione assente: nulla è stato registrato. Riprova.».
4. **Ricarica mirata.** Dopo la conferma: `refresh("rapido", tabelle)`. Si rileggono movimenti nuovi
   (`seq`), audit, notifiche, giacenze e le sole tabelle del comando (`products` e i costi degli articoli
   per il titolare; `stock_operations`; le tabelle di ordini, richieste o rapportini). Solo allora compare
   «Registrato…».

**Lista bianca** (`REMOTE_COMMANDS`):

| Azione (validazione) | Server |
|---|---|
| `createProduct` / `updateProduct` (disattivazione = `active=false`) | insert/update su `products`; `unit_cost` solo da qui |
| `createLocation` / `setProductLocation` | `create_location` / `set_product_location` (senza schermata) |
| `registerStockOperation` | `register_stock_operation` |
| `registerManualMovement` | `scarico_cantiere` → `register_stock_movement` (`mode: manuale`); gli altri tipi → `register_stock_operation` (carico_iniziale→carico) |
| `registerConsumption` | `register_stock_movement` (`mode: consumo`) |
| `receiveOrder` / `deliverRequest` | `receive_purchase_order` / `deliver_material_request` |
| `saveReportDraft` / `submitReport` | `save_daily_report` (migrazione 0008) / `submit_daily_report` |

**Payload.**
- Le chiavi sono solo l'UUID di `useOperationKey`, uguale per tutti i reinvii dello stesso modulo; il
  prefisso lo aggiunge il server.
- I movimenti non inviano mai costo, autore o data.
- Gli id nuovi li genera il client: articolo, rapportino (`newId` del modulo), righe di lavorazioni e
  materiali.

**`save_daily_report(p jsonb)`** (`supabase/migrations/20261210000008_salva_rapportino.sql`). È una sola
transazione per testata, operai, lavorazioni, infortunio e materiali, ed è idempotente sugli id del client.
Gira come `SECURITY DEFINER`, quindi rifà esplicitamente le regole della 0004:
- solo titolare e capocantiere, solo sui cantieri accessibili e solo sulle proprie bozze;
- un rapportino respinto viene riaperto;
- un rapportino inviato o approvato → `EC_STATO`;
- numero, stato e autore li decide il server;
- le righe materiali già scaricate non cambiano e non si tolgono (`EC_STATO`): per correggere serve un
  movimento. Per questo `submit_daily_report` non deve mai registrare rettifiche dei consumi.

Verificata in `db:verify` (sezione «Rapportino salvato con save_daily_report»).

Tutto ciò che non è in lista bianca risponde «Disponibile a breve». Restano fuori anche le foto.

## 6quinquies. Coda offline (pacchetto 4b)

In cantiere il telefono resta senza campo, la pagina si chiude, il token scade: nessuna operazione di magazzino o
del rapportino deve andare persa o essere registrata due volte.

**Cosa passa dalla coda.** Consumo in cantiere e scarico manuale (`register_stock_movement`), movimenti manuali e
operazioni di magazzino (`register_stock_operation`), salvataggio e invio del rapportino (`save_daily_report`,
`submit_daily_report_once`, migrazione 0012). Articoli, ricevimenti degli ordini e consegne delle richieste
funzionano solo online, come nel pacchetto 4a.

**Registro dei comandi** (`src/store/outbox/commands.ts`): nome del comando → funzione che lo invia. La coda conosce
solo il nome e il payload, costruito quando l'operazione viene registrata (dopo una chiusura della pagina lo stato
simulato non esiste più). Per togliere `register_stock_movement` (pacchetto 7) basta cambiare la sua riga lì e il
comando di dominio in `remote-commands.ts`.

**Archivio.** IndexedDB `edilcontrol-outbox`, separato da quello delle foto (`src/store/outbox/idb-storage.ts`):
una voce per operazione con `operationKey`, comando, payload, `clientRecordedAt`, tentativi, ultimo errore e stato.
Le voci appartengono a un utente (id profilo): le invia solo una sessione dello stesso utente. L'uscita dall'account
non cancella la coda (chiede conferma se non è vuota); anche la chiusura della pagina chiede conferma. Alla prima
registrazione si chiama `navigator.storage.persist()`; se il browser lo nega, la pagina «Invii in attesa» lo dice.

**Ciclo di una voce** (`src/store/outbox/outbox.ts`):
1. l'azione di dominio valida in locale, sui dati del server più le voci ancora in coda (due consumi senza campo
   contano la stessa giacenza; l'invio di un rapportino si valida sulla bozza in coda). Questo stato serve solo a
   validare: non si mostra mai;
2. la voce si scrive in IndexedDB **prima** di chiamare il server;
3. invio con la stessa `operationKey` a ogni tentativo; esce dalla coda **solo** con la conferma del server, anche
   come «duplicato».

| Errore | Esito |
|---|---|
| rete, timeout (20 s), HTTP 5xx, `40001`, `40P01`, `57014` | resta in coda; l'invio si ferma (l'ordine non si salta) |
| 401, `PGRST301`/`PGRST303`, JWT scaduto | resta in coda; «Accedi di nuovo per inviare» |
| `P0001` con `EC_*`, `23514`, `42501` | **rifiutata**: non si reinvia mai da sola; resta visibile finché l'utente non la corregge («Correggi e rinvia», stessa chiave) o la annulla |
| altro (es. migrazione non applicata) | resta in coda; dopo 5 tentativi **richiede attenzione** (in rosso, con il messaggio), non viene mai scartata |

**Quando riparte.** All'avvio, all'evento `online`, con «Riprova ora» e con un timer di 30 s; dopo un fallimento
l'attesa raddoppia fino a 5 minuti. Un solo invio alla volta anche tra più schede (`navigator.locks`; in mancanza,
un mutex nella scheda): dentro il lock la coda si rilegge, quindi una voce già inviata da un'altra scheda non
riparte. Le voci partono nell'ordine di registrazione; una rifiutata ferma solo le voci successive dello stesso
rapportino.

**Interfaccia.** Intestazione: «N in attesa di invio» (giallo), «N rifiutate» (rosso), «Accedi di nuovo».
Pagina `/invii-in-attesa` con il dettaglio. In Magazzino › Movimenti e nell'elenco dei Rapportini le voci in coda
compaiono a parte, con l'etichetta «In attesa di invio» o «Rifiutata»: giacenze ed elenchi restano quelli confermati
dal server, e un modulo inviato senza campo mostra «Salvato sul telefono», mai «Registrato».

**Ora del dispositivo.** `register_stock_operation` e `register_stock_movement` ricevono `client_recorded_at`
(l'ora in cui l'operazione è stata registrata sul telefono), distinta da `occurred_at` (arrivo al server).

**Migrazione 0012.** `submit_daily_report` non era idempotente: un reinvio dopo una risposta persa riceveva
«già inviato» e sarebbe risultato rifiutato. `submit_daily_report_once(p_report, p_operation_key)` registra la chiave
in `report_submissions` nella stessa transazione: stessa chiave → `duplicate: true`; chiave su un altro rapportino →
`EC_CHIAVE`. `report_submissions` è un registro immutabile come `stock_movements` (UPDATE, DELETE e TRUNCATE
bloccati, salvo la cancellazione a cascata dell'organizzazione con consenso esplicito), senza accesso dalle API.
Verificata in `db:verify` (sezione «Invio del rapportino idempotente»).

**Limite: niente service worker.** L'app non si apre senza rete: riaprendo la pagina in modalità aereo il browser
mostra la sua pagina «nessuna connessione». La coda parte solo se la pagina era già aperta (alla ripresa della
rete, con l'evento `online` o il timer) oppure alla riapertura con la rete. Le operazioni registrate restano
comunque sul dispositivo. L'apertura offline (PWA con service worker) è un lavoro separato.

**Test.** `tests/outbox.test.ts` (fake-indexeddb e server finto: rete, 401, duplicato, rifiuto, ordine, due schede,
utenti, consumo offline con reinvio doppio, «richiede attenzione»), `tests/outbox-classify.test.ts`,
`tests/dispatch-queue.test.ts`.

## 6sexies. Magazzino: ubicazioni, operazioni a righe, inventario iniziale, categorie

**Operazioni a righe.** Il magazzino registra con `OperationDialog` (`src/components/magazzino/operation-dialog.tsx`):
- una testata (tipo, da → a, cantiere, fornitore, DDT, motivo) e più righe di articoli;
- un passo «Controlla» prima della conferma.

Le scelte sono pure e testate in `src/features/inventory/operation-lines.ts`:
- un articolo ripetuto si unisce alla riga esistente;
- la disponibilità di ogni riga si calcola nel magazzino di prelievo, al netto delle righe precedenti dello stesso articolo;
- i magazzini proposti dipendono dal tipo e dal ruolo; quelli non visibili non compaiono.

L'invio passa da `registerStockOperation`. Con Supabase è il comando `stock.operation` della coda offline: una sola `operationKey` per tutta l'operazione.
- Numero e data del DDT fornitore finiscono in `document_ref`, nel formato «DDT 123 del 05/12/2026».
- `movement-dialog.tsx` resta solo per «Correggi e rinvia» delle voci `stock.manual` già in coda.

**Movimenti.** La scheda Movimenti raggruppa per operazione: numero MOV, tipo, autore, data, da → a, righe espandibili. I movimenti senza operazione (rapportini, consegne, ordini, storico) restano righe singole.

**Scorta minima.** La scorta minima si confronta con la giacenza dei soli magazzini fissi (`principale`, `deposito`). Il materiale affidato a furgoni e squadre è mostrato a parte («In affidamento») e non copre la scorta.
- In TypeScript: `permanentStock` e `lowStockProducts`.
- In SQL: l'avviso di `_post_movement`, migrazione 0013.

**Ubicazioni.** Il ProductDialog ha la sezione «Dove si trova»: per ogni magazzino fisso, un'ubicazione e una sotto-ubicazione, con «+ Nuova» in linea.
- Scrive con `locations.create` e `locations.product`.
- I percorsi («Magazzino › Scaffale › Ripiano») vengono da `src/features/inventory/locations.ts`.
- Il campo di testo storico `location` resta visibile solo se valorizzato.

**Categorie a due livelli (0014).** La tabella `product_categories` contiene la categoria principale (`parent_id` null) e la sottocategoria (`parent_id` = categoria).
- Gli articoli hanno `category_id` e `subcategory_id`, entrambi facoltativi.
- Un trigger garantisce che la sottocategoria appartenga alla categoria.
- I nomi sono unici per livello, senza distinzione tra maiuscole e minuscole.
- Si creano con l'RPC `create_product_category`, solo titolare e idempotente.
- La vecchia colonna `category` con i codici fissi resta come «Classificazione precedente».
- Per una futura API ERP: articoli con i due id più l'anagrafica `product_categories`.

**Inventario iniziale da file (0015, solo titolare).** Pagina `/magazzino/inventario-iniziale`, logica in `src/features/inventory/import-csv.ts`.

Formato dei file:
- File articoli facoltativo: layout del modello oppure dell'anagrafica ERP («Codice», «Nome prodotto», «UM», «Categoria», «Sottocategoria»), in qualsiasi ordine e con qualsiasi combinazione di maiuscole.
- File quantità: «codice; magazzino; quantità».
- Codifica UTF-8 (anche con BOM) o Windows-1252.
- Virgola decimale; «1.234» senza virgola è ambiguo ed è un errore di riga.
- Unità dell'ERP: PZ → pezzi, MT → metri; un'unità sconosciuta è un errore di riga.

Regole dell'import:
- Il codice è la chiave e non viene mai modificato. Un codice non conforme (`^[A-Z0-9-]+$`) è un errore. Gli articoli già in anagrafica non cambiano.
- Con anche un solo errore non si scrive nulla.
- La scrittura è online, non va in coda: RPC `import_initial_inventory`, tutto o niente, chiave `import:inventario:{magazzino}`.
- Crea gli articoli, le categorie e le ubicazioni mancanti, poi un'operazione `carico` con righe `carico_iniziale`.
- Un secondo import sullo stesso magazzino viene rifiutato, salvo il reinvio identico, che risponde `duplicate`.
- Viene rifiutato anche l'import di articoli che hanno già movimenti in quel magazzino: per correggere si usa una rettifica.

## 6septies. Magazzini temporanei: furgoni, squadre, cantieri (0016)

**Pagine.**
- `/magazzino/furgoni` («Furgoni e squadre»): elenco dei temporanei visibili, con tipo, targa, responsabile, cantiere, numero di articoli e ultimo movimento; filtro per responsabile; «Mostra chiusi» per il titolare.
- `/magazzino/furgoni/[id]`: giacenza attuale e storico (operazioni, movimenti sciolti, conte, cambi di responsabile dall'audit per il titolare).
- `/magazzino/operazioni/[id]/stampa`: foglio di affidamento o rientro in A4.

L'operaio non ha `inventory.view`: arriva alla scheda dalla card «Materiale affidato a te» della sua home. Gli elenchi sono già filtrati: in SQL da `can_access_warehouse`, in TypeScript da `canUseTemporaryWarehouse` / `visibleTemporaryWarehouses` (`src/features/inventory/temporary.ts`).

**Creazione.**
- Furgone: un mezzo della categoria Veicoli non collegato ad altri magazzini, targa e responsabile obbligatori. Il trigger `warehouses_01_new_van` lo impone sui soli inserimenti, così i furgoni esistenti senza targa restano modificabili.
- Squadra: nome e responsabile.
- Magazzino di cantiere: uno per cantiere. Lo crea anche il server al primo affidamento con il solo `site_id` (`_site_warehouse`); in demo lo fa `ensureSiteWarehouse`, con lo stesso codice `CANT-…` e il capocantiere come responsabile.

**Operazioni.** Affidamento, rabbocco e rientro sono `stock.operation` (in coda offline) aperti da `OperationDialog` con la prop `preset`.
- Affidamento: il passo *Controlla* mostra il responsabile del magazzino di destinazione e richiede una casella di conferma.
- Rabbocco «porta a»: `topUpPlan(residui, obiettivi)` affida solo obiettivo − residuo quando è positivo; le righe già sopra l'obiettivo sono segnalate. Una sola operazione con nota «Rabbocco».
- Rientro: `returnPlan` propone tutto il residuo, modificabile.
- Cambio responsabile e chiusura: online (`warehouses.responsible`, `warehouses.close`). Il cambio non muove merce e finisce nell'audit con i nomi. La chiusura riesce solo a giacenza zero; altrimenti il dialog propone il rientro di tutto.

**Conta di fine giornata (`register_stock_count`, comando `stock.count` in coda).**
- La registrano solo il titolare o il responsabile del magazzino; il magazzino deve essere temporaneo e aperto.
- Ogni riga porta la giacenza attesa: se nel frattempo è cambiata, la conta è rifiutata (`EC_STATO`, «rifai la conta») e non scrive nulla. Prima di contare, la schermata avvisa se in coda ci sono operazioni non inviate su quel magazzino.
- Ogni differenza richiede un motivo coerente col verso: ammanco, rotto o smarrito per i cali, eccedenza per gli aumenti.
- Scrive una riga in `stock_counts` (immutabile) e **una rettifica per motivo**, con `employee_id` = responsabile, `count_id` e `adjustment_reason`. Chiavi: `conta:{uuid}`, `conta:{uuid}:{motivo}`, righe `…:line:n`. I movimenti passano da `_post_movement`.
- Stessa chiave e stesso contenuto → `duplicate`; contenuto diverso → `EC_CHIAVE`.

**«Ammanchi e rettifiche per responsabile».** Solo titolare (`warehouses.manage`). `shortageSummary(db, periodo, mostraValori)` raggruppa per persona le rettifiche per motivo (le rettifiche manuali finiscono in «altro»), con quantità e, con `costs.view`, il valore.

**Foglio di affidamento.** La pagina resta nella shell dell'app: barra laterale, intestazione, banner demo e navigazione mobile hanno `print:hidden`. Il foglio usa `@page { size: A4 }`, nessuna libreria. Contiene numero, data, da → a, targa (`plate_snapshot`), responsabile, cantiere, righe, spazi firma e «Documento interno, non è un DDT». Un'operazione non visibile mostra «non trovata», senza errori.

## 6octies. Impostazioni › Magazzino (0019)

**Pagina.** `/impostazioni/magazzino` (`src/components/impostazioni/warehouse-settings.tsx`), solo per chi ha `warehouses.manage` e `inventory.manage` (titolare); gli altri vedono «Sezione non disponibile». Voce «Impostazioni magazzino» nel gruppo Azienda e scheda in Impostazioni. Tre sezioni a una colonna (375 px): magazzini fissi, ubicazioni (per magazzino, due livelli), categorie (due livelli). Furgoni, squadre e magazzini di cantiere restano in «Furgoni e squadre», con un collegamento.

**Regole.**
- Nulla si cancella. Le voci disattivate non si propongono più nei menu (`locationsOf`, `mainCategories`, `subcategoriesOf`) ma restano sugli articoli; nella scheda articolo il valore già assegnato e disattivato compare come «(disattivata)» e si può salvare così com'è.
- Disattivare un'ubicazione o una categoria disattiva nella stessa transazione le sotto-voci attive; la conferma le conta e le elenca, l'audit (`details.children`) le registra. Riattivare il padre non riattiva le figlie; una figlia si riattiva solo con il padre attivo. Una voce disattivata non si rinomina.
- Nomi unici tra fratelli, maiuscole indifferenti (indici esistenti più controllo esplicito con messaggio). Le ubicazioni di un magazzino chiuso non si modificano.
- Magazzini fissi: `rename_warehouse` cambia solo nome (1–80, unico tra gli aperti) e indirizzo (≤ 200). Il principale non si chiude; un deposito non si chiude se è l'ultimo fisso attivo: il conteggio avviene in `close_warehouse` dopo il lock `mov:` dell'organizzazione, quindi due chiusure concorrenti si serializzano.
- Ripetere la stessa richiesta (stesso nome, stato già raggiunto) restituisce `false` senza audit: idempotenza naturale, senza chiave client, perché queste funzioni non registrano flussi.
- Solo online: comandi `warehouses.rename`, `locations.rename`, `locations.active`, `categories.rename`, `categories.active`, fuori da `QUEUED_COMMANDS`. In modalità Supabase senza rete i pulsanti sono disattivati con «Serve la connessione».

**Nome storico dei magazzini.** `stock_operations` conserva solo `plate_snapshot`: i nomi si leggono da `warehouses` tramite id. La 0019 aggiunge `warehouse_renames` (immutabile, scritta da un trigger su ogni cambio di nome o indirizzo) e `warehouseNameAt(db, id, data)`, usata da foglio di stampa, dettaglio dei temporanei ed elenco movimenti. Limiti: vale solo per le rinomine fatte dopo la 0019; rapportini, ricevimenti, notifiche e audit già scritti mostrano il nome attuale o il testo salvato allora.

**Privilegi.** La 0019 revoca a `authenticated` l'`UPDATE (name, code, address, plate)` diretto su `warehouses` concesso dalla 0006: nessun codice lo usava; nome e indirizzo passano da `rename_warehouse`, codice e targa non si cambiano più dal client.

**Etichette e stampa.** `operationLabel(op)` (`src/config/labels.ts`) è l'unico nome delle operazioni nelle schermate: `carico` → «Carico cliente», salvo l'inventario iniziale (riferimento «Inventario iniziale») → «Inventario iniziale». Il foglio `/magazzino/operazioni/[id]/stampa` porta in basso a destra «Generato il gg/mm/aaaa hh:mm» (`formatGeneratedAt`, Europe/Rome), aggiornato all'apertura e a ogni stampa.

## 7. Messa in produzione

### GitHub
```bash
git init
git add .
git commit -m "EDILCONTROL v1 demo"
git branch -M main
git remote add origin git@github.com:<organizzazione>/edilcontrol.git
git push -u origin main
```
Repository privato. `.env.local` è ignorato; `.env.example` è versionato.

### Supabase
1. Creare il progetto (regione UE, es. Francoforte) e annotare URL e chiave anon.
2. Applicare le migrazioni:
   ```bash
   npx supabase init        # crea supabase/config.toml (non tocca le migrazioni)
   npx supabase login
   npx supabase link --project-ref <ref>
   npx supabase db push --dry-run
   npx supabase db push
   ```
   In alternativa incollare i quattro file di `supabase/migrations/` in ordine nel SQL Editor.
3. Solo per un ambiente di prova: eseguire `supabase/seed.sql`. Poi creare gli utenti in
   Auth e collegarli: `update profiles set user_id = '<uuid auth>' where id = '<profilo>';`
4. Authentication → disattivare le registrazioni libere; invitare gli utenti.
5. Rigenerare i tipi se lo schema cambia: `npm run db:types` (oppure
   `npx supabase gen types typescript --project-id <ref> > src/types/database.ts`).

### Vercel
1. Importare il repository (framework Next.js rilevato automaticamente).
2. Variabili d'ambiente: `NEXT_PUBLIC_DEMO_MODE`, `NEXT_PUBLIC_SUPABASE_URL`,
   `NEXT_PUBLIC_SUPABASE_ANON_KEY` (Production e Preview).
3. Con `NEXT_PUBLIC_DEMO_MODE=true` il deploy è la demo: ogni visitatore ha i propri dati
   nel proprio browser.

## 8. Lavoro restante per la versione reale

1. ~~Login con Supabase Auth~~ — fatto (§ 6bis); da collaudare su un progetto reale.
2. ~~Lettura dal database~~ — fatto (§ 6ter). ~~Scritture di magazzino e rapportino~~ — fatto (§ 6quater).
   Restano le altre scritture (richieste, ordini, cantieri, attività, personale…) e la coda offline.
3. Caricamento file su Storage con percorso `{org}/{site}/…` e URL firmati.
4. Notifiche in tempo reale (Supabase Realtime) e invio email solo dopo configurazione esplicita.
5. Collaudo RLS sul progetto reale con utenti veri dei tre ruoli; backup e PITR attivi.
6. Valutazione del titolare su obblighi normativi (privacy, sicurezza nei cantieri):
   l'app non dichiara alcuna conformità o certificazione.
