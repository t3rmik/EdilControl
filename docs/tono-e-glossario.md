# EDILCONTROL — Tono di voce e glossario

Riferimento per chi scrive testi dell'interfaccia: pagine, pulsanti, menu, badge, moduli, conferme,
errori, stati vuoti, notifiche e risposte dell'Assistente digitale. Le definizioni sono ricavate dal
codice (`src/types/domain.ts`, `src/features/**`, `docs/architettura.md`): se il comportamento cambia,
aggiornare prima questo documento.

## Tono di voce

1. **Si dà del tu, sempre.** Niente infiniti impersonali («indicare il magazzino»): «Indica il magazzino».
2. **Ogni errore dice cosa è successo e cosa fare**: fatto, due punti, azione.
   «Impossibile annullare: l'ordine ha già consegne registrate.» Niente codici o nomi di tecnologie
   (database, browser storage, variabili di configurazione, «record», «SKU» da solo).
3. **Etichette brevi, istruzioni complete dove si decide.** Menu, badge e colonne: 1–3 parole.
   Conferme, stati vuoti e blocchi: frase intera con la conseguenza. Pulsanti all'imperativo con
   l'oggetto quando serve: «Invia rapportino», «Conferma consegna», «Segna come risolta».
4. **Tempi senza ambiguità**: *oggi* = data odierna; *in ritardo* = data prevista superata e lavoro
   non completato (attività, cantieri, richieste, consegne); *scaduto* solo per documenti,
   manutenzioni e scadenze; *previsto / in programma* = futuro. Mai «tra 0 giorni» o «1 giorni».
5. **Lessico del cantiere**, soprattutto per l'operaio: «materiali utilizzati», «foto», «lavoro»,
   «da correggere». Titolare e capocantiere possono usare i termini di settore (DDT, giacenza,
   scarico, rettifica), sempre gli stessi.
6. **Maiuscola solo all'inizio** («Richieste materiali»). Toast con punto finale se sono frasi.
   Etichette citate tra caporali «…». Separatore di metadati « · ».
7. **Formati italiani**: `05/12/2026`, «5 dicembre 2026», «5 sacchi», «12,5 m²», «1.250,00 €»,
   singolare e plurale sempre corretti.
8. **Nessuna promessa non vera**: non scrivere «archiviato», «inviato al fornitore» o «verificato»
   se il codice non lo fa. Nella demo dirlo apertamente («nessun invio reale»).
9. **Ogni ruolo legge solo ciò che può vedere**: nessun testo, suggerimento o errore mostra dati
   economici a chi non ha accesso a «Costi e contabilità», né dati dei colleghi all'operaio.

## Glossario

