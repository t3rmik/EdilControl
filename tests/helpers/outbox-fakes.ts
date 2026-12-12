import { IDBFactory } from "fake-indexeddb";
import { RemoteWriteError } from "@/repositories/supabase/server-errors";
import { IdbOutboxStorage } from "@/store/outbox/idb-storage";
import { Outbox, type LockManagerLike, type OutboxDeps } from "@/store/outbox/outbox";
import type { RemoteWriter } from "@/store/remote-commands";

export type ServerMode = "online" | "offline" | "lost-response" | "auth" | "unknown";

/**
 * Server finto con le regole di idempotenza del database: i movimenti si registrano per chiave
 * (`consumo:`, `manual:`, `op:`), un reinvio con la stessa chiave non crea un secondo movimento.
 * Modalità: `offline` (nessuna risposta), `lost-response` (registra ma la risposta si perde),
 * `auth` (401, JWT scaduto), `unknown` (errore non riconosciuto). Giacenza per articolo: `stock`.
 */
export class FakeServer implements RemoteWriter {
  mode: ServerMode = "online";
  /** Modalità per le prossime N chiamate, poi si torna a `mode`. */
  private queue: ServerMode[] = [];
  readonly movements = new Map<string, Record<string, unknown>>();
  readonly calls: { name: string; key: string }[] = [];
  readonly submitted = new Map<string, string>();
  readonly reports = new Map<string, Record<string, unknown>>();
  stock = new Map<string, number>();
  /** Ritardo di ogni risposta (per gli invii concorrenti). */
  delayMs = 0;

  next(...modes: ServerMode[]) {
    this.queue.push(...modes);
  }

