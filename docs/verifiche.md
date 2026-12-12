# Verifiche eseguite — 3 dicembre 2026

Esito delle verifiche effettivamente eseguite sulla versione 1. Dove una verifica non
è stata fatta, è indicato.

## Controlli automatici

| Comando | Esito |
|---|---|
| `npm run typecheck` | 0 errori |
| `npm run lint` | 0 errori, 0 avvisi |
| `npm test` | 17 test superati su 17 (seed + flussi di dominio) |
| `npm run build` | build di produzione riuscita, 33 percorsi |
| `npm run db:verify` | 29 controlli superati su 29 (migrazioni + seed + RLS + RPC in PGlite) |

## Test obbligatori nel browser (Next.js dev, Chromium)

| # | Test | Come è stato verificato | Esito |
|---|---|---|---|
| 1 | Nuovo cantiere in elenco e in dashboard | Creato "Palazzina Via Verdi (test)" dal form: presente in /cantieri (6 righe), nelle schede della dashboard e nel KPI "2 in pianificazione" | Superato |
| 2 | Rapportino nello storico del cantiere | Rapportino RAP-2026-011 (Luca, Villa Rossi) visibile nella cronologia del cantiere con il relativo scarico | Superato |
| 3 | Consumo di 5 sacchi di cemento: −5 esatti | Rapportino con 5 sacchi CEM-001 dal Magazzino Centrale: 125 → 120 (totale 165 → 160), un solo movimento collegato | Superato |
| 4 | Scarico oltre giacenza bloccato | Consumo di 25 l di idropittura con 20 l disponibili: rifiutato con messaggio, movimenti invariati (71). Nella consegna di una richiesta il pulsante di conferma resta disattivato con "giacenza insufficiente" | Superato |
| 5 | Approvazione richiesta senza scarico | Approvata RIC-2026-008: stato "approvata", movimenti invariati (69) | Superato |
| 6 | Consegna = un solo movimento | Consegna parziale di 30 l: movimenti 69 → 70, un solo "scarico_cantiere", giacenza 50 → 20, stato "parzialmente_consegnata" | Superato |
| 7 | Dati persistenti dopo ricaricamento | Ogni verifica sopra è passata da ricaricamenti completi della pagina; dati e ruolo simulato conservati | Superato |
| 8 | Ripristino dati iniziali | "Ripristina dati demo" con conferma: 5 cantieri, 10 rapportini, 68 movimenti, CEM-001 = 165, RIC-2026-008 di nuovo "in attesa"; stato confermato dopo ricaricamento | Superato |
| 9 | Navigazione mobile | Viewport 375×812: menu laterale e barra inferiore navigano correttamente; 37 viste (tutte le sezioni, schede di dettaglio, form e tutte le schede del cantiere) senza scorrimento orizzontale | Superato |
| 10 | `npm run build` | Vedi sopra | Superato |

Altre verifiche nel browser:

- ricevimento merce su ORD-2026-005: 1 carico "acquisto" da 200 m, ordine "parzialmente_consegnato";
- approvazione del rapportino da parte del titolare: nessun movimento aggiuntivo;
- profilo operaio: vede 1 cantiere e 5 voci di menu; `/costi`, `/magazzino`, `/rapportini`,
  `/personale`, un ordine e un cantiere non assegnato mostrano "Sezione non disponibile";
- foto: un'immagine JPEG 2400×1600 caricata da "Segnalazione con foto" è stata ridimensionata
  a 1600×1067 (15 KB) e salvata in IndexedDB; in localStorage resta solo il record da ~430 byte;
  la foto è visibile nella scheda Fotografie dopo il ricaricamento; il ripristino demo
  svuota anche IndexedDB (0 file). Il file è stato iniettato via script nel campo di
  caricamento, non scelto da una finestra di sistema;
- nessun errore nella console durante il giro di tutte le sezioni.

## Problemi trovati e corretti durante le verifiche

- Scorrimento orizzontale su smartphone (fino a 104 px) in dashboard operaio e scheda
  cantiere, e di 8 px in /report su desktop: griglie a colonna singola implicita che si
  allargavano al contenuto. Corrette con `grid-cols-1` (115 griglie) e liste in flex.
- Barre di schede scorrevoli che sporgevano di 4 px per lato su mobile: margini allineati
  al padding della pagina.
- Documento del seed da 18,4 MB oltre il limite di 10 MB del bucket: ridotto.
- Numerazione richieste/ordini in SQL non allineata alle chiavi dell'app: corretta.

## Migrazione 0004 (messa in sicurezza)

`npm run db:verify` (privilegi predefiniti di Supabase simulati prima delle migrazioni):
**90 controlli superati, 0 falliti**. Oltre ai controlli precedenti dimostra che:

