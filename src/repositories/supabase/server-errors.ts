/**
 * Errori delle scritture verso Supabase, tradotti in messaggi per l'utente.
 * Modulo senza dipendenze dal client Supabase: lo usa anche lo store.
 */

/**
 * Codici d'errore stabili delle RPC (migrazione 20261210000006): il messaggio del
 * server inizia con il codice, seguito da una spiegazione in italiano.
 */
export type ServerErrorCode = "EC_GIACENZA" | "EC_PERMESSO" | "EC_DATI" | "EC_CHIAVE" | "EC_STATO";

export interface ServerError {
  code: ServerErrorCode | null;
  /** Testo da mostrare all'utente, senza il codice. */
  message: string;
}

export const GENERIC_SERVER_ERROR = "Operazione non riuscita. Riprova; se il problema continua, contatta l'assistenza.";
export const NETWORK_ERROR = "Connessione assente: nulla è stato registrato. Riprova.";

/** Errori di PostgreSQL/PostgREST senza codice EC_*: solo quelli con un significato chiaro per l'utente. */
const POSTGRES_MESSAGES: Record<string, string> = {
  "42501": "Non hai i permessi per questa operazione.",
  "23505": "Esiste già un elemento con lo stesso codice: controlla e riprova.",
  PGRST202: "Funzione non ancora disponibile sul server: avvisa il titolare.",
  "42883": "Funzione non ancora disponibile sul server: avvisa il titolare.",
  "23514": "Dati non validi: controlla quantità e campi obbligatori.",
};

export function parseServerError(error: { message?: string; code?: string } | null | undefined): ServerError | null {
  if (!error) return null;
  const raw = error.message ?? "";
  const match = /^(EC_GIACENZA|EC_PERMESSO|EC_DATI|EC_CHIAVE|EC_STATO):\s*([\s\S]*)$/.exec(raw);
  if (!match) return { code: null, message: (error.code && POSTGRES_MESSAGES[error.code]) || GENERIC_SERVER_ERROR };
  const text = match[2];
  return { code: match[1] as ServerErrorCode, message: text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : ".") };
}

/**
 * Scrittura non riuscita. `network`: la richiesta non ha avuto risposta (nessuna conferma dal server);
 * `server`: il server ha risposto con un errore (nulla è stato registrato: le RPC sono transazionali).
 */
export class RemoteWriteError extends Error {
  constructor(
    readonly kind: "network" | "server",
    readonly serverError: { message?: string; code?: string } | null = null,
    /** Stato HTTP della risposta (0 o assente: nessuna risposta). */
    readonly status?: number,
  ) {
    super(kind === "network" ? NETWORK_ERROR : (parseServerError(serverError)?.message ?? GENERIC_SERVER_ERROR));
    this.name = "RemoteWriteError";
  }
}

/** Un errore restituito da supabase-js senza codice e con un testo da `fetch` è un errore di rete. */
export function isNetworkError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return !error.code && /fetch|network|load failed|connessione|abort|timeout|timed out/i.test(error.message ?? "");
}

/** Messaggio per l'utente da qualsiasi errore di una scrittura. */
export function remoteErrorMessage(e: unknown): string {
  if (e instanceof RemoteWriteError) return e.message;
  if (e instanceof TypeError) return NETWORK_ERROR;
  return GENERIC_SERVER_ERROR;
}

// ---------------------------------------------------------------------------
// Classificazione per la coda offline (pacchetto 4b)
// ---------------------------------------------------------------------------

/**
 * Esito di un invio non riuscito:
 * - `transient`: nessuna conferma (rete, timeout, 5xx, conflitti di concorrenza): resta in coda e si riprova
 *   con la stessa chiave;
 * - `auth`: sessione scaduta (401, JWT): resta in coda, serve un nuovo accesso;
 * - `rejected`: il server ha rifiutato l'operazione (EC_*, vincoli, permessi): definitiva, nulla registrato;
 * - `unknown`: errore non riconosciuto: resta in coda (non si perde un dato per un guasto), con il messaggio.
 */
export type ErrorClass = "transient" | "auth" | "rejected" | "unknown";

export interface ClassifiedError {
  kind: ErrorClass;
  /** Messaggio per l'utente. */
  message: string;
  /** Codice tecnico (EC_*, SQLSTATE, HTTP) per il dettaglio. */
  code: string | null;
}

const TRANSIENT_SQLSTATE = new Set(["40001", "40P01", "57014", "08000", "08003", "08006", "53300"]);
const REJECTED_SQLSTATE = new Set(["23514", "42501"]);
const AUTH_CODES = new Set(["PGRST301", "PGRST302", "PGRST303"]);
export const AUTH_REQUIRED_MESSAGE = "Sessione scaduta: accedi di nuovo per inviare le operazioni in attesa.";
const TRANSIENT_MESSAGE = "Server non raggiungibile: nessuna conferma. Verrà inviato di nuovo.";

export function classifyError(e: unknown): ClassifiedError {
  if (e instanceof RemoteWriteError) {
    if (e.kind === "network") return { kind: "transient", message: NETWORK_QUEUED_MESSAGE, code: "rete" };
    const err = e.serverError ?? {};
    const code = err.code || null;
    const raw = err.message ?? "";
    const status = e.status;
    if (status === 401 || (code && AUTH_CODES.has(code)) || /jwt|token.*(expired|scadut)/i.test(raw)) {
      return { kind: "auth", message: AUTH_REQUIRED_MESSAGE, code: code ?? "401" };
    }
    const parsed = parseServerError(err);
    if (parsed?.code && (code === null || code === "P0001")) return { kind: "rejected", message: parsed.message, code: parsed.code };
    if (code && REJECTED_SQLSTATE.has(code)) return { kind: "rejected", message: parsed?.message ?? GENERIC_SERVER_ERROR, code };
    if (code && TRANSIENT_SQLSTATE.has(code)) return { kind: "transient", message: TRANSIENT_MESSAGE, code };
    if (status !== undefined && (status === 0 || status >= 500 || status === 408 || status === 429)) {
      return { kind: "transient", message: TRANSIENT_MESSAGE, code: code ?? String(status) };
    }
    return { kind: "unknown", message: raw ? `Errore del server: ${raw}` : GENERIC_SERVER_ERROR, code: code ?? (status ? String(status) : null) };
  }
  if (e instanceof TypeError) return { kind: "transient", message: NETWORK_QUEUED_MESSAGE, code: "rete" };
  if (e && typeof e === "object" && "name" in e && /abort|timeout/i.test(String((e as { name: unknown }).name))) {
    return { kind: "transient", message: NETWORK_QUEUED_MESSAGE, code: "timeout" };
  }
  return { kind: "unknown", message: e instanceof Error && e.message ? `Errore imprevisto: ${e.message}` : GENERIC_SERVER_ERROR, code: null };
}

/** Rete assente durante l'invio dalla coda: l'operazione resta sul dispositivo. */
export const NETWORK_QUEUED_MESSAGE = "Connessione assente: l'operazione resta sul dispositivo e verrà inviata appena c'è campo.";
