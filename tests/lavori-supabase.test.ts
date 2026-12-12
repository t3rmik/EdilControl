/**
 * Pacchetto 7c: lavori degli operai con Supabase (RPC della 0018) e rapportino con `save_daily_report_with_work`.
 * Server finto (tests/helpers/outbox-fakes.ts): nessuna prova contro Supabase reale.
 */
import { describe, expect, it, vi } from "vitest";
import { AppStore, type RemoteRepository } from "@/store/app-store";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { saveReportDraft } from "@/features/reports/service";
import { confirmWorkEntry, registerWork, requestWorkEntryCorrection, updateWorkEntry } from "@/features/worker/service";
import { Outbox } from "@/store/outbox/outbox";
import { QUEUED_COMMANDS, isMissingFunction } from "@/store/outbox/commands";
import { REMOTE_COMMANDS, remoteCommandFor, reportSavePayload, reviewPayload, workContentPayload } from "@/store/remote-commands";
import { workEntriesFromRows } from "@/repositories/supabase/mappers";
import { RemoteWriteError, parseServerError } from "@/repositories/supabase/server-errors";
import { KEY_CONFLICT_TITLE, isKeyConflict, recoverFromKeyConflict } from "@/lib/domain/key-conflict";
import { workChanges } from "@/lib/domain/work-history";
import type { DemoDatabase, WorkEntry } from "@/types/domain";
import type { ReportInput } from "@/lib/validation/schemas";
import { FakeServer, freshIndexedDb } from "./helpers/outbox-fakes";

const NOW = new Date("2026-12-10T08:00:00Z");
const base = createDemoDatabase(NOW);
const admin = base.users.find((u) => u.role === "admin")!;
const site = base.sites.find((s) => !s.deletedAt && s.status === "attivo")!;
const employee = base.employees.find((e) => e.status === "attivo")!;
const activity = base.activities.find((a) => a.siteId === site.id)!;
const UUID = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Lavoro confermato (come lo restituirebbe il server), da collegare al rapportino. */
function confirmedEntry(id: string, n: number): WorkEntry {
  return {
    id, number: `LAV-${n}`, siteId: site.id, activityId: activity.id, employeeId: employee.id, authorId: admin.id,
    date: "2026-12-10", description: "Posa massetto", hours: 4, progressBefore: 10, progressAfter: 20, materials: [],
    warehouseId: null, photoIds: [], notes: "", status: "verificato", correctionReason: "", viewedAt: null, viewedBy: null,
    reviewedAt: NOW.toISOString(), reviewedBy: admin.id, reportId: null, reviews: [], operationKey: "", eventSeq: 2,
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
  } as WorkEntry;
}
const W1 = UUID(901);
const W2 = UUID(902);
const seed: DemoDatabase = { ...base, workEntries: [...base.workEntries, confirmedEntry(W2, 902), confirmedEntry(W1, 901)] };

const values: ReportInput = {
  siteId: site.id, date: "2026-12-10", weather: "sereno", temperature: null,
  workers: [{ employeeId: employee.id, hours: 8 }],
  works: [{ id: UUID(2), description: "Posa massetto", activityId: null, quantity: null, unit: "" }],
  materials: [], problems: "", delays: "", incident: { occurred: false, description: "" }, notes: "", photoIds: [],
};

function setup() {
  const server = new FakeServer();
  const idb = freshIndexedDb();
  const repo: RemoteRepository = {
    load: vi.fn(async () => ({ status: "ok" as const, db: seed })),
    refresh: vi.fn(async (): Promise<DemoDatabase> => seed),
    clear: vi.fn(async () => undefined),
    writer: () => server,
  };
  let outbox: Outbox | null = null;
  const store = new AppStore({
    mode: "supabase", createRemote: () => repo, storage: () => null, autoRefresh: false,
    createOutbox: (deps) => (outbox = new Outbox({ ...deps, storage: idb.storage(), locks: null, persist: null, autoRetry: false })),
  });
  return { server, store, outbox: () => outbox! };
}

