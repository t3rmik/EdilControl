# Pubblicare l'anteprima su Vercel (progetto Supabase di prova)

Questa guida pubblica EDILCONTROL su Vercel, collegato al **progetto Supabase di prova**, con l'accesso reale
(email e password) al posto della demo. Non serve saper programmare: si lavora solo dai siti di Vercel e di
Supabase.

**Prima di iniziare**, sul progetto Supabase di prova devono essere già fatti i passi di
`docs/collaudo-supabase.md`:
- migrazioni dalla 0001 alla **0012** applicate;
- dati di prova (seed) caricati;
- i tre utenti di prova creati e collegati ai profili (§ 3).

Se manca la 0012, l'app si apre lo stesso, ma l'invio dei rapportini dalla coda offline resta «in attesa».

---

## 1. Le variabili d'ambiente (l'elenco esatto)

Su Vercel vanno inserite **queste tre variabili, e solo queste**:

| Nome (da copiare identico) | Valore | Dove si trova in Supabase | Pubblica? |
|---|---|---|---|
| `NEXT_PUBLIC_DEMO_MODE` | `false` | — (lo scrivi tu) | Sì |
| `NEXT_PUBLIC_SUPABASE_URL` | `https://<codice-progetto>.supabase.co` | *Project Settings → Data API → Project URL* (oppure il pulsante **Connect** in alto nella dashboard) | Sì |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | la chiave **publishable** (`sb_publishable_…`) oppure la chiave **anon** (lunga, inizia con `eyJ…`) | *Project Settings → API Keys*: scheda *Publishable key*, oppure *Legacy API keys → anon public* | Sì |

**Pubbliche.** Le variabili che iniziano con `NEXT_PUBLIC_` finiscono nel codice che gira nel browser: chiunque apra
il sito può leggerle. Per queste due va bene, perché sono pubbliche per progetto: URL e chiave anon/publishable
servono proprio al browser per parlare con Supabase. I dati sono protetti dalle regole del database (RLS) e
dall'accesso con password, non dal segreto della chiave.

**Da non mettere mai.** Su Vercel non vanno né la chiave **`service_role`** (*Legacy API keys → service_role*) né la
chiave **secret** (`sb_secret_…`), nemmeno con un altro nome. Quelle chiavi scavalcano tutte le regole del database:
chi le ha legge e modifica tutto. L'app non le usa.
- Se per sbaglio le hai incollate in Vercel, cancellale.
- Poi, in Supabase, rigenerale: *API Keys → Secret keys → Revoke*, oppure *JWT Keys → Rotate* per le chiavi legacy.

**Variabili facoltative.** Non servono per questa anteprima: `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` e
`ASSISTANT_DEMO_AI`. Lasciale fuori; l'assistente funziona comunque con le risposte a regole. Per attivarle vedi
`docs/assistente-ai.md`.

---

## 2. Creare il progetto su Vercel

1. Vai su <https://vercel.com> e accedi con il tuo account GitHub.
2. **Add New… → Project** e scegli il repository **t3rmik/EdilControl** (*Import*). Se non compare, clicca
   *Adjust GitHub App Permissions* e consenti l'accesso al repository.
3. Nella schermata *Configure Project*:
   - *Framework Preset*: **Next.js** (lo riconosce da solo);
   - *Root Directory*: lascia `./`;
   - *Build and Output Settings*: non toccare nulla;
   - apri **Environment Variables** e inserisci le tre variabili del § 1, una alla volta (*Key* = nome, *Value* =
     valore, poi *Add*). Fai attenzione a non lasciare spazi prima o dopo il valore.
4. Clicca **Deploy** e aspetta qualche minuto, finché compare «Congratulations».
5. Annota il **dominio** del progetto, ad esempio `edilcontrol-xxxx.vercel.app`: è l'indirizzo dell'anteprima.
   Lo trovi in *Project → Settings → Domains*.

### Come impostare la modalità non demo

La modalità la decide solo la variabile `NEXT_PUBLIC_DEMO_MODE`:
- `false`: accesso reale con email e password, dati dal database di prova;
- `true` (o variabile assente): demo con dati finti salvati nel browser, senza login.

Le variabili `NEXT_PUBLIC_…` si leggono **al momento della pubblicazione**. Se le aggiungi o le cambi dopo il primo
deploy, devi ripubblicare: *Deployments → ⋯ sul deployment più recente → Redeploy*, **senza** spuntare «Use existing
Build Cache». Senza un nuovo deploy il sito resta come prima.

Controllo: apri `https://<dominio>/dashboard`. Se ti porta alla pagina **Accesso** la modalità non demo è attiva.
Se vedi la dashboard con la fascia «Demo · dati dimostrativi», sei ancora in demo.

### Ambienti di Vercel (Production e Preview)

Quando aggiungi una variabile, Vercel chiede per quali ambienti vale: *Production*, *Preview*, *Development*.
Per questa anteprima spunta **Production** e **Preview**. Ogni nuovo push su `main` aggiorna il dominio del
progetto; i push su altri branch creano anteprime con indirizzi diversi, che funzionano solo se aggiungi anche il
loro indirizzo in Supabase (§ 3, riga facoltativa).

---

## 3. Impostazioni di Supabase Auth

In Supabase, **Authentication → URL Configuration**:

1. **Site URL**: `https://<dominio>`, ad esempio `https://edilcontrol-xxxx.vercel.app`, senza `/` finale. È
   l'indirizzo usato nei link delle email (invito, recupero password).
