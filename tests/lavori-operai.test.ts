import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { confirmWorkEntry, registerWork, requestWorkEntryCorrection, updateWorkEntry, type WorkEntryInput } from "@/features/worker/service";
import { deleteReportDraft, saveReportDraft, submitReport } from "@/features/reports/service";
import type { ReportInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
import { entrustToSite } from "./helpers/entrust";

/** Pacchetto 7b (migrazione 0018): specchio TS di register/update/review_work_entry e save_daily_report_with_work. Dati inventati. */
const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;
function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `lo-${++counter}` });
  return {
    get db() {
      return db;
    },
    run<I, T>(action: Action<I, T>, input: I, userId: string = USER.admin) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
  };
}
const errorOf = (r: { ok: boolean; error?: string }) => (r.ok ? "" : (r.error ?? ""));

describe("0018 · lavori degli operai", () => {
  let h: ReturnType<typeof harness>;
  let siteWh = "";
  const activity = () => h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
  const input = (over: Partial<WorkEntryInput> = {}): WorkEntryInput => ({
    activityId: activity().id,
    progress: 60,
    hours: 4,
    description: "Posati blocchi lato sud",
    materials: [{ productId: p(1), quantity: 4 }],
    warehouseId: siteWh,
    photos: [],
    notes: "",
    operationKey: "k1",
    ...over,
  });
  const entry = (id: string) => h.db.workEntries.find((w) => w.id === id)!;
  const register = (over: Partial<WorkEntryInput> = {}) => {
    const r = h.run(registerWork, input(over), USER.giuseppe);
    expect(r.ok).toBe(true);
    return r.ok ? r.value.id : "";
  };
  const report = (over: Partial<ReportInput> = {}): ReportInput => ({
    siteId: SITE.villa,
    date: "2026-12-03",
    weather: "sereno",
    temperature: null,
    workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
    works: [{ id: "w1", description: "Muratura", activityId: null, quantity: null, unit: "" }],
    materials: [],
    problems: "",
    delays: "",
    incident: { occurred: false, description: "" },
    notes: "",
    photoIds: [],
    ...over,
  });

  beforeEach(() => {
    h = harness();
    siteWh = entrustToSite(h, SITE.villa, p(1), 6);
  });

  it("registrazione: autore dall'autenticazione, primo evento seq 1 con chiave lav:{k}", () => {
    const id = register();
    const e = entry(id);
    expect(e.authorId).toBe(USER.giuseppe);
    expect(e.employeeId).toBe(EMP.giuseppe);
    expect(e.status).toBe("da_verificare");
    expect(e.reviews.map((r) => [r.seq, r.key, r.action])).toEqual([[1, "lav:k1", "inviata"]]);
    expect(e.eventSeq).toBe(1);
  });

  it("idempotenza: stessa chiave e contenuto → duplicato senza effetti; contenuto diverso o altro autore → errore", () => {
    register();
    const before = h.db;
    const again = h.run(registerWork, input(), USER.giuseppe);
    expect(again.ok && again.value.duplicate).toBe(true);
    expect(h.db.workEntries).toEqual(before.workEntries);
    expect(errorOf(h.run(registerWork, input({ hours: 5 }), USER.giuseppe))).toMatch(/già registrata con dati diversi/);
    expect(errorOf(h.run(registerWork, input({ materials: [{ productId: p(1), quantity: 3 }] }), USER.giuseppe))).toMatch(/dati diversi/);
    expect(errorOf(h.run(registerWork, input(), USER.luca))).toMatch(/dati diversi/);
    expect(h.db.workEntries).toEqual(before.workEntries);
  });

  it("permessi di registrazione: titolare no, attività non assegnata no, magazzino fisso no", () => {
    expect(errorOf(h.run(registerWork, input({ operationKey: "a" }), USER.admin))).toMatch(/operaio o capocantiere/);
    expect(errorOf(h.run(registerWork, input({ operationKey: "b" }), USER.luca))).toMatch(/assegnate a te/);
    expect(errorOf(h.run(registerWork, input({ operationKey: "c", warehouseId: WH.central }), USER.giuseppe))).toMatch(/Magazzino non ammesso/);
    // non assegnato al cantiere: Giuseppe spostato altrove
    const db0 = h.db;
    (db0.employees.find((e) => e.id === EMP.giuseppe) as { siteId: string | null }).siteId = null;
    expect(h.run(registerWork, input({ operationKey: "d" }), USER.giuseppe).ok).toBe(false);
  });

  it("correzione solo dell'autore, da «da verificare»/«da correggere», con chiave lavmod idempotente", () => {
    const id = register();
    const upd = { id, progress: 65, hours: 5, description: "Posati blocchi lato sud e est", materials: [{ productId: p(1), quantity: 4 }], warehouseId: siteWh, notes: "", photos: [], operationKey: "m1" };
    expect(errorOf(h.run(updateWorkEntry, upd, USER.luca))).toMatch(/solo i lavori che hai registrato tu/);
    expect(h.run(updateWorkEntry, upd, USER.giuseppe).ok).toBe(true);
    const seq = entry(id).eventSeq;
    expect(h.run(updateWorkEntry, upd, USER.giuseppe).ok).toBe(true); // duplicato
    expect(entry(id).eventSeq).toBe(seq);
    expect(errorOf(h.run(updateWorkEntry, { ...upd, hours: 6 }, USER.giuseppe))).toMatch(/dati diversi/);
    expect(entry(id).reviews.map((r) => r.action)).toEqual(["inviata", "corretta"]);
    expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(true);
    expect(errorOf(h.run(updateWorkEntry, { ...upd, operationKey: "m2" }, USER.giuseppe))).toMatch(/già confermato/);
  });

  it("revisione: capocantiere del cantiere o titolare; altro capocantiere e operaio no; chiave lavrev idempotente", () => {
    const id = register();
    expect(h.run(confirmWorkEntry, { id, operationKey: "r1" }, USER.andrea).ok).toBe(false);
    expect(h.run(confirmWorkEntry, { id, operationKey: "r1" }, USER.giuseppe).ok).toBe(false);
    expect(h.run(requestWorkEntryCorrection, { id, reason: "poco", operationKey: "r0" }, USER.luca).ok).toBe(false);
    expect(h.run(confirmWorkEntry, { id, operationKey: "r1" }, USER.luca).ok).toBe(true);
    expect(h.run(confirmWorkEntry, { id, operationKey: "r1" }, USER.luca).ok).toBe(true); // duplicato
    expect(errorOf(h.run(confirmWorkEntry, { id, note: "altro", operationKey: "r1" }, USER.luca))).toMatch(/dati diversi/);
    expect(h.run(requestWorkEntryCorrection, { id, reason: "Ricontrolla le ore", operationKey: "r2" }, USER.admin).ok).toBe(true);
    const e = entry(id);
    expect(e.reviews.map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(new Set(e.reviews.map((r) => r.key)).size).toBe(3);
  });

  it("collegamento e scollegamento: eventi link/unlink numerati, ripetizione senza evento", () => {
    const id = register();
    h.run(confirmWorkEntry, { id }, USER.luca);
    const saved = h.run(saveReportDraft, { values: report(), photos: [], workEntryIds: [id] }, USER.luca);
    const rid = saved.ok ? saved.value.id : "";
    expect(entry(id).reportId).toBe(rid);
    h.run(saveReportDraft, { id: rid, values: report(), photos: [], workEntryIds: [id] }, USER.luca);
    h.run(saveReportDraft, { id: rid, values: report(), photos: [], workEntryIds: [] }, USER.luca);
    const keys = entry(id).reviews.map((r) => r.key);
    expect(keys).toEqual(["lav:k1", `lavrev:${id}:2`, `link:${id}:3`, `unlink:${id}:4`]);
    expect(entry(id).reportId).toBeNull();
  });

  it("doppio collegamento a due rapportini diversi → rifiutato, il secondo salvataggio non scrive nulla", () => {
    const id = register();
    h.run(confirmWorkEntry, { id }, USER.luca);
    const first = h.run(saveReportDraft, { values: report(), photos: [], workEntryIds: [id] }, USER.luca);
    expect(first.ok).toBe(true);
    const before = h.db;
    const second = h.run(saveReportDraft, { values: report({ notes: "secondo" }), photos: [], workEntryIds: [id] }, USER.luca);
    expect(errorOf(second)).toMatch(/già stato usato nel rapportino/);
    expect(h.db).toBe(before); // rollback completo: nemmeno il nuovo rapportino esiste
  });

  it("errore durante il collegamento (lavoro non confermato) → salvataggio annullato per intero", () => {
    const ok1 = register();
    const notConfirmed = register({ operationKey: "k2", description: "Secondo lavoro" });
    h.run(confirmWorkEntry, { id: ok1 }, USER.luca);
    const saved = h.run(saveReportDraft, { values: report(), photos: [], workEntryIds: [ok1] }, USER.luca);
    const rid = saved.ok ? saved.value.id : "";
    const before = h.db;
    const res = h.run(saveReportDraft, { id: rid, values: report({ notes: "modificato" }), photos: [], workEntryIds: [ok1, notConfirmed] }, USER.luca);
    expect(errorOf(res)).toMatch(/non è confermato/);
    expect(h.db).toBe(before);
    expect(h.db.dailyReports.find((r) => r.id === rid)!.notes).toBe("");
  });

  it("cantiere non modificabile con lavori collegati; bozza non eliminabile finché sono collegati", () => {
    const id = register();
    h.run(confirmWorkEntry, { id }, USER.luca);
    const saved = h.run(saveReportDraft, { values: report(), photos: [], workEntryIds: [id] }, USER.luca);
    const rid = saved.ok ? saved.value.id : "";
    const other = h.db.sites.find((s) => s.id !== SITE.villa && s.foremanId === EMP.luca);
    expect(other).toBeDefined();
    expect(errorOf(h.run(saveReportDraft, { id: rid, values: report({ siteId: other!.id }), photos: [], workEntryIds: [] }, USER.luca))).toMatch(/lavori degli operai collegati/);
    expect(h.run(deleteReportDraft, { id: rid }, USER.luca).ok).toBe(false);
    expect(entry(id).reportId).toBe(rid);
  });

  it("due lavori che insieme superano il disponibile: dichiarati entrambi, l'invio del rapportino li rifiuta", () => {
    const a = register({ materials: [{ productId: p(1), quantity: 4 }] });
    const b = register({ operationKey: "k2", description: "Secondo lavoro", materials: [{ productId: p(1), quantity: 4 }] });
    h.run(confirmWorkEntry, { id: a }, USER.luca);
    h.run(confirmWorkEntry, { id: b }, USER.luca);
    expect(getStock(h.db, p(1), siteWh)).toBe(6);
    const lines = [
      { id: "m1", productId: p(1), quantity: 4, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
      { id: "m2", productId: p(1), quantity: 4, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
    ];
    const saved = h.run(saveReportDraft, { values: report({ materials: lines }), photos: [], workEntryIds: [a, b] }, USER.luca);
    expect(saved.ok).toBe(true);
    const movements0 = h.db.movements.length;
    const sent = h.run(submitReport, { id: saved.ok ? saved.value.id : "" }, USER.luca);
    expect(sent.ok).toBe(false);
    expect(h.db.movements.length).toBe(movements0);
    expect(getStock(h.db, p(1), siteWh)).toBe(6);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });
});