- `anon` non legge tabelle né esegue funzioni; `authenticated` non esegue funzioni interne,
  non legge `document_counters`, non scrive l'audit; le RPC di revisione e consegna rifiutano
  chi non è titolare;
- l'operaio non modifica quantità approvate/consegnate né aggiunge righe; il capocantiere
  non approva quantità, non registra consegne, non tocca richieste altrui o di cantieri non
  assegnati, non cambia cantiere/richiedente/ordine collegato né approva da sé;
- il capocantiere non risolve né sposta segnalazioni di altri cantieri; chi risolve è
  registrato dal sistema;
- l'autore non approva, non si assegna la revisione, non cambia numero; un rapportino
  respinto si riapre solo dall'autore e il nuovo invio non duplica gli scarichi;
- un'impresa non collega dipendenti, prodotti o notifiche di un'altra (anche senza RLS);
- la cancellazione di un'organizzazione senza consenso è rifiutata; con consenso l'intera
  impresa demo viene eliminata senza errori (verificato in una transazione annullata);
- restano operativi: richieste e consegne, ricevimento merce, stato cantiere, avanzamento
  attività dell'operaio, rapportini e consumi.

## Autenticazione (Supabase Auth)

Build di produzione con `NEXT_PUBLIC_DEMO_MODE=false` contro un **finto** server Supabase
locale (Auth + `profiles`), nel browser:

- senza sessione ogni pagina porta a `/login?next=…`; dopo l'accesso si torna alla pagina
  richiesta (anche con parametri); `/login` da autenticato porta alla dashboard;
- password errata → "Email o password non corretti."; account senza profilo → rifiutato,
  nessun cookie residuo; Supabase spento → "Servizio di accesso non raggiungibile";
- titolare e operaio vedono le rispettive dashboard; uscita e nuovo accesso con un altro
  utente nella stessa scheda aggiornano utente e permessi; "Esci" cancella il cookie;
- cambio password (conferma diversa → errore; valida → dashboard); recupero password con
  link verso `/auth/confirm?next=/aggiorna-password`; link email non valido → messaggio;
  `next` esterni (`//host`, `https://…`) ignorati;
- modalità demo invariata (selettore di ruolo, `/login` → dashboard, pagine statiche).

## Pacchetto 2 — magazzino v3 e blindatura del registro (10 dicembre 2026)

| Comando | Esito |
|---|---|
| `npm run typecheck` | 0 errori |
| `npm run lint` | 0 errori, 0 avvisi |
| `npm test` | 205 test superati su 205 (15 file) |
| `npm run db:verify` | **167 controlli superati, 0 falliti** (migrazioni 0001–0007 + seed in PGlite) |

Le nuove sezioni di `db:verify` coprono: operazioni a più righe (atomicità, reinvio identico, chiavi),
chiavi non dirottabili (formato UUID, `%` rifiutato, nessun `LIKE` nelle funzioni, stessa chiave con
contenuto diverso → `EC_CHIAVE`), lock dei movimenti come prima istruzione delle RPC che scrivono e `seq`
crescente, permessi per ruolo e tipo, magazzini temporanei (affidamento, rientro, chiusura con giacenza →
`EC_STATO`, principale non chiudibile, magazzino di cantiere creato dal server), visibilità per titolare,
capocantiere e operaio, ubicazioni, costi (colonne negate, funzioni solo titolare), immutabilità del registro
anche come proprietario e `service_role` (UPDATE, DELETE, TRUNCATE, TRUNCATE CASCADE), FK senza `SET NULL`,
anagrafiche non cancellabili, audit `{old, new}`, bozza di rapportino con movimenti, numerazione 999 → 1000 →
1001, Storage e funzioni eseguibili da `anon` (nessuna).

### Concorrenza su PostgreSQL 16 reale

PGlite ha una sola connessione, quindi la concorrenza è stata provata su un cluster PostgreSQL 16 locale
temporaneo con le stesse migrazioni, gli stub di `auth`/`storage` e il seed:

- due sessioni che registrano movimenti nella stessa organizzazione: la seconda (avviata 0,5 s dopo) attende
  il commit della prima; `seq` della prima < `seq` della seconda;
- la stessa chiave inviata da due sessioni insieme: una `duplicate = false`, l'altra `duplicate = true`;
  un solo movimento e una sola operazione registrati;
- come superutente: UPDATE, DELETE, TRUNCATE e TRUNCATE CASCADE sulle tabelle del registro falliscono
  (`EC_STATO`); come `service_role` la DELETE fallisce;
- nessuna funzione di `public` eseguibile da `anon`;
- cancellazione di un'organizzazione con il flag (in una transazione annullata): zero righe residue.

## Pacchetto 7a — consumi solo da materiale affidato (migrazione 0017, 11 dicembre 2026)

