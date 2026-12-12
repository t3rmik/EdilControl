# Collaudo su Supabase — progetto di prova

Questa guida prepara il progetto di prova **"edil control"** per provare l'app in modalità Supabase con i
tre ruoli: titolare, capocantiere e operaio. Stato di partenza del progetto: piano Free, migrazioni
0001–0004 già applicate, nessun dato.

In questa versione l'app **legge** i dati dal database, filtrati dalle policy RLS, e non salva nulla
nel browser. **Scrive sul server solo magazzino e rapportini** (pacchetto 4a): articoli, movimenti, consumi,
ricevimenti, consegne, bozza e invio del rapportino. Ogni registrazione è confermata dal server prima del
messaggio «Registrato». Tutte le altre modifiche rispondono «Disponibile a breve» e non cambiano nulla. In alto
c'è la striscia «Database aziendale».

> Dati: usare solo il seed (dati fittizi). Chiavi: solo in `.env.local` sul proprio PC e nelle variabili di
> Vercel, mai nei file del repository. La chiave `service_role` non serve all'app e non va mai in
> `.env.local` con il prefisso `NEXT_PUBLIC_`.

## 0. Controlli iniziali

1. **Regione**: in Supabase → *Project Settings → General* leggere la regione del progetto. Per i dati
   aziendali reali (progetto di produzione) serve una regione UE. Per il progetto di prova basta prenderne
   nota.
2. **Migrazioni già presenti**: in *SQL Editor* eseguire:

   ```sql
   -- 0001–0004 presenti? (attese: tutte true)
   select to_regclass('public.stock_movements') is not null as schema_0001,
          exists (select 1 from pg_policies where tablename = 'stock_movements') as security_0002,
          exists (select 1 from pg_proc where proname = 'register_stock_movement') as functions_0003,
          exists (select 1 from pg_proc where proname = 'is_privileged_context') as hardening_0004;

   -- 0005–0008 ancora assenti? (attese: tutte false; se 0005–0007 sono già applicate, solo 0008 è false)
   select to_regclass('public.stock_operations') is not null as magazzino_v3_0005,
          exists (select 1 from pg_proc where proname = 'movement_costs') as integrita_0006,
          exists (select 1 from pg_proc where proname = 'register_stock_operation') as operazioni_0007,
          exists (select 1 from pg_proc where proname = 'save_daily_report') as rapportino_0008;

   -- Applicate con la CLI? (se la tabella non esiste, erano state incollate a mano)
   select version from supabase_migrations.schema_migrations order by version;
   ```

## 1. Migrazioni 0005, 0006, 0007 e 0008

Scegliere **una** delle due strade.

### a) Con la CLI (consigliata)

Dalla cartella del progetto, sul proprio PC:

```bash
npx supabase login
```

```bash
npx supabase link --project-ref <REF-DEL-PROGETTO>
```

Il *ref* è la parte iniziale dell'URL del progetto, `https://<ref>.supabase.co`. Il comando chiede la
password del database.

Se all'ultima query del punto 0 le migrazioni 0001–0004 **non** risultavano registrate (incollate a mano
nel SQL Editor), registrarle prima come già applicate. Altrimenti `db push` proverebbe a rieseguirle:

```bash
npx supabase migration repair --status applied 20261203000001 20261203000002 20261203000003 20261203000004
```

Poi:

```bash
npx supabase db push
```