const saveInput = (id: string) => ({ newId: id, values, photos: [], workEntryIds: [W2, W1] });

describe("Payload delle RPC dei lavori", () => {
  it("registrazione e correzione: niente foto, materiali con product_id, testi ripuliti", () => {
    const p = workContentPayload({ hours: 3, progress: 40, description: "  Intonaco ", notes: " ok ", warehouseId: "wh-1", materials: [{ productId: "p-1", quantity: 2 }, { productId: "", quantity: 1 }], photos: ["f-1"] } as never);
    expect(p).toEqual({ hours: 3, progress: 40, description: "Intonaco", notes: "ok", warehouse_id: "wh-1", materials: [{ product_id: "p-1", quantity: 2 }], photo_ids: [] });
    // Senza materiali il magazzino non si invia.
    expect(workContentPayload({ hours: 1, progress: 0, description: "x", notes: "", warehouseId: "wh-1", materials: [] } as never).warehouse_id).toBeNull();
  });

  it("revisione: azione, nota e chiave UUID senza prefisso", () => {
    expect(reviewPayload("w-1", "correzione", " rifai ", UUID(5))).toEqual({ id: "w-1", action: "correzione", note: "rifai", operation_key: UUID(5) });
  });

  it("i comandi dei lavori sono nella lista bianca ma non in coda (solo online)", () => {
    for (const a of [registerWork, updateWorkEntry, confirmWorkEntry, requestWorkEntryCorrection]) {
      const cmd = remoteCommandFor(a as never);
      expect(cmd).toBeDefined();
      expect(cmd!.queue).toBeFalsy();
    }
    expect(REMOTE_COMMANDS.size).toBe(28);
  });

  it("registrazione: register_work_entry con activity_id e la chiave del modulo", async () => {
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const w = { rpc: async (name: string, args: Record<string, unknown>) => (calls.push({ name, args }), { id: "w-9", number: "LAV-9", duplicate: false }), insert: async () => undefined, update: async () => undefined };
    const input = { activityId: activity.id, hours: 2, progress: 30, description: "Getto", notes: "", warehouseId: null, materials: [], photos: [], operationKey: UUID(7) };
    const cmd = remoteCommandFor(registerWork)!;
    const res = await cmd.send!(w as never, { input, local: { db: seed, value: {} as never }, before: seed, user: admin } as never);
    expect(calls[0].name).toBe("register_work_entry");
    expect(calls[0].args.p).toMatchObject({ activity_id: activity.id, operation_key: UUID(7), photo_ids: [] });
    expect(res.duplicate).toBe(false);
  });

  it("salvataggio del rapportino: id dei lavori ordinati e senza doppioni, con la chiave", () => {
    const local = saveReportDraft(seed, { ...saveInput(UUID(10)), workEntryIds: [W2, W1, W2] }, { user: admin, now: NOW, newId: () => crypto.randomUUID() });
    if (!local.ok) throw new Error(local.error);
    const p = reportSavePayload(local.db, UUID(10), UUID(11));
    expect(p.work_entry_ids).toEqual([W1, W2]);
    expect(p.operation_key).toBe(UUID(11));
    expect((p.p as Record<string, unknown>).id).toBe(UUID(10));
  });
});

