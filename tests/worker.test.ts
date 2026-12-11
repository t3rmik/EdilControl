import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import {
  addSitePhotos,
  confirmWorkEntry,
  importableWorkEntries,
  markWorkEntryViewed,
  registerWork,
  requestWorkEntryCorrection,
  updateWorkEntry,
  visibleWorkEntries,
  workerEntryState,
  workLog,
  type WorkEntryInput,
} from "@/features/worker/service";
import { deleteReportDraft, rejectReport, saveReportDraft, submitReport } from "@/features/reports/service";
import { registerConsumption } from "@/features/inventory/service";
import type { ReportInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `w-${++counter}` });
  return {
    get db() {
      return db;
    },
    run<I, T>(action: Action<I, T>, input: I, userId: string) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
  };
}

const photo = (id: string) => ({ id, fileName: `${id}.jpg`, sizeBytes: 1000, width: 800, height: 600, caption: "", takenAt: "2026-12-03T09:00:00.000Z" });

import { entrustToSite } from "./helpers/entrust";

describe("Operaio: operazioni semplici", () => {
  let h: ReturnType<typeof harness>;
  const giuseppeActivity = () => h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
  const entry = (over: Partial<WorkEntryInput> = {}): WorkEntryInput => ({
    activityId: giuseppeActivity().id,
    progress: 70,
    hours: 6,
    description: "Posati blocchi forati piano terra lato nord",
    materials: [{ productId: p(1), quantity: 4 }],
    warehouseId: siteWh,
    photos: [photo("foto-a")],
    notes: "Manca un bancale di blocchi",
    operationKey: "op-1",
    ...over,
  });
  const registered = () => h.db.workEntries[h.db.workEntries.length - 1];
  const reportValues = (over: Partial<ReportInput> = {}): ReportInput => ({
    siteId: SITE.villa,
    date: "2026-12-03",
    weather: "sereno",
    temperature: null,
    workers: [{ employeeId: EMP.giuseppe, hours: 6 }],
    works: [{ id: "wl-1", description: "Muratura partizioni", activityId: giuseppeActivity().id, quantity: null, unit: "" }],
    materials: [{ id: "ml-1", productId: p(1), quantity: 4, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null }],
    problems: "",
    delays: "",
    incident: { occurred: false, description: "" },
    notes: "",
    photoIds: [],
    ...over,
  });
  let siteWh = "";
  beforeEach(() => {
    h = harness();
    // 0017: materiale affidato al magazzino del cantiere (si consuma solo da lì).
    siteWh = entrustToSite(h, SITE.villa, p(1), 20);
    entrustToSite(h, SITE.villa, p(2), 20);
  });

  it("l'operaio non ha il rapportino giornaliero: il permesso resta invariato", () => {
    const res = h.run(
      saveReportDraft,
      { values: { siteId: SITE.villa, date: "2026-12-03", weather: "sereno", temperature: null, workers: [], works: [], materials: [], problems: "", delays: "", incident: { occurred: false, description: "" }, notes: "", photoIds: [] }, photos: [] },
      USER.giuseppe,
    );
    expect(res.ok).toBe(false);
  });

  it("registra lavoro: salva la registrazione da verificare senza movimenti né ore contabilizzate", () => {
    const before = { stock: getStock(h.db, p(1), siteWh), hours: giuseppeActivity().actualHours, movements: h.db.movements.length };
    const res = h.run(registerWork, entry(), USER.giuseppe);
    expect(res.ok).toBe(true);
    const w = registered();
    expect(w).toMatchObject({
      siteId: SITE.villa,
      employeeId: EMP.giuseppe,
      authorId: USER.giuseppe,
      hours: 6,
      progressAfter: 70,
      status: "da_verificare",
      warehouseId: siteWh,
      photoIds: ["foto-a"],
      notes: "Manca un bancale di blocchi",
      reportId: null,
    });
    expect(w.number).toMatch(/^LAV-2026-\d{3}$/);
    expect(w.materials).toEqual([expect.objectContaining({ productId: p(1), quantity: 4 })]);
    // avanzamento dichiarato aggiornato, ma ore e magazzino invariati
    expect(giuseppeActivity()).toMatchObject({ progress: 70, status: "in_corso", actualHours: before.hours });
    expect(getStock(h.db, p(1), siteWh)).toBe(before.stock);
    expect(h.db.movements.length).toBe(before.movements);
    expect(h.db.photos.find((x) => x.id === "foto-a")).toMatchObject({ siteId: SITE.villa, reportId: null, issueId: null });
    expect(h.db.notifications.some((n) => n.type === "lavoro_registrato" && n.siteId === SITE.villa && n.audience.includes("capocantiere"))).toBe(true);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);

    const log = workLog(h.db, USER.giuseppe);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ activityId: giuseppeActivity().id, hours: 6 });

    // stesso invio ripetuto: nessun effetto
    const again = h.run(registerWork, entry(), USER.giuseppe);
    expect(again.ok && again.duplicate).toBe(true);
    expect(h.db.workEntries).toHaveLength(1);
  });

  it("registra lavoro: rifiuta attività non assegnate, descrizioni vuote, quantità e magazzino mancanti", () => {
    const other = h.db.activities.find((a) => a.siteId === SITE.villa && a.assigneeId && a.assigneeId !== giuseppeActivity().assigneeId)!;
    expect(h.run(registerWork, entry({ activityId: other.id, operationKey: "op-3" }), USER.giuseppe).ok).toBe(false);
    expect(h.run(registerWork, entry({ description: " ", operationKey: "op-4" }), USER.giuseppe).ok).toBe(false);
    expect(h.run(registerWork, entry({ materials: [{ productId: p(1), quantity: 0 }], operationKey: "op-5" }), USER.giuseppe).ok).toBe(false);
    expect(h.run(registerWork, entry({ warehouseId: null, operationKey: "op-6" }), USER.giuseppe).ok).toBe(false);
    expect(h.db.workEntries).toHaveLength(0);
  });

  it("registra lavoro al 100%: l'attività risulta completata", () => {
    expect(h.run(registerWork, entry({ progress: 100, materials: [], photos: [], operationKey: "op-7" }), USER.giuseppe).ok).toBe(true);
    expect(giuseppeActivity()).toMatchObject({ progress: 100, status: "completata" });
  });

  it("visibilità: capocantiere del cantiere e titolare vedono la registrazione, altri capocantiere no", () => {
    h.run(registerWork, entry(), USER.giuseppe);
    const users = (id: string) => h.db.users.find((u) => u.id === id)!;
    expect(visibleWorkEntries(h.db, users(USER.giuseppe), new Set([SITE.villa]))).toHaveLength(1);
    expect(visibleWorkEntries(h.db, users(USER.admin), null)).toHaveLength(1);
    expect(visibleWorkEntries(h.db, users(USER.luca), new Set([SITE.villa]))).toHaveLength(1);
    expect(visibleWorkEntries(h.db, users(USER.andrea), new Set([SITE.condominio]))).toHaveLength(0);
    // un capocantiere senza accesso al cantiere non può confermare
    expect(h.run(confirmWorkEntry, { id: registered().id }, USER.andrea).ok).toBe(false);
    // l'operaio non può confermare la propria registrazione
    expect(h.run(confirmWorkEntry, { id: registered().id }, USER.giuseppe).ok).toBe(false);
  });

  it("verifica: vista → In verifica, conferma senza movimenti né ore", () => {
    h.run(registerWork, entry(), USER.giuseppe);
    const id = registered().id;
    expect(workerEntryState(registered())).toBe("inviato");
    expect(h.run(markWorkEntryViewed, { id }, USER.luca).ok).toBe(true);
    expect(workerEntryState(registered())).toBe("in_verifica");
    const before = { movements: h.db.movements.length, hours: giuseppeActivity().actualHours, stock: getStock(h.db, p(1), siteWh) };
    expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(true);
    expect(registered()).toMatchObject({ status: "verificato", reviewedBy: USER.luca });
    expect(workerEntryState(registered())).toBe("confermato");
    expect(h.db.movements.length).toBe(before.movements);
    expect(giuseppeActivity().actualHours).toBe(before.hours);
    expect(getStock(h.db, p(1), siteWh)).toBe(before.stock);
    expect(registered().reviews.map((r) => r.action)).toEqual(["inviata", "vista", "confermata"]);
    // seconda conferma rifiutata
    expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(false);
  });

  it("correzione: motivo obbligatorio, l'operaio corregge e la registrazione torna da verificare", () => {
    h.run(registerWork, entry(), USER.giuseppe);
    const id = registered().id;
    expect(h.run(requestWorkEntryCorrection, { id, reason: "no" }, USER.luca).ok).toBe(false);
    expect(h.run(requestWorkEntryCorrection, { id, reason: "Le ore non tornano: erano 4" }, USER.luca).ok).toBe(true);
    expect(registered()).toMatchObject({ status: "da_correggere", correctionReason: "Le ore non tornano: erano 4" });
    expect(workerEntryState(registered())).toBe("da_correggere");
    // non si conferma prima della correzione
    expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(false);
    // solo l'autore corregge
    const fix = { id, progress: 70, hours: 4, description: "Posati blocchi forati piano terra", materials: [{ productId: p(1), quantity: 3 }], warehouseId: siteWh, notes: "", photos: [photo("foto-z")] };
    expect(h.run(updateWorkEntry, fix, USER.luca).ok).toBe(false);
    const res = h.run(updateWorkEntry, fix, USER.giuseppe);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.removedPhotoIds).toEqual(["foto-a"]);
    expect(registered()).toMatchObject({ status: "da_verificare", hours: 4, viewedAt: null, photoIds: ["foto-z"] });
    expect(h.db.photos.some((x) => x.id === "foto-a")).toBe(false);
    expect(registered().reviews.map((r) => r.action)).toEqual(["inviata", "correzione_richiesta", "corretta"]);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("rapportino: usa la registrazione confermata senza doppi scarichi né doppie importazioni", () => {
    h.run(registerWork, entry(), USER.giuseppe);
    const id = registered().id;
    // non confermata: non utilizzabile
    expect(h.run(saveReportDraft, { values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca).ok).toBe(false);
    expect(importableWorkEntries(h.db, SITE.villa)).toHaveLength(0);
    h.run(confirmWorkEntry, { id }, USER.luca);
    expect(importableWorkEntries(h.db, SITE.villa).map((w) => w.id)).toEqual([id]);

    const stock0 = getStock(h.db, p(1), siteWh);
    const movements0 = h.db.movements.length;
    const saved = h.run(saveReportDraft, { values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca);
    expect(saved.ok).toBe(true);
    const reportId = saved.ok ? saved.value.id : "";
    expect(registered().reportId).toBe(reportId);
    expect(h.db.dailyReports.find((r) => r.id === reportId)?.workEntryIds).toEqual([id]);
    expect(importableWorkEntries(h.db, SITE.villa)).toHaveLength(0);
    expect(importableWorkEntries(h.db, SITE.villa, reportId)).toHaveLength(1);
    // il salvataggio della bozza non muove il magazzino
    expect(h.db.movements.length).toBe(movements0);

    // seconda importazione in un altro rapportino: rifiutata
    const dup = h.run(saveReportDraft, { values: reportValues({ date: "2026-12-02" }), photos: [], workEntryIds: [id] }, USER.luca);
    expect(dup.ok).toBe(false);

    // invio: un solo scarico (dalla riga del rapportino), nessun altro movimento
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(getStock(h.db, p(1), siteWh)).toBe(stock0 - 4);
    expect(h.db.movements.length).toBe(movements0 + 1);
    // la registrazione collegata non è più correggibile
    expect(h.run(requestWorkEntryCorrection, { id, reason: "Ricontrolla i materiali" }, USER.luca).ok).toBe(false);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("rapportino: togliere la registrazione o eliminare la bozza la rende di nuovo disponibile", () => {
    h.run(registerWork, entry(), USER.giuseppe);
    const id = registered().id;
    h.run(confirmWorkEntry, { id }, USER.luca);
    const saved = h.run(saveReportDraft, { values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca);
    const reportId = saved.ok ? saved.value.id : "";
    // salvataggio senza elenco: collegamenti invariati
    h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [] }, USER.luca);
    expect(registered().reportId).toBe(reportId);
    h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [] }, USER.luca);
    expect(registered().reportId).toBeNull();
    h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca);
    // 0018: la bozza con lavori collegati non si elimina (lo scollegamento deve lasciare un evento)…
    const refused = h.run(deleteReportDraft, { id: reportId }, USER.luca);
    expect(refused.ok).toBe(false);
    expect(registered().reportId).toBe(reportId);
    // …si scollega (evento «scollegato») e poi si elimina: il lavoro torna disponibile.
    h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [] }, USER.luca);
    expect(h.run(deleteReportDraft, { id: reportId }, USER.luca).ok).toBe(true);
    expect(registered().reportId).toBeNull();
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("regressione doppio scarico: materiali dichiarati nel lavoro → rapportino → reinvio e rettifica, un solo movimento per materiale", () => {
    const stock = (id: string) => getStock(h.db, id, siteWh);
    const fromReport = (reportId: string) => h.db.movements.filter((m) => m.sourceId === reportId);
    const noNegative = () => {
      for (const prod of h.db.products) for (const wh of h.db.warehouses) expect(getStock(h.db, prod.id, wh.id)).toBeGreaterThanOrEqual(0);
    };
    const s1 = stock(p(1));
    const s2 = stock(p(2));
    const movements0 = h.db.movements.length;

    // 1. nessuno scarico diretto per l'operaio (vale anche se il dialog venisse aperto)
    const direct = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: p(1), quantity: 4, note: "" }, operationKey: "dir-1" }, USER.giuseppe);
    expect(direct.ok).toBe(false);

    // 2. materiali dichiarati nel lavoro, poi confermati: nessun movimento
    h.run(registerWork, entry({ materials: [{ productId: p(1), quantity: 4 }, { productId: p(2), quantity: 3 }] }), USER.giuseppe);
    const id = registered().id;
    h.run(confirmWorkEntry, { id }, USER.luca);
    expect(h.db.movements.length).toBe(movements0);

    // 3. importazione nella bozza e salvataggi ripetuti (anche con l'id ripetuto): nessun movimento
    const lines = [
      { id: "ml-1", productId: p(1), quantity: 4, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
      { id: "ml-2", productId: p(2), quantity: 3, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
    ];
    const saved = h.run(saveReportDraft, { values: reportValues({ materials: lines }), photos: [], workEntryIds: [id] }, USER.luca);
    expect(saved.ok).toBe(true);
    const reportId = saved.ok ? saved.value.id : "";
    h.run(saveReportDraft, { id: reportId, values: reportValues({ materials: lines }), photos: [], workEntryIds: [id, id] }, USER.luca);
    expect(h.db.dailyReports.find((r) => r.id === reportId)?.workEntryIds).toEqual([id]);
    expect(h.db.movements.length).toBe(movements0);
    expect([stock(p(1)), stock(p(2))]).toEqual([s1, s2]);

    // 4. primo invio: un solo movimento per materiale
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(fromReport(reportId)).toHaveLength(2);
    expect([stock(p(1)), stock(p(2))]).toEqual([s1 - 4, s2 - 3]);
    // invio ripetuto sullo stesso stato: rifiutato o senza effetti
    h.run(submitReport, { id: reportId }, USER.luca);
    expect(fromReport(reportId)).toHaveLength(2);

    // 5. lo stesso lavoro non entra in un secondo rapportino
    expect(h.run(saveReportDraft, { values: reportValues({ date: "2026-12-02", materials: lines.map((l) => ({ ...l, id: `${l.id}-b` })) }), photos: [], workEntryIds: [id] }, USER.luca).ok).toBe(false);
    expect(h.db.movements.length).toBe(movements0 + 2);

    // 6. rapportino rimandato e reinviato identico: nessun nuovo movimento
    h.run(rejectReport, { id: reportId, reason: "Ricontrolla le ore" }, USER.admin);
    let report = h.db.dailyReports.find((r) => r.id === reportId)!;
    h.run(saveReportDraft, { id: reportId, values: reportValues({ materials: report.materials }), photos: [], workEntryIds: [id] }, USER.luca);
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(fromReport(reportId)).toHaveLength(2);
    expect([stock(p(1)), stock(p(2))]).toEqual([s1 - 4, s2 - 3]);

    // 7. modifica 4 → 6 del primo materiale: solo la differenza (+2), il secondo resta com'è
    h.run(rejectReport, { id: reportId, reason: "Quantità da correggere" }, USER.admin);
    report = h.db.dailyReports.find((r) => r.id === reportId)!;
    const changed = report.materials.map((m) => (m.productId === p(1) ? { ...m, quantity: 6 } : m));
    h.run(saveReportDraft, { id: reportId, values: reportValues({ materials: changed }), photos: [], workEntryIds: [id] }, USER.luca);
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    const adj = fromReport(reportId).filter((m) => m.operationKey.includes(":rettifica:"));
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ productId: p(1), type: "scarico_cantiere", quantity: 2 });
    expect([stock(p(1)), stock(p(2))]).toEqual([s1 - 6, s2 - 3]);

    // 8. quantità oltre la giacenza: invio bloccato, magazzino invariato, mai sotto zero
    h.run(rejectReport, { id: reportId, reason: "Ultimo controllo" }, USER.admin);
    report = h.db.dailyReports.find((r) => r.id === reportId)!;
    const tooMuch = report.materials.map((m) => (m.productId === p(2) ? { ...m, quantity: s2 + 1000 } : m));
    h.run(saveReportDraft, { id: reportId, values: reportValues({ materials: tooMuch }), photos: [], workEntryIds: [id] }, USER.luca);
    const before = h.db.movements.length;
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(false);
    expect(h.db.movements.length).toBe(before);
    expect([stock(p(1)), stock(p(2))]).toEqual([s1 - 6, s2 - 3]);
    noNegative();
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("foto di cantiere: solo sui cantieri accessibili", () => {
    expect(h.run(addSitePhotos, { siteId: SITE.villa, caption: "Stato lavori", photos: [photo("foto-b")] }, USER.giuseppe).ok).toBe(true);
    expect(h.db.photos.some((x) => x.id === "foto-b")).toBe(true);
    expect(h.run(addSitePhotos, { siteId: SITE.capannone, caption: "", photos: [photo("foto-c")] }, USER.giuseppe).ok).toBe(false);
    expect(h.run(addSitePhotos, { siteId: SITE.villa, caption: "", photos: [] }, USER.giuseppe).ok).toBe(false);
  });
});