`db push` mostra l'elenco delle migrazioni da applicare: devono essere solo
`20261210000005_magazzino_v3`, `20261210000006_integrita_registro`,
`20261210000007_operazioni_magazzino` e `20261210000008_salva_rapportino` (se 0005–0007 erano già applicate,
solo l'ultima). Confermare.

### b) Dal SQL Editor

Aprire *SQL Editor → New query*. Copiare il contenuto completo di ogni file ed eseguirlo, **uno per volta e
in quest'ordine**. Il file successivo si esegue solo se il precedente è terminato senza errori.

1. `supabase/migrations/20261210000005_magazzino_v3.sql`
2. `supabase/migrations/20261210000006_integrita_registro.sql`
3. `supabase/migrations/20261210000007_operazioni_magazzino.sql`
4. `supabase/migrations/20261210000008_salva_rapportino.sql` (salvataggio del rapportino in bozza)

### Verifica

Rieseguire la seconda query del punto 0: ora tutte le colonne devono essere `true`.

## 2. Dati di prova (seed)

*SQL Editor → New query*: incollare tutto `supabase/seed.sql` ed eseguire. Il file è una sola transazione
(`begin … commit`): se qualcosa va storto non resta nulla a metà.

```sql
-- Controllo: righe attese (seed attuale)
select (select count(*) from public.profiles)        as profili,          -- 4
       (select count(*) from public.sites)           as cantieri,         -- 5
       (select count(*) from public.warehouses)      as magazzini,        -- 3 (MC, DB, FUR-01)
       (select count(*) from public.products)        as articoli,         -- 20
       (select count(*) from public.stock_movements) as movimenti,        -- 68
       (select count(*) from public.daily_reports)   as rapportini;       -- 10
```

Note:
- le date del seed sono relative al giorno in cui è stato generato (`npm run db:seed-sql`). Per avere
  scadenze e rapportini «di oggi», rigenerarlo prima di caricarlo;
- il seed si carica **una volta sola** su un database vuoto. Il registro dei movimenti è immutabile: per
  ripartire da zero serve un nuovo progetto, oppure il ripristino di un backup;
- le foto e i documenti del seed hanno solo i metadati, senza file.

## 3. Tre utenti di prova

### Creare gli account

In *Authentication → Users → Add user → Create new user* creare tre utenti con email a cui si ha accesso.
Per ognuno impostare una password e spuntare **Auto Confirm User**.

| Ruolo | Profilo del seed | `profiles.id` |
|---|---|---|
| Titolare | Marco Ferretti | `de000000-0001-4000-8000-000000000001` |
| Capocantiere | Luca Moretti (Villa Rossi, Capannone, Appartamento Bianchi) | `de000000-0001-4000-8000-000000000002` |
| Operaio | Giuseppe Esposito (Villa Rossi, responsabile del furgone FUR-01) | `de000000-0001-4000-8000-000000000004` |

### Collegare gli account ai profili

Sostituire le tre email con quelle usate in *Authentication* ed eseguire nel *SQL Editor*:

```sql
update public.profiles
   set user_id = (select id from auth.users where email = 'titolare.prova@example.com'),
       email   = 'titolare.prova@example.com'
 where id = 'de000000-0001-4000-8000-000000000001';

update public.profiles
   set user_id = (select id from auth.users where email = 'capocantiere.prova@example.com'),
       email   = 'capocantiere.prova@example.com'
 where id = 'de000000-0001-4000-8000-000000000002';

update public.profiles
   set user_id = (select id from auth.users where email = 'operaio.prova@example.com'),
       email   = 'operaio.prova@example.com'
 where id = 'de000000-0001-4000-8000-000000000004';
```

Verifica: tre righe, ognuna con `user_id` valorizzato e il ruolo giusto.

```sql
select p.full_name, p.role, p.email, p.user_id is not null as collegato, u.email as email_auth
  from public.profiles p
  left join auth.users u on u.id = p.user_id
 order by p.role, p.full_name;
```

Se `collegato` è `false`, l'email nella query non corrisponde a quella dell'utente in *Authentication*.

Configurare anche *Authentication → URL Configuration* (Site URL `http://localhost:3000`, Redirect URL
`http://localhost:3000/auth/confirm`) come descritto in `docs/architettura.md` § 6bis.

## 4. Variabili in `.env.local`

Nel file `.env.local` (copiato da `.env.example`, mai nel repository):

```dotenv
NEXT_PUBLIC_DEMO_MODE=false
NEXT_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<chiave anon oppure publishable>
```

La chiave si trova in *Project Settings → API Keys*: la chiave **anon** (legacy) oppure la **publishable**
(`sb_publishable_…`). Mai la `service_role` o la `secret`.

Avvio:

```bash
npm run dev
```

## 5. Cosa provare

Accedere da `http://localhost:3000/login` con un utente alla volta. Per cambiare utente usare il menu
utente → *Esci*, oppure una finestra in navigazione privata.

**In tutti e tre i casi**
- in alto c'è la striscia **«Database aziendale · … · Aggiornato alle hh:mm»**;
- si registrano sul server solo magazzino e rapportini (vedi § 6). Ogni altro salvataggio (richieste,
  ordini, cantieri, attività, foto, documenti…) risponde **«Disponibile a breve»** e non cambia nulla;
- in *Impostazioni* non c'è «Ripristina dati demo»;
- se nel browser c'erano dati della demo locale (`edilcontrol:db`), all'avvio compare la richiesta di
  scaricarli e poi eliminarli: l'app parte solo dopo la scelta;
- strumenti per sviluppatori del browser → *Application*: in *Local Storage* non c'è `edilcontrol:db`
  e in *IndexedDB* non c'è `edilcontrol-files`;
- aggiornamento: modificare un dato dal *Table Editor* di Supabase (ad esempio il nome di un cantiere).
  Tornando sulla finestra dell'app, o entro 60 secondi, il dato cambia e l'ora della striscia si aggiorna.

**Titolare (Marco Ferretti)**
- vede tutti i 5 cantieri, i 3 magazzini (MC, DB, FUR-01), fornitori, ordini, costi e audit;
- costi visibili: costo unitario e valore di giacenza in *Magazzino*, costo orario in *Personale*.

**Capocantiere (Luca Moretti)**
- vede solo Villa Rossi, Capannone Industriale e Appartamento Bianchi;
- vede i magazzini permanenti (MC, DB), non il furgone FUR-01 (non ne è responsabile e non è legato a un suo cantiere);
- **non** vede fornitori, ordini, costi (nessun importo, nessun «NaN»: celle vuote o «—») né l'audit.

**Operaio (Giuseppe Esposito)**
- vede solo Villa Rossi e le proprie attività;
- in magazzino vede solo il furgone **FUR-01** (ne è responsabile), con le sue giacenze;
- non vede magazzini permanenti, fornitori, costi, mezzi né documenti.

**Errore di lettura**: interrompere la rete (strumenti per sviluppatori → *Network → Offline*) e ricaricare la
pagina. Deve comparire «Impossibile caricare i dati dal server» con **Riprova** e nessun dato demo. Riattivare
la rete e premere *Riprova*.

## 6. Prova con due browser (scritture)

Prerequisito: migrazione 0008 applicata (§ 1). Aprire l'app in **due browser diversi**, oppure in una finestra
normale e una in navigazione privata. Nel primo accedere come **titolare** (Marco Ferretti), nel secondo come
**capocantiere** (Luca Moretti). Annotare le giacenze prima di iniziare.

1. **Titolare — nuovo articolo.** *Magazzino → Nuovo prodotto*: codice `PROVA-01`, unità «pz», costo
   unitario 2. Durante l'invio il pulsante mostra «Invio…» ed è disattivato. Si apre la scheda dell'articolo.
2. **Capocantiere — lo vede.** Entro 60 secondi, o tornando sulla finestra, `PROVA-01` compare in
   *Magazzino*, senza costo («—»).
3. **Titolare — carico.** *Movimento manuale → Carico iniziale*: 10 pz di `PROVA-01` nel Magazzino Centrale.
   Compare il riepilogo con la giacenza 10.
4. **Capocantiere — consumo.** *Consumo in cantiere*: Villa Rossi, Magazzino Centrale, 4 pz di `PROVA-01`.
   Il riepilogo compare solo dopo la risposta del server.
5. **Titolare — giacenza 6.** Entro 30 secondi la giacenza di `PROVA-01` nel Magazzino Centrale è 6 e il
   consumo compare tra i movimenti.
6. **Doppio clic.** Il capocantiere registra un altro consumo di 1 pz con un doppio clic rapido su «Scarica dal
   magazzino». Il titolare vede **un solo** movimento nuovo (giacenza 5).
7. **Giacenza insufficiente.** Il capocantiere prova a consumare 50 pz. Se il controllo del modulo lo
   blocca, ripetere aprendo il modulo prima che arrivi l'aggiornamento della giacenza. Il server risponde con
   un messaggio in italiano («Giacenza insufficiente per … disponibili …»). Nessun movimento è registrato.
8. **Rapportino.** Il capocantiere crea un rapportino di Villa Rossi con un operaio, una lavorazione e 2 pz di
   `PROVA-01` dal Magazzino Centrale, poi «Salva bozza». Riapre la bozza, cambia le ore e salva di nuovo:
   resta **un solo** rapportino con lo stesso numero. Poi «Invia rapportino».
9. **Titolare — rapportino e scarico.** Il rapportino compare come inviato; tra i movimenti c'è lo scarico
   di 2 pz con riferimento al numero del rapportino. La giacenza è 3.
10. **Salvataggi contemporanei.** Titolare e capocantiere preparano insieme un consumo di 3 pz di `PROVA-01`
    (giacenza 3) e premono «Registra» quasi nello stesso momento. Uno riesce; l'altro riceve il messaggio di
    giacenza insufficiente. La giacenza finale è 0, mai negativa.
11. **Senza rete.** Strumenti per sviluppatori → *Network → Offline*, poi registrare un movimento. Compare
    «Connessione assente: nulla è stato registrato. Riprova.» e il modulo resta compilato. Riattivare la rete
    e premere di nuovo «Registra» **nello stesso modulo**: si registra una volta sola, perché la chiave
    dell'operazione è la stessa.

Altre verifiche:
- una modifica fuori dalla lista (ad esempio *Richieste → Approva* o la foto di un rapportino) risponde
  «Disponibile a breve» e non cambia nulla, neanche nel browser;
- un rapportino respinto dal titolare si riapre e si corregge con «Salva bozza». Le righe materiali già
  scaricate non si modificano: per correggerle serve un movimento («un materiale già scaricato dal
  magazzino non si modifica»);
- *SQL Editor*: `select operation_key from stock_movements order by seq desc limit 5;` mostra chiavi con il
  prefisso aggiunto dal server (`op:…`, `manual:…`, `consumo:…`, `report:…`), mai chiavi senza prefisso.

## 7. Migrazione 0009: dati economici riservati

Da questa migrazione `sites.budget`, `sites.contract_value` ed `equipment.daily_cost` non sono più leggibili dalle
tabelle da nessun ruolo applicativo, titolare compreso, perché tutti usano il ruolo tecnico `authenticated`. Il
titolare li legge con `site_financials()` ed `equipment_costs()`; capocantiere e operaio ricevono un errore
`42501` (anche con filtri e ordinamenti su queste colonne) e `EC_PERMESSO` dalle due funzioni. Le scritture del
titolare restano dirette sulle tabelle (policy solo admin), senza chiedere la riga indietro. È lo stesso modello
della 0006 per `unit_cost` e `hourly_cost`. Nessun dato viene spostato o modificato.

### Rilascio (progetto di prova, nessun utente reale)

La 0009 va applicata **subito prima di unire** il branch `feat/costi-cantieri-mezzi`: l'app precedente chiede
ancora `budget` e `daily_cost` e, con la 0009 applicata, il caricamento di cantieri e mezzi fallisce (senza esporre
dati) finché non è pubblicata la nuova versione.

1. **Prima**, nel *SQL Editor*, fotografare i valori e i privilegi attuali:

   ```sql
   -- 0008 presente, 0009 assente (attese: true, false)
   select exists (select 1 from pg_proc where proname = 'save_daily_report') as rapportino_0008,
          exists (select 1 from pg_proc where proname = 'site_financials')   as economici_0009;

   -- Somme di controllo da confrontare dopo la migrazione
   select count(*) as cantieri, sum(budget) as budget, sum(contract_value) as contratti,
          count(*) filter (where contract_value is null) as contratti_null
     from public.sites;
   select count(*) as mezzi, sum(daily_cost) as costi from public.equipment;

   -- Oggi leggibili (atteso: true, true, true: è l'esposizione da chiudere)
   select has_column_privilege('authenticated', 'public.sites', 'budget', 'SELECT'),
          has_column_privilege('authenticated', 'public.sites', 'contract_value', 'SELECT'),
          has_column_privilege('authenticated', 'public.equipment', 'daily_cost', 'SELECT');

   -- Realtime: sites ed equipment non devono comparire (atteso: nessuna riga)
   select * from pg_publication_tables where tablename in ('sites', 'equipment');
   ```

2. **Applicare** la 0009:
   - con la CLI: `npx supabase db push`, che deve proporre solo `20261210000009_dati_economici_riservati`;
   - oppure dal *SQL Editor*: incollare ed eseguire tutto `supabase/migrations/20261210000009_dati_economici_riservati.sql`.

   Se una delle tre colonne restasse leggibile da `authenticated` o `anon`, la migrazione si interrompe con
   `0009: … ancora leggibile da …` e non lascia nulla a metà.
3. **Dopo**, nel *SQL Editor* (come proprietario, quindi senza RLS):

   ```sql
   -- Attese: tutte false
   select has_column_privilege('authenticated', 'public.sites', 'budget', 'SELECT'),
          has_column_privilege('authenticated', 'public.sites', 'contract_value', 'SELECT'),
          has_column_privilege('authenticated', 'public.equipment', 'daily_cost', 'SELECT'),
          has_column_privilege('anon', 'public.sites', 'budget', 'SELECT'),
          has_function_privilege('anon', 'public.site_financials()', 'EXECUTE'),
          has_function_privilege('anon', 'public.equipment_costs()', 'EXECUTE');
   ```

   Rieseguire le due somme di controllo del punto 1: i valori devono essere identici.
4. Unire il branch e pubblicare l'app (Vercel). Poi eseguire le verifiche curl qui sotto e la prova nel browser:
   - **titolare**: *Costi*, scheda del cantiere, elenco cantieri e *Mezzi e attrezzature* mostrano budget,
     importo contrattuale e costo giornaliero;
   - **capocantiere e operaio**: le schermate operative funzionano come prima e non mostrano dati economici.

In caso di problemi: `docs/rollback/0009_dati_economici_riservati.sql` (vedi l'avvertenza nel file: il rollback
**riapre l'esposizione**; se il problema è dell'app, conviene correggere l'app e lasciare la 0009).

### Verifiche via API (curl), senza passare dall'app

Variabili (la chiave è la **anon** o **publishable** del punto 4; le password si digitano senza che restino nella
cronologia):

```bash
export SB_URL="https://<ref>.supabase.co"
export SB_KEY="<chiave anon o publishable>"

token() {  # uso: token email  → stampa l'access_token
  read -rsp "Password per $1: " pw; echo >&2
  curl -s "$SB_URL/auth/v1/token?grant_type=password" -H "apikey: $SB_KEY" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"password\":\"$pw\"}" | sed -E 's/.*"access_token":"([^"]+)".*/\1/'
}
export T_ADMIN=$(token titolare.prova@example.com)
export T_CAPO=$(token capocantiere.prova@example.com)
export T_OPERAIO=$(token operaio.prova@example.com)

api() {  # uso: api TOKEN METODO PERCORSO [corpo]  → stampa codice HTTP e risposta
  curl -s -w '\n→ HTTP %{http_code}\n' -X "$2" "$SB_URL$3" -H "apikey: $SB_KEY" -H "Authorization: Bearer $1" \
    -H "Content-Type: application/json" -H "Prefer: return=minimal" ${4:+-d "$4"}
}
SITE=de000000-0003-4000-8000-000000000001   # Villa Rossi (cantiere di Luca e di Giuseppe)
EQ=de000000-000b-4000-8000-000000000001     # primo mezzo del seed
```

**Capocantiere e operaio** (ripetere con `$T_CAPO` e `$T_OPERAIO`). Atteso per ogni riga: HTTP **403**, codice
`42501` («permission denied»):

```bash
for T in "$T_CAPO" "$T_OPERAIO"; do
  api "$T" GET "/rest/v1/sites?select=budget"
  api "$T" GET "/rest/v1/sites?select=contract_value"
  api "$T" GET "/rest/v1/sites?select=*"
  api "$T" GET "/rest/v1/sites?select=id&budget=gt.0"                 # filtro
  api "$T" GET "/rest/v1/sites?select=id&contract_value=is.null"      # filtro
  api "$T" GET "/rest/v1/sites?select=id&order=budget.desc"           # ordinamento
  api "$T" GET "/rest/v1/daily_reports?select=id,sites(budget)"       # embedding
  api "$T" GET "/rest/v1/equipment?select=daily_cost"
  api "$T" GET "/rest/v1/equipment?select=*"
  api "$T" GET "/rest/v1/equipment?select=id&order=daily_cost"
done
```

Funzioni riservate: atteso HTTP **400** con messaggio che inizia per `EC_PERMESSO`:

```bash
for T in "$T_CAPO" "$T_OPERAIO"; do
  api "$T" POST "/rest/v1/rpc/site_financials" '{}'
  api "$T" POST "/rest/v1/rpc/equipment_costs" '{}'
done
```

Scritture: atteso HTTP 204 senza effetto (0 righe, la policy lo esclude) oppure un errore. Verificare con la query
del titolare qui sotto che i valori non siano cambiati:

```bash
for T in "$T_CAPO" "$T_OPERAIO"; do
  api "$T" PATCH "/rest/v1/sites?id=eq.$SITE" '{"budget": 1, "contract_value": 1}'
  api "$T" PATCH "/rest/v1/equipment?id=eq.$EQ" '{"daily_cost": 1}'
done
```

Dati operativi ancora leggibili: atteso HTTP **200** con righe (capocantiere: i suoi 3 cantieri; operaio: il suo
cantiere; l'operaio non vede mezzi, come prima):

```bash
api "$T_CAPO"    GET "/rest/v1/sites?select=id,code,name,status,progress"
api "$T_CAPO"    GET "/rest/v1/equipment?select=id,code,name,status,site_id"
api "$T_OPERAIO" GET "/rest/v1/sites?select=id,code,name,status,progress"
```

**Titolare**:

```bash
api "$T_ADMIN" GET  "/rest/v1/sites?select=budget"            # 403, 42501: nemmeno il titolare dalla tabella
api "$T_ADMIN" POST "/rest/v1/rpc/site_financials" '{}'      # 200: tutti i cantieri, contract_value null dove non indicato
api "$T_ADMIN" POST "/rest/v1/rpc/equipment_costs" '{}'      # 200: tutti i mezzi
# Modifica e rilettura (poi rimettere i valori originali letti sopra)
api "$T_ADMIN" PATCH "/rest/v1/sites?id=eq.$SITE" '{"budget": 300000}'    # 204
api "$T_ADMIN" PATCH "/rest/v1/equipment?id=eq.$EQ" '{"daily_cost": 95}'  # 204
api "$T_ADMIN" POST "/rest/v1/rpc/site_financials" '{}'      # il cantiere $SITE ha budget 300000
api "$T_ADMIN" POST "/rest/v1/rpc/equipment_costs" '{}'      # il mezzo $EQ ha daily_cost 95
```

Le scritture vanno sempre con `Prefer: return=minimal`: chiedere la riga indietro (`return=representation`)
includerebbe le colonne economiche e fallirebbe con `42501` anche per il titolare. Le stesse verifiche, senza rete,
sono automatizzate in `npm run db:verify` (sezione «Dati economici di cantieri e mezzi (0009)»).

## 8. Migrazione 0010: privacy per ruolo

Cambia solo **chi legge cosa**; scritture, dati, registro e funzioni esistenti non cambiano.

| | Titolare | Capocantiere | Operaio |
|---|---|---|---|
| Attività | tutte | quelle dei cantieri che gestisce (come prima) | **solo quelle assegnate a lui** |
| Profili (`profiles`) | tutti | **solo il proprio** | **solo il proprio** |
| Nomi dei colleghi | `people_directory()`: tutta l'organizzazione, solo nome e ruolo | come il titolare | come il titolare |
| Mezzi | tutti | **quelli dei suoi cantieri e quelli di cui è responsabile** | **nessuno** |
| Assegnamenti dei mezzi | tutti | **quelli sui suoi cantieri + storico completo dei mezzi di cui è responsabile** | **nessuno** |

`people_directory()` restituisce solo `profile_id`, `employee_id`, `display_name`, `role`, compresi i dipendenti
senza account (`profile_id` e `role` vuoti). Niente email, telefono, costi, stato o note. `employees` non cambia
(sarà la 0011).

### Rilascio (progetto di prova)

Applicare la 0010 **prima** di pubblicare l'app di questo branch. L'app è tollerante: se `people_directory()` non
esiste ancora (errore `PGRST202`) continua a funzionare e scrive in console
`[EDILCONTROL] people_directory() non disponibile…`. Senza la 0010, però, i nomi dei colleghi restano quelli letti
dalle tabelle.

1. **Prima**, nel *SQL Editor*:

   ```sql
   -- 0009 presente, 0010 assente (attese: true, false)
   select exists (select 1 from pg_proc where proname = 'site_financials')  as economici_0009,
          exists (select 1 from pg_proc where proname = 'people_directory') as privacy_0010;

   -- Conteggi da confrontare dopo (la 0010 non modifica dati)
   select (select count(*) from public.activities) as attivita, (select count(*) from public.profiles) as profili,
          (select count(*) from public.equipment) as mezzi, (select count(*) from public.equipment_assignments) as assegnamenti;

   -- Realtime: nessuna di queste tabelle deve essere pubblicata (atteso: nessuna riga). Se compaiono, NON procedere
   -- e segnalarlo: Realtime va verificato a parte con i tre utenti.
   select pubname, tablename from pg_publication_tables
    where schemaname = 'public'
      and tablename in ('activities', 'profiles', 'employees', 'equipment', 'equipment_assignments', 'sites');

   -- Mezzi: responsabile e cantiere coerenti con l'assegnazione aperta (atteso: nessuna riga)
   select e.code from public.equipment e
     join public.equipment_assignments a on a.equipment_id = e.id and a.end_date is null
    where a.responsible_id is distinct from e.responsible_id or a.site_id is distinct from e.site_id;
   ```

2. **Applicare** la 0010: `npx supabase db push` (deve proporre solo `20261210000010_privacy_ruoli`) oppure incollare
   ed eseguire tutto `supabase/migrations/20261210000010_privacy_ruoli.sql` nel *SQL Editor*. Se policy, funzioni o
   privilegi non risultano quelli attesi, la migrazione si interrompe con `0010: …` e non lascia nulla a metà. Se è
   stata incollata a mano e in futuro si userà la CLI: `npx supabase migration repair --status applied 20261210000010`.
3. **Dopo**: rieseguire i conteggi del punto 1 (identici) e

   ```sql
   -- Attese: true, false (funzione presente, non eseguibile da anon)
   select to_regprocedure('public.people_directory()') is not null,
          has_function_privilege('anon', 'public.people_directory()', 'EXECUTE');
   ```

4. Unire il branch, pubblicare l'app, eseguire le verifiche curl qui sotto e la prova nel browser:
   - **operaio**: «Le mie attività» e «Il mio cantiere» mostrano solo le sue attività; i nomi di colleghi e autori
     nei rapportini e nelle attività compaiono per esteso (non «Utente sconosciuto» né «—»);
   - **capocantiere**: *Mezzi e attrezzature* mostra solo BET-01, ESC-01 e il furgone FUR-01 (di cui è
     responsabile); nel registro movimenti e nei rapportini i nomi compaiono per esteso;
   - **titolare**: nulla cambia.

In caso di problemi: `docs/rollback/0010_privacy_ruoli.sql` (riapre le letture della 0002; nessun dato da
ripristinare).

### Verifiche via API (curl)

Stesse variabili e funzioni `token` e `api` del §7. Con la RLS le righe non autorizzate **non compaiono**: la risposta
è HTTP 200 con un elenco più corto (o vuoto), non un errore.

```bash
EMP_GIUSEPPE=de000000-0002-4000-8000-000000000003
EMP_LUCA=de000000-0002-4000-8000-000000000001
```

**Operaio** (`$T_OPERAIO`):

```bash
api "$T_OPERAIO" GET "/rest/v1/activities?select=id,assignee_id"                         # 200: solo assignee_id = $EMP_GIUSEPPE (3 nel seed)
api "$T_OPERAIO" GET "/rest/v1/activities?select=id&assignee_id=neq.$EMP_GIUSEPPE"       # 200: []
api "$T_OPERAIO" GET "/rest/v1/activities?select=id&assignee_id=is.null"                 # 200: []
api "$T_OPERAIO" GET "/rest/v1/profiles?select=id,full_name,email"                       # 200: una sola riga (il proprio profilo)
api "$T_OPERAIO" GET "/rest/v1/profiles?select=email&role=eq.admin"                      # 200: []
api "$T_OPERAIO" GET "/rest/v1/equipment?select=id,code"                                 # 200: []
api "$T_OPERAIO" GET "/rest/v1/equipment?select=id&responsible_id=eq.$EMP_GIUSEPPE"      # 200: [] (anche se responsabile di BET-01)
api "$T_OPERAIO" GET "/rest/v1/equipment_assignments?select=id"                          # 200: []
api "$T_OPERAIO" GET "/rest/v1/sites?select=id,equipment(code),equipment_assignments(id)"  # 200: il suo cantiere, con equipment e equipment_assignments vuoti
api "$T_OPERAIO" POST "/rest/v1/rpc/people_directory" '{}'                               # 200: 9 nomi nel seed, solo le 4 colonne
```

**Capocantiere** (`$T_CAPO`):

```bash
api "$T_CAPO" GET "/rest/v1/activities?select=id,site_id"            # 200: solo i suoi 3 cantieri (11 attività nel seed)
api "$T_CAPO" GET "/rest/v1/profiles?select=id,email"                # 200: una sola riga
api "$T_CAPO" GET "/rest/v1/equipment?select=code"                   # 200: BET-01, ESC-01, FUR-01
api "$T_CAPO" GET "/rest/v1/equipment?select=code&code=eq.PON-01"    # 200: [] (cantiere di Andrea)
api "$T_CAPO" GET "/rest/v1/equipment_assignments?select=id,equipment_id,site_id"   # 200: solo sui suoi cantieri o sul furgone
api "$T_CAPO" POST "/rest/v1/rpc/people_directory" '{}'              # 200: 9 nomi
api "$T_CAPO" PATCH "/rest/v1/equipment?code=eq.FUR-01" '{"notes": "x"}'           # 204 senza effetto (scrive solo il titolare)
```

**Titolare** (`$T_ADMIN`): attività, profili (4), mezzi (7) e assegnamenti tutti; `people_directory` 9 nomi.

**anon** (senza `Authorization`, solo `apikey`):

```bash
curl -s -w '\n→ HTTP %{http_code}\n' "$SB_URL/rest/v1/profiles?select=id" -H "apikey: $SB_KEY"                 # 401/403: nessun privilegio
curl -s -w '\n→ HTTP %{http_code}\n' -X POST "$SB_URL/rest/v1/rpc/people_directory" -H "apikey: $SB_KEY" \
  -H "Content-Type: application/json" -d '{}'                                                                    # 401/403/404: non eseguibile
```

**Realtime**: in locale (PGlite) non esiste il servizio Realtime. `npm run db:verify` controlla che nessuna di queste
tabelle sia in una *publication* e la query del punto 1 fa lo stesso sul progetto. Finché non sono pubblicate,
Realtime non può trasmettere righe di queste tabelle. Se un giorno andassero pubblicate, va verificato con i tre utenti
che un abbonamento `postgres_changes` non riceva righe che la lettura diretta non mostra.

Le stesse verifiche, senza rete, sono in `npm run db:verify` (sezione «Privacy per ruolo (0010)»).

## 9. Migrazione 0011: privacy dei dipendenti

| | Titolare | Capocantiere | Operaio |
|---|---|---|---|
| Dipendenti (righe) | tutti | **sé stesso e il personale dei cantieri che gestisce** | sé stesso |
| Telefono, email | tutti | del suo personale | i propri |
| Stato, data di assunzione, note | con `employee_private()` | **no** | **no, nemmeno i propri** |
| Disponibilità (`availability`) | sì | sì: `attivo` / `assente` / `non_attivo` (ferie e malattia sono entrambe «assente») | la propria |
| Assegnazioni ai cantieri | tutte | **solo dei suoi cantieri** | nessuna (come prima) |

Inoltre:
- **Assegnatario delle attività**: deve lavorare nel cantiere dell'attività o esserne il capocantiere, altrimenti
  (0010) non vedrebbe l'attività. Lo controlla un trigger quando cambiano assegnatario o cantiere (`EC_DATI`); le
  attività esistenti fuori regola restano modificabili finché non si cambia l'assegnatario.
- **Rapportino**: il capocantiere può indicare operai di altri cantieri (prestito), scelti dall'elenco dei nomi
  (`people_directory()`, nel menu con «· altro cantiere»). `save_daily_report` accetta solo dipendenti della stessa
  organizzazione (`EC_DATI`) e attivi (`EC_STATO` se `non_attivo`).
- Nessun dato modificato; registro, movimenti e idempotenza invariati.

### Rilascio (progetto di prova)

Applicare la 0011 **subito prima di pubblicare** l'app di questo branch: l'app nuova legge `availability`, che non
esiste prima della 0011, e l'app precedente legge `status`, `notes` e `hire_date`, che dopo la 0011 non sono più
leggibili (in entrambi i casi la lettura dei dipendenti fallisce, senza esporre dati).

1. **Prima**, nel *SQL Editor*:

   ```sql
   -- 0010 presente, 0011 assente (attese: true, false)
   select exists (select 1 from pg_proc where proname = 'people_directory') as privacy_0010,
          exists (select 1 from pg_proc where proname = 'employee_private') as dipendenti_0011;

   -- Fotografia da confrontare dopo (la 0011 non modifica dati)
   select status, count(*) from public.employees group by status order by status;
   select count(*) as assegnazioni from public.site_assignments;

   -- Attività con assegnatario che non può accedere al cantiere (restano modificabili, ma conviene correggerle)
   select a.id, a.title, a.site_id, a.assignee_id
     from public.activities a join public.employees e on e.id = a.assignee_id
    where e.site_id is distinct from a.site_id
      and not exists (select 1 from public.sites s where s.id = a.site_id and s.foreman_id = e.id);

   -- Realtime: nessuna riga attesa (come per la 0010)
   select pubname, tablename from pg_publication_tables
    where schemaname = 'public' and tablename in ('employees', 'site_assignments', 'activities');
   ```

2. **Applicare** la 0011: `npx supabase db push` (solo `20261210000011_privacy_dipendenti`) oppure incollare ed eseguire
   tutto `supabase/migrations/20261210000011_privacy_dipendenti.sql`. Se privilegi, policy, funzioni o trigger non sono
   quelli attesi, si interrompe con `0011: …` e non lascia nulla a metà. Se incollata a mano:
   `npx supabase migration repair --status applied 20261210000011`.
3. **Dopo**:

   ```sql
   -- Attese: false, false, false, true
   select has_column_privilege('authenticated', 'public.employees', 'status', 'SELECT'),
          has_column_privilege('authenticated', 'public.employees', 'notes', 'SELECT'),
          has_column_privilege('authenticated', 'public.employees', 'hire_date', 'SELECT'),
          has_column_privilege('authenticated', 'public.employees', 'availability', 'SELECT');

   -- Disponibilità coerente con lo stato (atteso: nessuna riga)
   select id from public.employees
    where availability <> case status when 'attivo' then 'attivo' when 'non_attivo' then 'non_attivo' else 'assente' end;
   ```

   Rieseguire la fotografia del punto 1: identica.
4. Unire il branch, pubblicare l'app, poi curl e prova nel browser:
   - **capocantiere**: *Personale* mostra solo il suo personale, con stato «Attivo», «Assente» o «Non attivo» (mai
     «In ferie»); il filtro per stato offre le stesse tre voci; nel rapportino «Aggiungi persona» elenca anche gli
     operai di altri cantieri con «· altro cantiere» e il salvataggio va a buon fine; nell'attività l'assegnatario si
     sceglie solo tra il personale del cantiere e il suo capocantiere;
   - **operaio**: nella home e nel profilo nessuna nota né stato di malattia;
   - **titolare**: stato, data di assunzione e note visibili come prima.

In caso di problemi: `docs/rollback/0011_privacy_dipendenti.sql` (riapre le letture della 0010; nessun dato da
ripristinare).

### Verifiche via API (curl)

Stesse variabili e funzioni `token` e `api` del §7; ID del seed:

```bash
EMP_LUCA=de000000-0002-4000-8000-000000000001
EMP_GIUSEPPE=de000000-0002-4000-8000-000000000003
EMP_PAOLO=de000000-0002-4000-8000-000000000004      # cantiere di Andrea (Condominio)
EMP_DAVIDE=de000000-0002-4000-8000-000000000006     # Villa Rossi (cantiere di Luca)
SITE_VILLA=de000000-0003-4000-8000-000000000001
SITE_BIANCHI=de000000-0003-4000-8000-000000000004
```

**Capocantiere** (`$T_CAPO`):

```bash
api "$T_CAPO" GET "/rest/v1/employees?select=id,first_name,phone,email,availability"   # 200: 5 righe (lui + personale di Villa e Capannone)
api "$T_CAPO" GET "/rest/v1/employees?select=id&id=eq.$EMP_PAOLO"                      # 200: [] (altro cantiere)
api "$T_CAPO" GET "/rest/v1/employees?select=status"                                   # 403, 42501
api "$T_CAPO" GET "/rest/v1/employees?select=notes"                                    # 403, 42501
api "$T_CAPO" GET "/rest/v1/employees?select=id&status=eq.malattia"                    # 403, 42501 (anche come filtro)
api "$T_CAPO" GET "/rest/v1/employees?select=id&order=hire_date"                       # 403, 42501 (anche come ordinamento)
api "$T_CAPO" GET "/rest/v1/employees?select=*"                                        # 403, 42501
api "$T_CAPO" POST "/rest/v1/rpc/employee_private" '{}'                                # 400, EC_PERMESSO
api "$T_CAPO" GET "/rest/v1/site_assignments?select=id,site_id"                        # 200: solo i suoi cantieri
# Attività: assegnatario che lavora altrove → 400, EC_DATI; personale del cantiere → 201
api "$T_CAPO" POST "/rest/v1/activities" "{\"organization_id\":\"de000000-0012-4000-8000-000000000001\",\"site_id\":\"$SITE_BIANCHI\",\"title\":\"Prova\",\"category\":\"varie\",\"start_date\":\"2026-12-10\",\"due_date\":\"2026-12-11\",\"assignee_id\":\"$EMP_GIUSEPPE\"}"
api "$T_CAPO" POST "/rest/v1/activities" "{\"organization_id\":\"de000000-0012-4000-8000-000000000001\",\"site_id\":\"$SITE_VILLA\",\"title\":\"Prova\",\"category\":\"varie\",\"start_date\":\"2026-12-10\",\"due_date\":\"2026-12-11\",\"assignee_id\":\"$EMP_DAVIDE\"}"
# Rapportino con un operaio in prestito (Paolo, altro cantiere) → 200 con numero RAP-…
api "$T_CAPO" POST "/rest/v1/rpc/save_daily_report" "{\"p\":{\"id\":\"$(uuidgen)\",\"site_id\":\"$SITE_VILLA\",\"date\":\"2026-12-10\",\"weather\":\"sereno\",\"temperature\":\"8\",\"problems\":\"\",\"delays\":\"\",\"notes\":\"Prova 0011\",\"incident\":{\"occurred\":false,\"description\":\"\"},\"workers\":[{\"employee_id\":\"$EMP_PAOLO\",\"hours\":\"8\"}],\"works\":[],\"materials\":[]}}"
```

Le prove di scrittura creano un'attività e una bozza di rapportino: eliminarle dall'app (o lasciarle, sono dati di
prova).

**Operaio** (`$T_OPERAIO`):

```bash
api "$T_OPERAIO" GET "/rest/v1/employees?select=id,first_name,availability"   # 200: una riga (sé stesso)
api "$T_OPERAIO" GET "/rest/v1/employees?select=status,notes"                 # 403, 42501: nemmeno i propri
api "$T_OPERAIO" POST "/rest/v1/rpc/employee_private" '{}'                    # 400, EC_PERMESSO
api "$T_OPERAIO" GET "/rest/v1/site_assignments?select=id"                    # 200: []
```

**Titolare** (`$T_ADMIN`):

```bash
api "$T_ADMIN" GET  "/rest/v1/employees?select=status"                           # 403, 42501: anche lui non dalla tabella
api "$T_ADMIN" POST "/rest/v1/rpc/employee_private" '{}'                         # 200: 8 righe con status, hire_date, notes
api "$T_ADMIN" PATCH "/rest/v1/employees?id=eq.$EMP_DAVIDE" '{"status":"malattia"}'   # 204
api "$T_CAPO"  GET  "/rest/v1/employees?select=availability&id=eq.$EMP_DAVIDE"   # 200: "assente" (non «malattia»)
api "$T_ADMIN" PATCH "/rest/v1/employees?id=eq.$EMP_DAVIDE" '{"status":"attivo"}'     # 204: ripristino
```

**anon**: `curl -s "$SB_URL/rest/v1/employees?select=id" -H "apikey: $SB_KEY"` → 401/403.

Le stesse verifiche, senza rete, sono in `npm run db:verify` (sezione «Dipendenti e assegnatari (0011)»).

## 10. Migrazione 0012 e prova senza campo (coda offline)

La 0012 aggiunge `submit_daily_report_once` e la tabella `report_submissions` (invio del rapportino idempotente).
Non modifica dati né funzioni esistenti. Applicarla **prima** di pubblicare l'app di questo branch: senza la 0012
l'invio del rapportino dalla coda risponde «funzione non trovata» e la voce resta in coda («richiede attenzione»
dopo 5 tentativi), senza perdere nulla.

```bash
supabase db push   # oppure: SQL Editor › incolla 20261210000012_invio_rapportino_idempotente.sql › Run
```

Verifica nel SQL Editor:

```sql
select has_function_privilege('anon', 'public.submit_daily_report_once(uuid,text)', 'execute');          -- false
select has_function_privilege('authenticated', 'public.submit_daily_report_once(uuid,text)', 'execute'); -- true
select has_table_privilege('authenticated', 'public.report_submissions', 'select');                       -- false
```

### Prova a mano (telefono)

Con il capocantiere (Luca) sul telefono, app aperta e dati caricati:

1. Annota la giacenza di un articolo nel magazzino principale (es. Cemento: 20 sacchi).
2. Attiva la **modalità aereo**.
3. *Registra consumo*: 4 sacchi per il tuo cantiere. Dopo qualche secondo il modulo si chiude con l'avviso giallo
   «Salvato sul telefono: verrà inviato appena c'è campo».
   - In alto compare «1 in attesa di invio» (giallo).
   - In Magazzino › Movimenti il consumo compare **a parte**, con l'etichetta «In attesa di invio»; la giacenza
     resta 20.
4. **Chiudi l'app** (o la scheda). Se il browser chiede conferma, conferma l'uscita: la coda resta sul telefono.
5. **Riattiva la rete**, poi riapri l'app. Senza service worker l'app non si apre in modalità aereo: va riaperta
   con la rete attiva.
6. Entro pochi secondi la pastiglia gialla scompare. In Magazzino › Movimenti c'è **un solo** consumo di 4 sacchi
   e la giacenza è 16.
7. Controllo nel SQL Editor (deve restituire **una** riga, con `client_recorded_at` all'ora del punto 3 e
   `occurred_at` all'ora del punto 6):

   ```sql
   select id, quantity, client_recorded_at, occurred_at, operation_key
   from stock_movements where source_type = 'consumo' order by seq desc limit 3;
   ```

Varianti:
- **Rifiutata**: in modalità aereo registra un consumo superiore alla giacenza **sul server** (riducila prima da
  un altro dispositivo). Al ritorno della rete compare «1 rifiutata» (rosso) con il messaggio di giacenza
  insufficiente. *Correggi e rinvia* riapre il modulo con gli stessi dati; con una quantità valida parte.
  *Annulla* chiede conferma.
- **Due schede**: due schede aperte con la stessa coda; al ritorno della rete il movimento resta uno solo.
- **Uscita con la coda piena**: *Esci* chiede conferma; riaccedendo con lo stesso utente la coda parte. Con un
  altro utente sullo stesso telefono non parte (e non si vede).
- **Rapportino**: in modalità aereo *Salva e invia* → l'elenco mostra il salvataggio e l'invio «In attesa di
  invio»; alla ripresa partono in quest'ordine.

## 11. Migrazioni 0013–0015 (ubicazioni, operazioni a righe, categorie, inventario iniziale)

Si applicano **nell'ordine**, a mano, dal SQL Editor. Ognuna in un solo Run.
1. `20261210000013_scorta_magazzini_fissi.sql` ricrea `_post_movement`, uguale alla 0006 tranne la somma dell'avviso «scorta bassa», che ora conta solo i magazzini `principale` e `deposito`. Non tocca dati.
2. `20261210000014_categorie_articoli.sql` aggiunge solo strutture nuove:
   - la tabella `product_categories`;
   - le colonne facoltative `products.category_id` e `products.subcategory_id`, con i loro trigger;
   - l'RPC `create_product_category`;
   - il default `'varie'` sulla vecchia colonna `category`.

   I dati esistenti non cambiano.
3. `20261210000015_inventario_iniziale.sql` aggiunge l'RPC `import_initial_inventory`.

Verifica nel SQL Editor:

```sql
select has_function_privilege('anon', 'public.import_initial_inventory(jsonb)', 'execute');          -- false
select has_function_privilege('authenticated', 'public.import_initial_inventory(jsonb)', 'execute'); -- true
select has_function_privilege('anon', 'public.create_product_category(uuid,text)', 'execute');       -- false
select has_function_privilege('authenticated', 'public._post_movement(uuid,jsonb)', 'execute');     -- false
select count(*) from product_categories;                                                             -- 0 (nessun seed)
```

### Prova a mano

**Come titolare:**
1. Apri Magazzino › ⋯ › *Inventario iniziale da file*.
2. Scarica i due modelli e scegli un magazzino fisso **senza movimenti**.
3. Carica i modelli con un'unità sbagliata (es. `XYZ`): la riga è in rosso e *Importa* resta disabilitato.
4. Correggi e importa. Compare «Import completato: MOV-…».
5. In Giacenze trovi gli articoli `ESE-…` con «COMPONENTI › VALVOLE» e la colonna del magazzino.
6. Ricarica gli stessi file: le righe quantità sono in errore («ha già movimenti»).
7. Apri un articolo › *Modifica*:
   - categoria e sottocategoria con «+ Nuova»;
   - in «Dove si trova» scegli o crea l'ubicazione;
   - salva e controlla il percorso nel dettaglio.
8. *Registra operazione* › Carico:
   - aggiungi 3 articoli, di cui uno due volte: resta una riga sola;
   - inserisci il DDT;
   - *Controlla* › *Conferma*.

   In Movimenti compare un solo MOV con le righe espandibili.
9. Affida a un furgone tanto materiale da scendere sotto la scorta nei magazzini fissi: compare l'avviso «scorta bassa» anche se il totale è sopra.

**Come capocantiere:**
1. In Magazzino vedi solo i magazzini a cui hai accesso, senza errori.
2. *Operazione* propone solo consumo, rientro e reso al cantiere.
3. In modalità aereo un consumo a due righe va in coda («In attesa di invio») e alla ripresa della rete diventa un solo MOV.
4. La pagina dell'inventario iniziale non è nel menu. Aperta a mano, risponde che serve il permesso.

## 12. Migrazione 0016: magazzini temporanei (furgoni, squadre, cantieri)

`20261210000016_magazzini_temporanei.sql` si applica a mano dal SQL Editor, in un solo Run. Aggiunge solo strutture nuove e non modifica i dati esistenti:
- la tabella `stock_counts` (conte di fine giornata), immutabile come il registro;
- le colonne facoltative `stock_operations.count_id` e `stock_operations.adjustment_reason` (ammanco, rotto, smarrito, eccedenza);
- il trigger `warehouses_01_new_van`, che agisce solo sugli **inserimenti**: un nuovo furgone richiede targa e mezzo, mentre i furgoni esistenti non vengono toccati;
- l'RPC `register_stock_count`;
- `set_warehouse_responsible` ricreata: cambia solo il testo dell'audit, che ora contiene i nomi («Responsabile di X: A → B»).

Verifica nel SQL Editor:

```sql
select has_function_privilege('anon', 'public.register_stock_count(jsonb)', 'execute');            -- false
select has_function_privilege('authenticated', 'public.register_stock_count(jsonb)', 'execute');   -- true
select has_function_privilege('anon', 'public.set_warehouse_responsible(uuid,uuid)', 'execute');   -- false
select has_function_privilege('authenticated', 'public._count_qty(text,text)', 'execute');         -- false
select count(*) from stock_counts;                                                                 -- 0
select count(*) from stock_operations where count_id is not null or adjustment_reason is not null; -- 0
```

### Mezzo da usare per il furgone di prova

Nel seed c'è **un solo mezzo della categoria Veicoli**, `FUR-01 Furgone cassonato 35 q`, ed è già collegato al furgone del seed `FUR-01` (targa `XX000EC`), il cui responsabile è già Giuseppe. Un mezzo può essere collegato a un solo magazzino aperto, quindi **non c'è un veicolo libero** per creare un furgone nuovo.

Con Supabase la scheda *Mezzi* non salva ancora («Disponibile a breve»). Il veicolo di prova va quindi creato dal SQL Editor, con dati inventati:

```sql
insert into public.equipment (organization_id, code, name, category, status, notes)
values ('de000000-0012-4000-8000-000000000001', 'FUR-02', 'Furgone di prova', 'veicoli', 'disponibile',
        'Mezzo inventato per il collaudo dei magazzini temporanei.')
on conflict (organization_id, code) do nothing;
```

In alternativa si può fare la prova sul furgone `FUR-01` del seed, che ha già Giuseppe come responsabile. In quel caso si saltano i passi 1–2 qui sotto.

### Prova a mano su Vercel

**Come titolare:**
1. Magazzino › *Furgoni e squadre* › *Nuovo* › Furgone:
   - mezzo `FUR-02 Furgone di prova`, targa `ZZ999EC` (inventata);
   - responsabile **Giuseppe Esposito**, codice proposto;
   - *Crea*: si apre la scheda del furgone, vuota.
2. Prima di questo, prova *Crea* senza targa: compare l'errore «Furgone: indica la targa.» e non viene creato nulla. Anche il server rifiuta un nuovo furgone senza targa o senza mezzo.
3. *Affida*: dal Magazzino centrale aggiungi due articoli, per esempio 10 sacchi di un articolo e 5 pezzi di un altro.
   - Nel passo *Controlla* compare «Affidato a: Giuseppe Esposito (responsabile di …)».
   - *Conferma* resta disabilitato finché non spunti la casella.
   - Conferma, poi *Stampa foglio*: un A4 con numero MOV, da → a, targa, responsabile, righe, firme e «Documento interno, non è un DDT». Prova *Salva come PDF*.
4. *Cambia responsabile*: scegli un'altra persona e poi rimetti Giuseppe. Nello storico compaiono i due cambi con i nomi e non c'è nessun movimento nuovo.

**Come operaio Giuseppe** (telefono, 375 px):
1. Nella home compare la scheda «Materiale affidato a te» con il furgone `FUR-02`.
2. Aprila: vedi la giacenza (10 e 5) e lo storico dell'affidamento.
3. *Consumo*: scarica 7 sacchi sul cantiere Villa Rossi e conferma. La giacenza diventa 3.
4. In modalità aereo, ripeti un consumo di 1: va in coda («In attesa di invio»). Alla ripresa della rete diventa un MOV.
5. *Conta di fine giornata*:
   - inserisci un numero diverso dal residuo per un articolo, per esempio 1 in meno;
   - il motivo diventa obbligatorio: scegli «Ammanco»;
   - *Controlla* mostra il responsabile; conferma.
   - Compare «Conta CONTA-… registrata» e, nello storico, una rettifica con motivo «Ammanco».
6. Il furgone di un altro e i magazzini fissi non compaiono, senza errori.

**Come titolare, dopo la conta:**
1. Nella scheda del furgone compaiono la conta e la rettifica con il motivo.
2. In *Furgoni e squadre* › «Ammanchi e rettifiche per responsabile», Giuseppe ha l'ammanco nel periodo corrente. Il capocantiere e l'operaio non vedono questa sezione.
3. *Rabbocca*: dal Magazzino centrale imposta «deve avere» 10 sull'articolo con residuo. L'anteprima mostra la differenza; al *Controlla* l'operazione è una sola, con la nota «Rabbocco».
4. *Chiudi*: con materiale dentro, il dialog elenca gli articoli e propone *Fai il rientro di tutto*.
   - Esegui il rientro, controlla e conferma.
   - Riapri *Chiudi*: ora il furgone si chiude e sparisce dall'elenco, salvo con «Mostra chiusi».
5. *Affida* a un cantiere senza magazzino («Cantiere X – nuovo magazzino di cantiere»): il server crea il magazzino `CANT-…` una sola volta. Un secondo affidamento allo stesso cantiere va nello stesso magazzino.

**Come capocantiere Luca:**
1. *Furgoni e squadre* elenca solo i magazzini temporanei dei suoi cantieri. Il furgone di Giuseppe non c'è e non ci sono errori.
2. Non ha *Nuovo*, *Affida*, *Cambia responsabile* né *Chiudi*. Il *Rientro* c'è solo sui magazzini dei suoi cantieri.
3. Aprendo a mano l'indirizzo della scheda del furgone di Giuseppe compare «magazzino non trovato», senza errori né dati.

Verifica dal SQL Editor dopo la prova:

```sql
select c.number, w.code, e.first_name || ' ' || e.last_name as responsabile, jsonb_array_length(c.lines) as righe
  from stock_counts c join warehouses w on w.id = c.warehouse_id join employees e on e.id = c.employee_id;
select o.number, o.kind, o.adjustment_reason, o.employee_id, o.document_ref
  from stock_operations o where o.count_id is not null;
select summary from audit_logs where action = 'magazzino.responsabile' order by id desc limit 3;
```

## 13. Migrazione 0017: consumi solo da materiale affidato

**Ordine:** applica la 0017 dal SQL Editor **prima** di pubblicare l'app: il client legge `daily_report_materials.employee_id`.
La 0018 (lavori degli operai) viene dopo.

Controlli dopo l'applicazione:

```sql
select proname, prosecdef, proconfig from pg_proc
 where proname in ('report_material_sources','regularize_report_return','assign_and_consume','_consume_allowed','_authorized_people','_material_user');
select polname, pg_get_expr(polqual, polrelid) from pg_policy where polname like 'drm_%';
select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'daily_report_materials'::regclass and contype = 'c';
```

Prova (dati dimostrativi):

1. Titolare: affida 6 sacchi di cemento a FUR-01 (Giuseppe).
2. Luca: rapportino su Villa Rossi con Giuseppe presente, riga «Materiale affidato» da FUR-01, «Chi l'ha usato» Giuseppe, invia.
   Una riga in `stock_movements` con `user_id` = profilo di Luca ed `employee_id` = Giuseppe.
3. **Caso di collaudo:** il titolare respinge, Luca riapre, porta la quantità da 4 a 2 e reinvia → **un solo**
   `reso_cantiere` da 2 verso FUR-01, `employee_id` = Giuseppe, chiave `…:line:{riga}:rettifica:1`. Un reinvio identico non scrive nulla.
4. Facoltativo, origine chiusa: rientra tutto da FUR-01 e chiudilo; riduci di nuovo la riga e reinvia → errore
   «Avvisa il titolare…». Il titolare usa «Regolarizza reso» nella scheda del rapportino; poi il reinvio passa senza movimenti.
5. «Affida e consuma» (Magazzino › Furgoni e squadre) con due articoli: due operazioni, quattro movimenti, `user_id` titolare.
6. Una bozza vecchia con riga «Dal magazzino fisso» si apre e si salva; l'invio chiede di sostituirla con materiale affidato.

```sql
select operation_key, type, quantity, from_warehouse_id, to_warehouse_id, employee_id, user_id
  from stock_movements where source_type = 'rapportino' order by seq desc limit 5;
```

**Rollback:** `docs/rollback/0017_consumi_affidati.sql` (si rifiuta se esistono dati nuovi non rappresentabili prima della 0017).

### 13b. Migrazione 0018: lavori degli operai

Applica la 0018 **dopo** la 0017 dal SQL Editor. Dal pacchetto 7c l'app la usa in modalità Supabase: registrazione,
correzione e verifica dei lavori (solo online) e salvataggio del rapportino con `save_daily_report_with_work`
(in coda offline). Le foto dei lavori restano fuori; lo stato «In verifica» dell'operaio esiste solo in demo.

```sql
select proname, prosecdef, proconfig from pg_proc
 where proname in ('register_work_entry','update_work_entry','review_work_entry','save_daily_report_with_work');
select tgname, tgrelid::regclass from pg_trigger where tgname like 'guard_%' and tgrelid::regclass::text in
  ('work_entries','work_entry_events','report_save_requests','daily_reports');
select table_name, grantee, privilege_type from information_schema.role_table_grants
 where table_name in ('work_entries','work_entry_events','report_save_requests') and grantee in ('anon','authenticated');  -- atteso: nessuna riga
select distinct table_name, grantee, privilege_type from information_schema.column_privileges
 where table_name in ('work_entries','work_entry_events','report_save_requests') and grantee in ('anon','authenticated');  -- atteso: solo SELECT di authenticated sulle prime due
```

Attese quattro funzioni con `prosecdef = true` e `search_path=public`.

Prova (utenti di prova, dati inventati): Giuseppe registra un lavoro da FUR-01 (dopo un affidamento) con
`select register_work_entry('{…}')`; Luca lo conferma con `review_work_entry`; Luca salva il rapportino con
`save_daily_report_with_work(…, array['<id lavoro>'], '<uuid>')`, ripete la stessa chiamata (risposta con
`duplicate: true`, nessuna riga nuova) e la ripete con contenuto diverso (`EC_CHIAVE`); poi invia. Controllo:

```sql
select seq, action, event_key from work_entry_events where work_entry_id = '<id>' order by seq;
select operation_key, report_id from report_save_requests order by created_at desc limit 3;
```

#### Prova dall'app con i tre ruoli (pacchetto 7c)

Utenti di prova della sezione 3, dati inventati, telefono a 375 px o Chromium in modalità mobile.

1. **Operaio** (Giuseppe), online: Home › «Registra lavoro», attività del cantiere di prova, 3 ore, avanzamento
   +10%, un materiale dal magazzino affidato. Il passo foto mostra la nota «arriveranno con l'archivio».
   Invia: messaggio «Lavoro inviato al capocantiere». In «I miei lavori» compare con il numero dato dal server.
2. **Rete caduta durante l'invio** (operaio): ripeti il punto 1. In DevTools › Network metti **Offline** subito
   dopo il tocco su «Invia» (oppure attiva la modalità aereo sul telefono). Dovresti vedere un errore di rete e il
   modulo ancora aperto con i dati. Torna online e premi di nuovo «Invia» **senza cambiare nulla**: atteso
   «Già inviato: nulla è stato registrato due volte» oppure «Lavoro inviato», mai due lavori.
3. **Stessa chiave, dati diversi** (operaio): ripeti il punto 2. Prima di reinviare, cambia le ore. Atteso il
   riquadro «Questo invio è già partito con dati diversi» e il pulsante «Nuova chiave e rileggi dal server».
   Premilo: «I miei lavori» mostra la prima versione. Se ne manca, invia di nuovo (chiave nuova).
4. **Senza rete** (operaio): offline prima di «Invia». Atteso «Serve la connessione…», i dati restano nel modulo.
5. **Capocantiere** (Luca): «Lavori degli operai» vede i lavori dei **suoi** cantieri e nessun altro. Apre il
   lavoro, «Conferma». Su un secondo lavoro «Chiedi correzione» con un motivo; l'operaio lo corregge e lo reinvia.
6. **Capocantiere, rapportino**: nuovo rapportino dello stesso cantiere e giorno, «Importa lavori confermati»,
   «Salva». Atteso «Rapportino salvato», senza l'avviso «i lavori non sono stati collegati».
7. **Reinvio senza doppioni** (capocantiere): ripeti il punto 6 con un altro rapportino, offline prima di
   «Salva». Atteso: salvataggio «in coda», 1 operazione in attesa. Ricarica la pagina (la coda resta), torna
   online e premi «Riprova ora»: la coda si svuota e il rapportino compare una volta sola.
8. **Titolare**: apre i lavori dei punti 1–5. Nella sezione «Storico della verifica» vede ogni evento
   (n°, chi, quando) con i campi cambiati prima → dopo e il collegamento al rapportino. Capocantiere e operaio
   non vedono quella sezione (è una scelta d'interfaccia: la RLS lascia loro leggere gli eventi dei lavori visibili).
9. **Operaio**: «I miei lavori» mostra solo i suoi (la RLS, non un filtro del client). Verifica con l'API,
   come nella sezione 7, che con il suo token `GET /rest/v1/work_entries?select=id,author_id` restituisca solo
   righe con `author_id` uguale al suo profilo.

Controllo delle righe (SQL Editor, come `postgres`; `report_save_requests` non è leggibile dall'API):

```sql
-- un lavoro per invio, collegato a un solo rapportino
select number, status, author_id, report_id, event_seq, operation_key from work_entries
 where date = current_date order by number;
-- nessuna chiave usata due volte (atteso: nessuna riga)
select operation_key, count(*) from work_entries group by 1 having count(*) > 1;
-- eventi senza buchi né doppioni per lavoro (atteso: nessuna riga)
select work_entry_id, count(*), max(seq) from work_entry_events group by 1 having count(*) <> max(seq);
-- una richiesta di salvataggio per chiave e il rapportino giusto
select operation_key, report_id, created_at from report_save_requests order by created_at desc limit 5;
-- nessun rapportino doppio per lo stesso cantiere e giorno creato dalla prova
select site_id, date, count(*) from daily_reports where date = current_date group by 1, 2 order by 3 desc;
```

**Ripiego (solo se la 0018 manca):** in un progetto senza `save_daily_report_with_work` il rapportino si salva
lo stesso con `save_daily_report` e compare l'avviso «Rapportino salvato, ma i lavori non sono stati collegati»;
i lavori restano confermati e non collegati. Non è stato provato contro un PostgREST reale.

**Rollback:** `docs/rollback/0018_lavori_operai.sql` (si rifiuta se una delle tre tabelle ha righe; la 0017 resta).

## 14. Migrazione 0019: Impostazioni › Magazzino

Applica la 0019 **dopo** la 0018 dal SQL Editor. Controlli:

```sql
select proname, prosecdef, proconfig from pg_proc
 where proname in ('rename_warehouse','close_warehouse','rename_location','set_location_active',
                   'rename_product_category','set_product_category_active','log_warehouse_rename');
select grantee, privilege_type from information_schema.role_table_grants
 where table_name = 'warehouses' and grantee = 'authenticated' and privilege_type = 'UPDATE';     -- atteso: nessuna riga
select distinct grantee, privilege_type from information_schema.column_privileges
 where table_name = 'warehouses' and grantee = 'authenticated' and privilege_type = 'UPDATE';     -- atteso: nessuna riga
select tgname from pg_trigger where tgrelid = 'public.warehouse_renames'::regclass and not tgisinternal;
```

Attese sette funzioni con `prosecdef = true` e `search_path=public`; su `warehouse_renames` i trigger di
immutabilità (UPDATE, DELETE, TRUNCATE).

Prova a mano (utenti di prova, dati inventati): da titolare apri Impostazioni › Magazzino, rinomina un deposito,
crea «Scaffale prova» con due sotto-ubicazioni, disattivalo (la conferma dice «2 sotto-ubicazioni») e riattivalo
(le figlie restano disattivate); prova a chiudere il magazzino principale (rifiutato). Da capocantiere la pagina
mostra «Sezione non disponibile» e `select rename_location('<id>', 'x')` risponde `EC_PERMESSO`. Controllo:

```sql
select old_name, new_name, changed_at from warehouse_renames order by changed_at desc limit 5;
select action, details from audit_logs where action like 'ubicazione.%' or action like 'magazzino.rinominato'
 order by at desc limit 5;
```

**Rollback:** `docs/rollback/0019_rinomina_disattiva.sql` (si rifiuta se `warehouse_renames` ha righe;
ricrea `close_warehouse` della 0007 e ridà l'`UPDATE` diretto della 0006; nomi e stati già cambiati restano).

## Limiti di questa versione

- **Scritture solo per magazzino e rapportini**: articoli (crea, modifica, disattiva), ubicazioni e categorie
  (Impostazioni › Magazzino, 0019), magazzini fissi (creazione, rinomina, chiusura), operazioni e movimenti di magazzino, magazzini temporanei (creazione,
  responsabile, chiusura) e conte, consumi, ricevimento degli ordini, consegna delle richieste, bozza e
  invio del rapportino. Tutto il resto (compresi i Mezzi) risponde «Disponibile a breve».
  Senza rete vanno in coda solo consumi, movimenti, operazioni di magazzino, conte e il rapportino; articoli,
  ricevimenti e consegne richiedono la connessione.
- **Niente apertura offline**: senza service worker l'app non si apre in modalità aereo; la coda parte se la
  pagina era già aperta o alla riapertura con la rete.
- **Rapportino sul server**: le righe materiali già scaricate non cambiano più (sulla demo locale se ne
  può cambiare la quantità, con una rettifica all'invio). Foto e «lavori degli operai» collegati non si
  salvano.
- **Collezioni vuote** in modalità Supabase:
  - *lavori registrati dagli operai* (`workEntries`): non hanno ancora una tabella;
  - *chiusure dei residui* di richieste e ordini: nessuna tabella;
  - *contatori dei documenti*: la numerazione la assegna il server.
- **File**: foto e documenti mostrano i dati ma non il file. Supabase Storage non è ancora collegato.
- **Notifiche**: si leggono quelle presenti nel database. Gli avvisi automatici calcolati nel browser
  (scorte basse, scadenze) sono disattivati in questa modalità.
