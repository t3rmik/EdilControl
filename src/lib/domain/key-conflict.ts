/**
 * Conflitto di chiave (EC_CHIAVE): la stessa chiave di un invio già partito arriva con dati diversi.
 * Succede quando la rete cade dopo l'invio e il modulo viene modificato prima di rinviarlo: il server ha (forse)
 * già registrato la prima versione e rifiuta la seconda, senza modificare nulla.
 *
 * Il testo del server (EC_CHIAVE) e quello delle azioni della demo dicono entrambi «già registrat… con dati diversi».
 */
const KEY_CONFLICT = /gi[àa] registrat\w* con dati diversi/i;

export function isKeyConflict(error: string | null | undefined): boolean {
  return Boolean(error && KEY_CONFLICT.test(error));
}

export const KEY_CONFLICT_TITLE = "Questo invio è già partito con dati diversi";
export const KEY_CONFLICT_HELP =
  "Il primo invio potrebbe essere già arrivato. Rileggi i dati dal server e controlla «I miei lavori»: se il lavoro c'è, correggilo da lì; se non c'è, invialo di nuovo.";

/**
 * «Nuova chiave e rileggi dal server»: prima la chiave nuova (il prossimo invio è un invio nuovo, mai lo stesso
 * con dati diversi), poi la rilettura. Se la rilettura fallisce, la chiave resta comunque nuova.
 */
export async function recoverFromKeyConflict(renewKey: () => void, reload: () => Promise<unknown>): Promise<void> {
  renewKey();
  await reload();
}