| Tipo | Comando | Esito |
|---|---|---|
| TypeScript | `npm run typecheck` | 0 errori |
| Lint | `npm run lint` | 0 errori, 0 avvisi |
| Vitest | `npm test` | **358 test superati su 358** (29 file); i test esistenti sono stati adattati alla nuova regola, nessuno eliminato |
| PGlite | `npm run db:verify` | **399 controlli superati, 0 falliti** (0001–0017 + seed) |
| PGlite, controprova | `EDIL_SKIP_MIGRATIONS=20261210000017 EDIL_VERIFY_ONLY=consumiAffidati npm run db:verify` | con la 0017: 79 superati su 79; senza: 48 falliti su 78 eseguiti (attesi: i controlli che non dipendono dalla 0017 restano verdi) |
| PGlite, rollback | `npm run db:verify:rollback` | 6 superati: up → down → definizioni identiche a prima → up; la down si rifiuta con dati nuovi |
| PostgreSQL 16 reale | `npm run db:verify:concurrency` | 14 superati (invii concorrenti oltre il disponibile, stessa chiave con contenuti diversi, lock) |
| Build | `npm run build` | riuscita |
| Demo Chromium 375 px | Playwright | titolare affida 6 sacchi a FUR-01; Luca compila il rapportino (riga «Materiale affidato», FUR-01, usato da Giuseppe) e lo invia: un movimento. «Affida e consuma» a due righe: due testate da 2 righe. Nessuno sbordo orizzontale (corretti due sbordi: riga articolo del rapportino e dialog). |

Nuove sezioni: `consumiAffidati` (magazzini ammessi per contesto e ruolo, isolamento, campi protetti, resi
dall'origine con l'utilizzatore originale, origine chiusa e «Regolarizza reso», idempotenza completa delle
operazioni, «Affida e consuma» anche multi-riga, consegne come affidamento, righe storiche, privilegi e catalogo,
coerenza TS↔SQL di `_consume_allowed`).

## Pacchetto 7b — lavori degli operai (migrazione 0018, 11 dicembre 2026)

