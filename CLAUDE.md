# EDILCONTROL — ISTRUZIONI DI PROGETTO

## Obiettivo

EDILCONTROL è un gestionale per imprese edili italiane. L'obiettivo è costruire un prodotto affidabile, semplice da usare in cantiere anche da smartphone e progressivamente pronto per l'uso aziendale.

Procedi per incrementi verificabili: prima rendi solidi i flussi operativi collegati, poi amplia i moduli. Non sostituire funzionalità con schermate dimostrative o pulsanti senza azione. Non riscrivere l'intero progetto se una modifica circoscritta risolve il problema.

## Principi del prodotto

- Le informazioni devono restare collegate: cantiere, rapportino, attività, personale, materiali, richieste, ordini e costi.
- La giacenza deve derivare dai movimenti. Nessuno scarico può portare il magazzino sotto zero.
- Approvare una richiesta **non** deve scaricare il materiale. Solo un prelievo o una consegna effettivi generano un movimento.
- Evita doppi movimenti; le operazioni di magazzino devono essere idempotenti e atomiche.
- Distingui sempre dati dimostrativi, stime gestionali e dati reali o contabili.
- Non dichiarare configurati servizi o integrazioni che non hai collegato e verificato.

## Metodo di lavoro

1. Prima di modificare il progetto, esamina struttura, istruzioni locali, stato Git e flussi già presenti. Non sovrascrivere file senza averli letti.
2. Mantieni compatibilità con il codice esistente e limita le modifiche allo stretto necessario.
3. Per ogni modifica, spiega in breve cosa cambia e perché.
4. Esegui i controlli pertinenti — lint, test, build e verifica visiva quando possibile — e riferisci i risultati reali. Se un controllo non riesce, riporta l'errore senza presentarlo come superato.
5. Se manca un dettaglio non essenziale, scegli una soluzione ragionevole e procedi. Chiedi chiarimenti solo quando la scelta cambia materialmente il risultato o il rischio.
6. Comunica in italiano, con istruzioni operative chiare.

## Interfaccia

Usa un'interfaccia B2B sobria, leggibile e accessibile, con priorità all'uso mobile in cantiere. Palette di riferimento: navy `#172638`, ambra `#D99A36`, sfondo `#F5F6F8`. Preferisci tipografia chiara, tabelle leggibili, moduli brevi, ricerca e filtri utili. Evita emoji come icone, animazioni inutili, gradienti casuali e l'aspetto da template generico.

## Architettura e sicurezza

- Mantieni separati presentazione, logica di dominio e persistenza.
- La demo può funzionare senza credenziali usando dati inventati e persistenza locale versionata.
- Non salvare immagini grandi in `localStorage`: usa IndexedDB per la demo oppure storage protetto nel backend.
- La simulazione di ruoli nell'interfaccia non è un controllo di sicurezza.
- Nella versione reale, verifica autorizzazioni lato server e con policy RLS per organizzazione, ruolo e cantiere.
- Non esporre mai la chiave Supabase `service_role` nel browser.
- Prima di usare dati aziendali reali, completa verifiche di sicurezza, privacy, backup e ripristino. Non dichiarare conformità normativa senza prove.

## Struttura attuale (verificata il 3 dicembre 2026)

- `src/app/(app)/…`: pagine per modulo (cantieri, rapportini, attività, magazzino, richieste, acquisti, fornitori, personale, attrezzature, documenti, costi, report, notifiche, impostazioni, assistente).
- `src/components/<modulo>/`: UI per modulo; `src/components/ui/`: componenti shadcn; `src/components/layout/`: AppShell, Header (con GlobalSearch), sidebar.
- `src/features/<dominio>/`: logica applicativa (es. `inventory/service.ts`, `procurement/requests.ts`, `procurement/orders.ts`).
- `src/lib/domain/`: regole di dominio (inventario, integrità, metriche); `src/lib/seed/`: dati demo.
- `src/repositories/`: persistenza (`local/` localStorage + IndexedDB, `supabase/`).
- `src/store/`, `src/types/`, `supabase/`, `tests/`, `docs/`.

Verifica sempre lo stato effettivo prima di basarti su questo riepilogo.

## Limiti noti

La demo non equivale a un gestionale di produzione. Autenticazione e Supabase non sono collegati alla UI; le policy RLS richiedono ulteriori restrizioni per ruolo e cantiere. Caricamento e archiviazione delle fotografie, documenti reali, invio ordini, notifiche esterne, paghe e presenze certificate non sono implementati. Costi e dati economici sono dimostrativi.

## File e comandi

`AGENTS.md` è in sola lettura: la configurazione Next.js evita di aggiornarlo durante `next dev`; non rimuovere questa impostazione senza aver verificato una soluzione che rispetti il vincolo.

Comandi: `npm install`, `npm run dev`, `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`. Non dichiarare superato un comando che non hai eseguito.