  async rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const mode = this.queue.shift() ?? this.mode;
    const p = (args.p_operation ?? args.p_movement ?? args.p ?? args) as Record<string, unknown>;
    const key = String(args.p_operation_key ?? p.operation_key ?? p.p_operation_key ?? p.id ?? "");
    this.calls.push({ name, key });
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    if (mode === "offline") throw new RemoteWriteError("network");
    if (this.missingFunctions.has(name)) throw new RemoteWriteError("server", { message: `Could not find the function public.${name}`, code: "PGRST202" }, 404);
    if (mode === "auth") throw new RemoteWriteError("server", { message: "JWT expired", code: "PGRST303" }, 401);
    if (mode === "unknown") throw new RemoteWriteError("server", { message: "Could not find the function", code: "PGRST202" }, 404);
    const result = this.apply(name, args);
    if (mode === "lost-response") throw new RemoteWriteError("network");
    return result;
  }

  private apply(name: string, args: Record<string, unknown>): unknown {
    if (name === "register_stock_movement" || name === "register_stock_operation") {
      const p = (args.p_movement ?? args.p_operation) as Record<string, unknown>;
      const prefix = name === "register_stock_operation" ? "op" : p.mode === "consumo" ? "consumo" : "manual";
      const key = `${prefix}:${p.operation_key}`;
      const existing = this.movements.get(key);
      if (existing) return name === "register_stock_operation" ? { id: existing.id, number: "OP-1", duplicate: true } : existing.id;
      const lines = (p.lines as { product_id: string; quantity: number }[] | undefined) ?? [{ product_id: String(p.product_id), quantity: Number(p.quantity) }];
      for (const l of lines) {
        const have = this.stock.get(l.product_id);
        if (have !== undefined && have < l.quantity && (p.mode === "consumo" || p.kind === "consumo")) {
          throw new RemoteWriteError("server", { message: `EC_GIACENZA: giacenza insufficiente: disponibili ${have}, richiesti ${l.quantity}`, code: "P0001" }, 400);
        }
      }
      for (const l of lines) if (this.stock.has(l.product_id)) this.stock.set(l.product_id, this.stock.get(l.product_id)! - l.quantity);
      const id = `mov-${this.movements.size + 1}`;
      this.movements.set(key, { id, ...p });
      return name === "register_stock_operation" ? { id, number: "OP-1", duplicate: false } : id;
    }
    if (name === "save_daily_report_with_work") {
      // Come la 0018: report_save_requests (chiave → hash e risultato), una sola transazione.
      const key = `rsave:${args.p_operation_key}`;
      const hash = JSON.stringify({ report: args.p, work: [...(args.p_work_entry_ids as string[])].sort() });
      const prev = this.reportSaves.get(key);
      if (prev) {
        if (prev.hash !== hash) throw new RemoteWriteError("server", { message: "EC_CHIAVE: operazione già registrata con dati diversi", code: "P0001" }, 400);
        return { ...(prev.result as object), duplicate: true };
      }
      const saved = this.apply("save_daily_report", { p: args.p }) as Record<string, unknown>;
      for (const id of args.p_work_entry_ids as string[]) this.links.set(id, String((args.p as Record<string, unknown>).id));
      const result = { ...saved, linked: args.p_work_entry_ids, duplicate: false };
      this.reportSaves.set(key, { hash, result });
      this.reportSaveCount += 1;
      return result;
    }
    if (name === "save_daily_report") {
      const p = args.p as Record<string, unknown>;
      const created = !this.reports.has(String(p.id));
      this.reports.set(String(p.id), p);
      return { id: p.id, number: "RAP-1", created };
    }
    if (name === "submit_daily_report_once") {
      const key = String(args.p_operation_key);
      const report = String(args.p_report);
      if (this.submitted.has(key)) return { movements: 0, duplicate: true };
      if (!this.reports.has(report)) throw new RemoteWriteError("server", { message: "EC_DATI: rapportino non trovato", code: "P0001" }, 400);
      if ([...this.submitted.values()].includes(report)) throw new RemoteWriteError("server", { message: "EC_STATO: il rapportino è già stato inviato", code: "P0001" }, 400);
      this.submitted.set(key, report);
      return { movements: 1, duplicate: false };
    }
    throw new Error(`RPC non prevista: ${name}`);
  }

  /** Funzioni «non ancora sul server» (PostgREST risponde PGRST202). */
  missingFunctions = new Set<string>();
  reportSaves = new Map<string, { hash: string; result: unknown }>();
  reportSaveCount = 0;
  links = new Map<string, string>();

  async insert(): Promise<void> {}
  async update(): Promise<void> {}

  movementCount() {
    return this.movements.size;
  }
}

/** `navigator.locks` finto condiviso tra più «schede» (code nello stesso processo). */
export function sharedLocks(): LockManagerLike & { maxConcurrent: number } {
  const tails = new Map<string, Promise<unknown>>();
  let running = 0;
  const lm = {
    maxConcurrent: 0,
    request<T>(name: string, cb: () => Promise<T>): Promise<T> {
      const prev = tails.get(name) ?? Promise.resolve();
      const run = prev.catch(() => undefined).then(async () => {
        running += 1;
        lm.maxConcurrent = Math.max(lm.maxConcurrent, running);
        try {
          return await cb();
        } finally {
          running -= 1;
        }
      });
      tails.set(name, run.catch(() => undefined));
      return run;
    },
  };
  return lm;
}

let dbCounter = 0;

/** Un IndexedDB nuovo per test (stesso nome = stesso archivio tra le «schede»). */
export function freshIndexedDb() {
  const factory = new IDBFactory();
  const name = `edilcontrol-outbox-test-${++dbCounter}`;
  return { factory, name, storage: () => new IdbOutboxStorage(name, () => factory) };
}

export function makeOutbox(server: FakeServer, storage: IdbOutboxStorage, extra: Partial<OutboxDeps> = {}) {
  return new Outbox({
    userId: "user-a",
    storage,
    writer: () => server,
    locks: null,
    persist: async () => true,
    autoRetry: false,
    ...extra,
  });
}