2. **Redirect URLs** (*Add URL*), una riga per volta:
   - `https://<dominio>/auth/confirm`
   - `http://localhost:3000/auth/confirm` (per lo sviluppo sul tuo PC; tienila)
   - facoltativo, per le anteprime dei branch: `https://*-<nome-team>.vercel.app/auth/confirm`, dove `<nome-team>`
     è la parte finale degli indirizzi di anteprima che vedi in *Deployments*.
3. **Save**.

Poi controlla questi altri punti:
- **Authentication → Sign In / Providers → Email**: deve essere attivo. Disattiva *Allow new users to sign up*:
  gli utenti li crei tu, nessuno deve potersi registrare da solo.
- **Authentication → Emails → Templates** (*Invite user* e *Reset password*): il link deve essere
  `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=invite` per l'invito e `…&type=recovery` per il
  recupero password (vedi `docs/architettura.md` § 6bis). Serve solo per inviti e password dimenticata: l'accesso
  con email e password funziona anche senza.

---

## 4. Verificare l'accesso con i tre utenti di prova

Usa per ogni utente una **finestra privata/in incognito** nuova, così le sessioni non si mescolano.

| Utente | Dopo l'accesso deve vedere | Non deve vedere |
|---|---|---|
| **Titolare** (Marco Ferretti) | in alto a destra nome e «Titolare»; tutti i cantieri; nel menu *Costi e contabilità*, *Report*, *Impostazioni → Gestione utenti*; i costi degli articoli in Magazzino | — |
| **Capocantiere** (Luca Moretti) | solo Villa Rossi, Capannone e Appartamento Bianchi; può registrare un consumo e compilare un rapportino | costi, importi contrattuali, budget, gestione utenti |
| **Operaio** (Giuseppe Esposito) | la sua home semplificata e il cantiere Villa Rossi | magazzino completo, costi, altri cantieri |

Per ognuno:
1. Apri `https://<dominio>`: deve comparire la pagina **Accesso**.
2. Inserisci email e password create in Supabase (*Authentication → Users*). Si apre l'app, senza la fascia «Demo».
3. Controlla quanto previsto nella tabella.
4. Menu utente in alto a destra → **Esci**: torni alla pagina di accesso.

Prova di scrittura (facoltativa), con il capocantiere:
1. *Magazzino → Registra consumo* di 1 pezzo su Villa Rossi.
2. Dopo il messaggio «Consumo registrato», il titolare lo vede in *Magazzino → Movimenti* entro 30 secondi.

---

## 5. Se qualcosa non va

| Cosa vedi | Causa probabile | Cosa fare |
|---|---|---|
| L'app si apre in demo (fascia «Demo · dati dimostrativi», nessun login) | `NEXT_PUBLIC_DEMO_MODE` assente, scritta male o non ancora ripubblicata | Controlla nome e valore `false` (minuscolo) in *Settings → Environment Variables*, poi *Redeploy* senza cache (§ 2) |
| «Accesso non ancora configurato su questo server» | Manca `NEXT_PUBLIC_SUPABASE_URL` o `NEXT_PUBLIC_SUPABASE_ANON_KEY` (o è vuota) | Inseriscile e fai *Redeploy* |
| «Servizio di accesso non raggiungibile» oppure «Servizio non disponibile» | URL sbagliato (manca `https://`, spazio in più), chiave sbagliata o di un altro progetto, progetto Supabase in pausa | Ricopia URL e chiave dalla dashboard; in Supabase controlla che il progetto non sia *Paused* (*Restore*); poi *Redeploy* |
| «Email o password non corretti» | Password diversa, utente non creato in questo progetto | In *Authentication → Users* controlla l'email; se serve *⋯ → Send password recovery* o reimposta la password |
| «Email non ancora confermata» | Utente creato senza *Auto Confirm User* | In *Authentication → Users* apri l'utente e conferma l'email, oppure ricrealo con *Auto Confirm User* |
| «Account non abilitato» | L'utente esiste ma non è collegato a un profilo (`profiles.user_id`) | Esegui le query del § 3 di `docs/collaudo-supabase.md` con le email giuste |
| «Impossibile caricare i dati dal server» dopo l'accesso | Migrazioni mancanti o seed non caricato | Esegui i controlli del § 0 di `docs/collaudo-supabase.md` e applica le migrazioni mancanti |
| Il link dell'email (invito, recupero) porta a `localhost` o dà «Il link non è valido o è scaduto» | *Site URL* o *Redirect URLs* non aggiornati, link vecchio o già usato | Correggi il § 3, poi richiedi un nuovo link |
| Accesso riuscito ma subito di nuovo alla pagina di accesso (giro continuo) | Stai usando un indirizzo di anteprima diverso dal dominio, oppure i cookie sono bloccati | Usa il dominio del progetto (§ 2, punto 5); consenti i cookie per il sito |
| Schermata sui «dati di prova salvati in questo browser» | Il browser aveva usato la demo sullo stesso indirizzo | Segui la schermata (scarica la copia se ti serve, poi cancella), oppure usa una finestra privata |
| «Troppi tentativi» | Limite di Supabase sui tentativi di accesso | Attendi qualche minuto |
| Il deploy fallisce (*Build Failed*) | Errore di compilazione nel codice di `main` | Apri il deployment → *Building* e copia le ultime righe rosse: mandale a chi sviluppa. Non cambiare le impostazioni di build |
| Un'operazione resta «In attesa di invio» | Rete assente, oppure la migrazione 0012 manca (solo per l'invio dei rapportini) | Apri *Invii in attesa*: il messaggio dice il motivo; applica la 0012 se manca |

Se non riesci a capire il problema, annota l'ora, l'utente e il messaggio esatto. Poi guarda:
- in Vercel: *Deployments → il deployment → Logs*;
- in Supabase: *Logs → Auth*.