describe("Ripiego su save_daily_report", () => {
  const payload = { p: { id: UUID(20) }, work_entry_ids: [W1], operation_key: UUID(21) };
  const writer = (fail: unknown) => {
    const calls: string[] = [];
    return {
      calls,
      w: {
        async rpc(name: string) {
          calls.push(name);
          if (name === "save_daily_report_with_work") throw fail;
          return { id: UUID(20), number: "RAP-1", created: true };
        },
        insert: async () => undefined, update: async () => undefined,
      },
    };
  };

  it("funzione mancante (PGRST202): salva il rapportino con lo stesso p e lo dichiara", async () => {
    const { w, calls } = writer(new RemoteWriteError("server", { message: "Could not find the function public.save_daily_report_with_work", code: "PGRST202" }, 404));
    const res = await QUEUED_COMMANDS.save_daily_report_with_work(w as never, payload);
    expect(calls).toEqual(["save_daily_report_with_work", "save_daily_report"]);
    expect(res.data).toMatchObject({ fallback: true, linked: [] });
  });

  it("rete, EC_STATO, permessi: nessun ripiego (la voce resta in coda o viene rifiutata)", async () => {
    for (const fail of [
      new RemoteWriteError("network"),
      new RemoteWriteError("server", { message: "EC_STATO: lavoro non confermato", code: "P0001" }, 400),
      new RemoteWriteError("server", { message: "permission denied", code: "42501" }, 403),
      new RemoteWriteError("server", { message: "function other() does not exist", code: "42883" }, 404),
    ]) {
      const { w, calls } = writer(fail);
      await expect(QUEUED_COMMANDS.save_daily_report_with_work(w as never, payload)).rejects.toBe(fail);
      expect(calls).toEqual(["save_daily_report_with_work"]);
    }
    expect(isMissingFunction(new RemoteWriteError("server", { message: "function public.save_daily_report_with_work(jsonb, uuid[], text) does not exist", code: "42883" }, 404), "save_daily_report_with_work")).toBe(true);
  });

  it("dal negozio: il rapportino è salvato e il risultato dice che i lavori non sono collegati", async () => {
    const { server, store } = setup();
    await store.init(admin);
    server.missingFunctions.add("save_daily_report_with_work");
    const res = await store.dispatchRemote(saveReportDraft, saveInput(UUID(30)), undefined, { operationKey: UUID(31) });
    expect(res.ok).toBe(true);
    expect(res.ok && (res.value as { workNotLinked?: boolean }).workNotLinked).toBe(true);
    expect(server.reports.has(UUID(30))).toBe(true);
    expect(server.links.size).toBe(0);
  });
});

describe("Coda offline: stessa chiave, nessun doppione", () => {
  it("rete caduta dopo il salvataggio: il reinvio dalla coda ha payload e chiave identici e il server risponde duplicate", async () => {
    const { server, store, outbox } = setup();
    await store.init(admin);
    server.next("lost-response");
    const res = await store.dispatchRemote(saveReportDraft, saveInput(UUID(40)), undefined, { operationKey: UUID(41) });
    expect(res.ok && res.queued).toBe(true);
    const stored = store.getOutboxState().entries[0];
    expect(stored.command).toBe("save_daily_report_with_work");
    const frozen = JSON.stringify(stored.payload);

    await outbox().retryNow();
    expect(server.calls.map((c) => c.name)).toEqual(["save_daily_report_with_work", "save_daily_report_with_work"]);
    expect(server.calls[0].key).toBe(UUID(41));
    expect(server.calls[1].key).toBe(UUID(41));
    // Un solo salvataggio sul server, lavori collegati una volta, coda vuota.
    expect(server.reportSaveCount).toBe(1);
    expect([...server.links.entries()]).toEqual([[W1, UUID(40)], [W2, UUID(40)]]);
    expect(store.getOutboxState().entries).toHaveLength(0);
    expect(JSON.parse(frozen).work_entry_ids).toEqual([W1, W2]);
  });

  it("tre reinvii senza rete, poi online: un solo salvataggio", async () => {
    const { server, store, outbox } = setup();
    await store.init(admin);
    server.mode = "offline";
    await store.dispatchRemote(saveReportDraft, saveInput(UUID(50)), undefined, { operationKey: UUID(51) });
    await outbox().retryNow();
    await outbox().retryNow();
    server.mode = "online";
    await outbox().retryNow();
    expect(new Set(server.calls.map((c) => c.key))).toEqual(new Set([UUID(51)]));
    expect(server.reportSaveCount).toBe(1);
  });

  it("le voci già in coda col vecchio comando save_daily_report vengono ancora inviate", async () => {
    const server = new FakeServer();
    const res = await QUEUED_COMMANDS.save_daily_report(server, { id: UUID(60) });
    expect(res.duplicate).toBe(false);
    expect(server.reports.has(UUID(60))).toBe(true);
  });
});