| Tipo | Comando | Esito |
|---|---|---|
| TypeScript | `npm run typecheck` | 0 errori |
| Lint | `npm run lint` | 0 errori, 0 avvisi |
| Vitest | `npm test` | **368 test superati su 368** (30 file): 10 nuovi in `tests/lavori-operai.test.ts`; 4 esistenti adattati alle regole 0018 (magazzino ammesso nel contesto «lavoro», bozza con lavori collegati non eliminabile), nessuno eliminato |
| PGlite | `npm run db:verify` | **431 controlli superati, 0 falliti** (0001–0018 + seed); sezione `lavoriOperai`: 52 su 52 |
| PGlite, controprova 0018 | `EDIL_SKIP_MIGRATIONS=20261210000018 EDIL_VERIFY_ONLY=lavoriOperai npm run db:verify` | senza la 0018: **31 falliti**, 20 superati (solo migrazioni, seed e coerenza del seed) |
| PGlite, autonomia 0017 | `EDIL_SKIP_MIGRATIONS=20261210000018 EDIL_VERIFY_ONLY=consumiAffidati npm run db:verify` | 79 superati su 79 |
| PGlite, rollback | `npm run db:verify:rollback` | 12 superati (0017 e 0018: catalogo identico dopo la down, riapplicazione identica, rifiuto con dati, nessuna modifica parziale) |
| PostgreSQL 16 reale | `npm run db:verify:concurrency` | **22 superati**: doppio collegamento concorrente (uno riesce, l'altro attende ~1,2 s e riceve `EC_STATO` annullando il proprio salvataggio), retry concorrente dello stesso salvataggio (un solo effetto), stessa chiave evento in revisione e registrazione (un evento), ordine dei lock `lav:` → `mov:` (con `lav:` tenuto da un'altra sessione l'invio non attende — 41 ms — la registrazione sì — 1,7 s), carico misto senza giacenze negative |
| Build | `npm run build` | riuscita |
| Demo Chromium 375 px | Playwright | titolare affida 10 sacchi a FUR-01; Giuseppe registra il lavoro (4 sacchi, «Preso da: Furgone FUR-01», il fisso non è più proposto); Luca conferma, inserisce il lavoro nel rapportino e lo invia: lavoro collegato (eventi 1 `lav`, 2 `lavrev`, 3 `link`), **un** `scarico_cantiere` da 4 da FUR-01 con `user_id` Luca ed `employee_id` Giuseppe. Nessuno sbordo orizzontale. |

Sezione `lavoriOperai` (PGlite): registrazione per ruolo, autore dall'autenticazione, idempotenza ed `EC_CHIAVE` su
registrazione, correzione e revisione, sequenza degli eventi, immutabilità di eventi e richieste (UPDATE, DELETE,
TRUNCATE), nessuna scrittura diretta, collegamento e scollegamento, doppio collegamento, errore durante il
collegamento con rollback completo (stato SQL confrontato prima e dopo), retry del salvataggio atomico e stessa
chiave con contenuto diverso, due lavori oltre il disponibile rifiutati all'invio, privilegi e catalogo.
**Nessuna prova su Supabase reale**; il client in modalità Supabase usa le RPC della 0018 dal pacchetto 7c.

## Pacchetto 7c — lavori degli operai con Supabase (client, 12 dicembre 2026)

Nessun SQL nuovo né modificato.

| Tipo | Comando | Cosa prova |
|---|---|---|
| Vitest | `npm test` (`tests/lavori-supabase.test.ts`) | payload di `register_work_entry`, `update_work_entry`, `review_work_entry` (foto sempre vuote, chiave UUID) e di `save_daily_report_with_work` (lavori ordinati e senza doppioni); ripiego su `save_daily_report` solo con PGRST202 / 42883 della funzione, mai con rete, `EC_*` o permessi; risposta persa e reinvio dalla coda con chiave e payload identici, un solo salvataggio; vecchie voci `save_daily_report` ancora inviate; `EC_CHIAVE` riconosciuto e «Nuova chiave e rileggi»; mapper eventi → storico; campi cambiati per il titolare. Server finto (`tests/helpers/outbox-fakes.ts`) che imita `report_save_requests` |
| PGlite | `npm run db:verify` | invariato (SQL non toccato): le RPC della 0018 come nel 7b |
| PostgreSQL 16 reale | — | non rieseguito: SQL invariato rispetto al 7b |
| Demo Chromium 375 px | Playwright | operaio registra, capocantiere conferma, lavoro importato nel rapportino, salvato e inviato; storico per il titolare; nessuno sbordo |

**Nessuna prova su Supabase reale:** grant e RLS via PostgREST per i tre ruoli, codice reale di funzione mancante
(ripiego dal vivo), coda offline su telefono, avanzamento aggiornato dal server. Procedura in
`docs/collaudo-supabase.md`, sezione 13b.

## Pacchetto Impostazioni › Magazzino (migrazione 0019, 11 dicembre 2026)

Esiti nella sezione «Impostazioni › Magazzino» del riepilogo di consegna; qui la sintesi per tipo di prova.

| Tipo | Comando | Cosa prova |
|---|---|---|
| Vitest | `npm test` (`tests/impostazioni-magazzino.test.ts`) | azioni TypeScript: permessi, rinomine, duplicati, cascata e riattivazione, chiusura dell'ultimo fisso, nome storico, comandi remoti fuori coda, «Carico cliente» / «Inventario iniziale», «Generato il» (CET, CEST, mezzanotte, capodanno, cambio d'ora) |
| PGlite | `npm run db:verify` (sezione `impostazioniMagazzino`) | funzioni della 0019 con capocantiere, operaio e anon rifiutati, duplicati tra fratelli, ubicazione di un altro magazzino, cascata con audit, storico immutabile, `UPDATE` diretto revocato, registro dei movimenti invariato, privilegi e catalogo |
| PGlite, controprova | `EDIL_SKIP_MIGRATIONS=20261210000019 EDIL_VERIFY_ONLY=impostazioniMagazzino npm run db:verify` | senza la 0019 i controlli nuovi falliscono |
| PGlite, rollback | `npm run db:verify:rollback` | 0019: catalogo identico dopo la down, riapplicazione identica, rifiuto con storico presente |
| PostgreSQL 16 reale | `npm run db:verify:concurrency` (scenario 11) | due chiusure concorrenti degli ultimi due depositi: una riesce, l'altra attende il lock e riceve `EC_STATO`; resta un fisso attivo |
| Demo Chromium 375 px | Playwright | pagina Impostazioni › Magazzino, «Carico cliente» e DDT del cliente nel modulo, PDF A4 di una pagina con «Generato il», nome d'epoca dopo una rinomina |

**Nessuna prova su Supabase reale.**

## Non verificato

- Nessun progetto Supabase reale è stato creato: RLS e RPC sono verificate solo in PGlite
  (e la concorrenza su un PostgreSQL 16 locale). Da provare sul progetto reale: grant per colonna con
  PostgREST e supabase-js (nessun `select *` sulle tabelle con costi), policy di Storage, claim JWT di Auth,
  prestazioni delle funzioni usate dalle policy e del lock dei movimenti, tipi generati dal progetto remoto;
  il login è stato provato solo contro un server Supabase simulato (email reali di invito e
  recupero non provate).
- Nessun deploy su Vercel è stato eseguito.
- Caricamento e download di **documenti** (IndexedDB) non provati nel browser; le foto sì.
- Fotocamera reale di uno smartphone (`capture`) non provata.
- Browser diversi da Chromium e dispositivi fisici non provati.