| Termine | Da evitare | Significato operativo |
|---|---|---|
| **cantiere** | commessa, progetto | Luogo di lavoro con codice, cliente, capocantiere e squadra. Stati: Pianificazione, Attivo, Sospeso, In ritardo, Completato, Archiviato. |
| **attività** | lavoro, task | Compito pianificato su un cantiere, con responsabile, inizio, **scadenza**, avanzamento e ore. |
| **lavorazione** | attività | Riga «lavori svolti» del rapportino (descrizione e quantità). |
| **rapportino** | report giornaliero | Documento giornaliero del cantiere: presenze, lavorazioni, materiali, foto. Stati: Bozza → Inviato → In revisione → Approvato / Respinto. L'invio crea gli scarichi dal magazzino. |
| **lavoro** (registrato) | registrazione, entry | Ciò che l'operaio invia con «Registra lavoro». Non muove il magazzino. Stati: Da verificare / Confermato / Da correggere (per l'operaio anche Inviato e In verifica). |
| **materiale** | articolo, merce | Termine per chi lavora in cantiere: «materiali utilizzati», «materiali sotto scorta». |
| **prodotto** | articolo, SKU | Voce del catalogo di magazzino: codice articolo, unità, scorta minima. |
| **richiesta materiali** | ordine, fabbisogno | Domanda del cantiere al titolare. Stati: In attesa → Approvata / Rifiutata → Consegna parziale → Consegnata; Annullata. **Approvare non muove la giacenza: solo la consegna crea lo scarico.** Residuo: «da consegnare». |
| **ordine** (al fornitore) | acquisto, richiesta | Ordine di acquisto. Il **ricevimento** con DDT crea il carico «Acquisto». Residuo: «da ricevere». |
| **movimento** | operazione, transazione | Entrata o uscita di magazzino. La giacenza è la somma dei movimenti. |
| **carico / scarico** | prelievo, uscita | *Carico*: entrata (iniziale, acquisto, reso). *Scarico*: uscita verso il cantiere (consegna, rapportino, «Registra consumo»). Per l'operaio: «materiali utilizzati». |
| **Carico cliente** | Carico | Nome dell'operazione di tipo `carico` registrata a mano: merce che arriva **dal cliente** in un magazzino fisso, con «Numero DDT del cliente» e «Data DDT del cliente». Il suggerimento sotto il tipo è «Materiale consegnato dal cliente, con il suo DDT». Non vale per l'inventario iniziale, che resta **«Inventario iniziale»** (stesso tipo interno, riconosciuto dal riferimento «Inventario iniziale»). Chiavi, SQL e movimento (`carico_iniziale`, «Carico iniziale») non cambiano. |
| **Acquisto** | carico fornitore | Merce comprata da un fornitore: «Numero DDT del fornitore», «Data DDT». |
| **disattivare** (ubicazione, categoria) | eliminare, cancellare | Impostazioni › Magazzino: la voce non si propone più ma resta leggibile dove è già usata; si riattiva. Disattivare un'ubicazione o una categoria disattiva anche le sue sotto-voci attive; riattivarla non le riattiva. |
| **rinominare** (magazzino fisso) | modificare | Cambiano solo nome e indirizzo; codice e tipo restano. Le operazioni già registrate mostrano il nome di allora. |
| **Registra consumo** | Materiale usato | Scarico diretto dal magazzino senza rapportino (solo titolare e capocantiere). |
| **giacenza** | stock, disponibilità | Quantità calcolata dai movimenti, per magazzino o totale. |
| **magazzino fisso / temporaneo** | magazzino virtuale | *Fisso*: principale o deposito. *Temporaneo*: furgone, squadra o magazzino di cantiere, sempre con un responsabile. |
| **affidamento / rientro** | uscita, prestito | *Affidamento*: materiale da un magazzino fisso a uno temporaneo. *Rientro*: dal temporaneo di nuovo a un magazzino fisso. Il totale dell'impresa non cambia. |
| **ubicazione** | posizione, location | Posto fisico in un magazzino, al massimo due livelli («Scaffale A» › «A1»). Non è una giacenza. |
| **operazione di magazzino** | transazione | Registrazione con più articoli (numero MOV-…): ogni articolo diventa un movimento. |
| **scorta minima / sotto scorta** | soglia, scorta bassa | Un prodotto è sotto scorta se la giacenza totale è inferiore alla scorta minima. |
| **segnalazione** | problema, ticket | Avviso dal cantiere con gravità (Bassa, Media, Alta) e stato Aperta / Risolta. Azioni: «Segnala un problema», «Segna come risolta». |
| **scadenza** | deadline | Data entro cui finire un'attività, oppure validità di un documento o manutenzione (sezione «Scadenze»). |
| **mezzo / attrezzatura** | asset | Veicoli, macchinari, utensili e opere provvisionali. |
| **personale / dipendente** | risorsa | *Personale* è la sezione, *dipendente* la scheda. La *mansione* (es. muratore) non è il *ruolo* di accesso (titolare, capocantiere, operaio). |
| **avanzamento** | completamento | Percentuale di un'attività o di un cantiere. |
| **ore lavorate** | ore effettive | Ore registrate su un'attività o in un rapportino. |
| **stato** | status | Fase del ciclo di vita, mostrata sempre con testo e colore. |
| **notifica** | alert | Messaggio nel centro notifiche, letto o non letto. |

## Assistente digitale

- **Motore locale**: calcola le risposte nel browser con le regole del gestionale; sempre disponibile.
- **AI Cloud**: testo generato da Cloudflare Workers AI sui soli dati visibili al ruolo; disattivata
  in Production. Ogni risposta dichiara la provenienza e che è solo consultazione: non è mai una
  conferma ufficiale di approvazioni, consegne o movimenti.
- Le domande riservate ricevono sempre «Informazione non disponibile per il tuo ruolo».