describe("Conflitto di chiave (EC_CHIAVE)", () => {
  it("stessa chiave con dati diversi: il server rifiuta e il modulo riconosce il conflitto", async () => {
    const server = new FakeServer();
    const a = { p: { id: UUID(70), notes: "prima" }, work_entry_ids: [W1], operation_key: UUID(71) };
    await QUEUED_COMMANDS.save_daily_report_with_work(server, a);
    const err = await QUEUED_COMMANDS.save_daily_report_with_work(server, { ...a, p: { id: UUID(70), notes: "modificata" } }).catch((e) => e);
    expect(err).toBeInstanceOf(RemoteWriteError);
    const msg = parseServerError(err.serverError)!.message;
    expect(isKeyConflict(msg)).toBe(true);
    expect(server.reportSaveCount).toBe(1);
    // Il testo reale della 0018.
    expect(isKeyConflict(parseServerError({ message: "EC_CHIAVE: questa operazione risulta già registrata con dati diversi: nulla è stato modificato" })!.message)).toBe(true);
    expect(isKeyConflict("Giacenza insufficiente")).toBe(false);
    expect(KEY_CONFLICT_TITLE).toBe("Questo invio è già partito con dati diversi");
  });

  it("«Nuova chiave e rileggi dal server»: prima la chiave nuova, poi la rilettura; la chiave cambia anche se la rilettura fallisce", async () => {
    const order: string[] = [];
    await recoverFromKeyConflict(() => order.push("chiave"), async () => order.push("rilettura"));
    expect(order).toEqual(["chiave", "rilettura"]);
    const renew = vi.fn();
    await expect(recoverFromKeyConflict(renew, async () => { throw new Error("rete"); })).rejects.toThrow("rete");
    expect(renew).toHaveBeenCalledOnce();
  });
});

describe("Lettura: eventi del server → storico", () => {
  const row = { id: "w-1", number: "LAV-1", site_id: site.id, activity_id: activity.id, employee_id: employee.id, author_id: admin.id, date: "2026-12-10", description: "Getto", hours: 2, progress_before: 0, progress_after: 10, warehouse_id: null, materials: [{ product_id: "p-1", quantity: 1 }], photo_ids: [], notes: "", status: "verificato", correction_reason: "", reviewed_at: null, reviewed_by: null, report_id: null, event_seq: 3, created_at: NOW.toISOString(), updated_at: NOW.toISOString() };
  const ev = (seq: number, action: string, extra: Record<string, unknown> = {}) => ({ id: `e-${seq}`, work_entry_id: "w-1", seq, at: NOW.toISOString(), profile_id: admin.id, action, note: "", before: null, after: null, report_id: null, ...extra });

  it("azioni tradotte, ordinate per seq; azione sconosciuta scartata", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const [w] = workEntriesFromRows([row as never], [ev(3, "confermato"), ev(1, "inviato"), ev(2, "boh")] as never);
    expect(w.reviews.map((r) => r.action)).toEqual(["inviata", "confermata"]);
    expect(w.materials).toEqual([expect.objectContaining({ productId: "p-1", quantity: 1 })]);
    expect(w.viewedAt).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("storico del titolare: campi cambiati prima → dopo", () => {
    const changes = workChanges({ hours: 2, progress: 10, status: "da_correggere" }, { hours: 3, progress: 10, status: "da_verificare" }, (_f, id) => id);
    expect(changes.map((c) => [c.label, c.before, c.after])).toEqual([["Ore", "2", "3"], ["Stato", "da correggere", "da verificare"]]);
    expect(workChanges(null, { hours: 1 }, (_f, id) => id)).toEqual([]);
  });
});
