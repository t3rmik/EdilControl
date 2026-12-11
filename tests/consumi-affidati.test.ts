import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser, ReportMaterialLine } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { materialUser } from "@/lib/domain/allowed-sources";
import { pendingReturns, regularizeReportReturn, rejectReport, saveReportDraft, submitReport } from "@/features/reports/service";
import { assignAndConsume, registerStockOperation } from "@/features/inventory/operations";
import { registerConsumption } from "@/features/inventory/service";
import { closeWarehouse } from "@/features/inventory/warehouses";
import type { AssignConsumeInput, ReportInput, StockOperationInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
import { entrustToSite } from "./helpers/entrust";

/** Pacchetto 7a (0017): consumi solo da materiale affidato. Dati inventati del seed dimostrativo. */

const NOW = new Date("2026-12-03T10:00:00");
const CEMENTO = p(1);
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `ca-${++counter}` });
  return {
    get db() {
      return db;
    },
    set db(next: DemoDatabase) {
      db = next;
    },
    run<I, T>(action: Action<I, T>, input: I, userId: string = USER.admin) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
  };
}

const values = (materials: ReportMaterialLine[]): ReportInput => ({
  siteId: SITE.villa,
  date: "2026-12-03",
  weather: "sereno",
  temperature: null,
  workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
  works: [{ id: `w-${++counter}`, description: "Massetto", activityId: null, quantity: null, unit: "" }],
  materials,
  problems: "",
  delays: "",
  incident: { occurred: false, description: "" },
  notes: "",
  photoIds: [],
});

const errorOf = (r: { ok: boolean; error?: string }) => (r.ok ? "" : (r as { error: string }).error);

describe("0017 — rapportino: consumi solo da materiale affidato", () => {
  let h: ReturnType<typeof harness>;
  let siteWh = "";
  beforeEach(() => {
    h = harness();
    siteWh = entrustToSite(h, SITE.villa, CEMENTO, 10);
  });

  const sendReport = (quantity: number) => {
    const line: ReportMaterialLine = { id: `m-${++counter}`, productId: CEMENTO, quantity, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null };
    const saved = h.run(saveReportDraft, { values: values([line]), photos: [] }, USER.luca);
    expect(errorOf(saved)).toBe("");
    const id = saved.ok ? saved.value.id : "";
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    return id;
  };
  const reopenWith = (id: string, quantity: number | null) => {
    expect(h.run(rejectReport, { id, reason: "Quantità da correggere" }).ok).toBe(true);
    const r = h.db.dailyReports.find((x) => x.id === id)!;
    const materials = quantity === null ? [] : r.materials.map((m) => ({ ...m, quantity }));
    expect(errorOf(h.run(saveReportDraft, { id, values: { ...values(materials), works: r.works, workers: r.workers }, photos: [] }, USER.luca))).toBe("");
  };

  it("bozza storica con riga «Dal magazzino»: si salva senza perdite, l'invio la rifiuta con «sostituisci con materiale affidato»", () => {
    const legacy: ReportMaterialLine = { id: "leg-1", productId: CEMENTO, quantity: 2, source: "magazzino", warehouseId: WH.central, movementId: null };
    const saved = h.run(saveReportDraft, { values: values([legacy]), photos: [] }, USER.luca);
    expect(errorOf(saved)).toBe("");
    const id = saved.ok ? saved.value.id : "";
    expect(h.db.dailyReports.find((r) => r.id === id)!.materials).toMatchObject([{ id: "leg-1", source: "magazzino", warehouseId: WH.central, quantity: 2 }]);
    const n = h.db.movements.length;
    const sent = h.run(submitReport, { id }, USER.luca);
    expect(errorOf(sent)).toMatch(/Sostituisci la riga con materiale affidato/);
    expect(h.db.movements.length).toBe(n);
    expect(h.db.dailyReports.find((r) => r.id === id)!.status).toBe("bozza");
  });

  it("collaudo §13: riapertura, quantità ridotta, reinvio = un solo reso con l'utilizzatore originale, verso l'origine", () => {
    const id = sendReport(5);
    expect(getStock(h.db, CEMENTO, siteWh)).toBe(5);
    reopenWith(id, 3);
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    const resi = h.db.movements.filter((m) => m.sourceId === id && m.type === "reso_cantiere");
    expect(resi).toHaveLength(1);
    expect(resi[0]).toMatchObject({ quantity: 2, toWarehouseId: siteWh, employeeId: EMP.giuseppe, userId: USER.luca });
    expect(resi[0].operationKey).toMatch(/:line:[^:]+:rettifica:1$/);
    expect(getStock(h.db, CEMENTO, siteWh)).toBe(7);
    // reinvio identico: nessun movimento in più
    reopenWith(id, 3);
    const n = h.db.movements.length;
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    expect(h.db.movements.length).toBe(n);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("riga già scaricata: cambiare l'utilizzatore o il magazzino è rifiutato", () => {
    const id = sendReport(2);
    expect(h.run(rejectReport, { id, reason: "Ricontrolla" }).ok).toBe(true);
    const r = h.db.dailyReports.find((x) => x.id === id)!;
    const other = { ...r.materials[0], employeeId: EMP.luca };
    expect(h.run(saveReportDraft, { id, values: values([other]), photos: [] }, USER.luca).ok).toBe(false);
    const wh = { ...r.materials[0], warehouseId: WH.central };
    expect(h.run(saveReportDraft, { id, values: values([wh]), photos: [] }, USER.luca).ok).toBe(false);
  });

  it("utilizzatore non tra i presenti né autore: rifiutato al salvataggio", () => {
    const line: ReportMaterialLine = { id: "x", productId: CEMENTO, quantity: 1, source: "affidato", warehouseId: siteWh, employeeId: EMP.stefano, movementId: null };
    expect(h.run(saveReportDraft, { values: values([line]), photos: [] }, USER.luca).ok).toBe(false);
  });

  it("origine chiusa: l'invio dice di avvisare il titolare; «Regolarizza reso» registra un solo reso tracciato", () => {
    const id = sendReport(4);
    // svuota e chiude il magazzino del cantiere
    const left = getStock(h.db, CEMENTO, siteWh);
    const back: StockOperationInput = { kind: "rientro", fromWarehouseId: siteWh, toWarehouseId: WH.central, siteId: null, supplierId: null, employeeId: null, adjustment: null, note: "", reason: "Fine lavori", documentRef: "", lines: [{ productId: CEMENTO, quantity: left }] };
    expect(errorOf(h.run(registerStockOperation, { values: back, operationKey: "rientro-1" }))).toBe("");
    expect(errorOf(h.run(closeWarehouse, { id: siteWh }))).toBe("");

    reopenWith(id, null);
    const n = h.db.movements.length;
    const sent = h.run(submitReport, { id }, USER.luca);
    expect(errorOf(sent)).toMatch(/Avvisa il titolare.*Regolarizza reso/);
    expect(h.db.movements.length).toBe(n);

    const report = h.db.dailyReports.find((r) => r.id === id)!;
    const pending = pendingReturns(h.db, report);
    expect(pending).toMatchObject([{ productId: CEMENTO, quantity: 4, originWarehouseId: siteWh, employeeId: EMP.giuseppe }]);
    const input = { reportId: id, lineId: pending[0].lineId, toWarehouseId: WH.central, quantity: 4, reason: "Furgone chiuso, materiale rientrato", operationKey: "reg-1" };
    expect(h.run(regularizeReportReturn, input, USER.luca).ok).toBe(false);
    const done = h.run(regularizeReportReturn, input);
    expect(errorOf(done)).toBe("");
    const reso = h.db.movements.at(-1)!;
    expect(reso).toMatchObject({ type: "reso_cantiere", quantity: 4, toWarehouseId: WH.central, employeeId: EMP.giuseppe, userId: USER.admin });
    expect(reso.reason).toMatch(/^Regolarizzazione reso: /);
    expect(h.db.auditLogs.some((a) => a.action === "rapportino.regolarizzazione_reso" && a.entityId === id)).toBe(true);
    // stessa chiave e stesso contenuto: duplicato; contenuto diverso: errore
    const again = h.run(regularizeReportReturn, input);
    expect(again.ok && again.value.duplicate).toBe(true);
    expect(h.run(regularizeReportReturn, { ...input, reason: "Motivo diverso" }).ok).toBe(false);
    // il reinvio trova il netto allineato: nessun movimento
    const m = h.db.movements.length;
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    expect(h.db.movements.length).toBe(m);
    expect(pendingReturns(h.db, h.db.dailyReports.find((r) => r.id === id)!)).toEqual([]);
  });

  it("righe storiche del seed (chiave «:submit:»): reinvio senza movimenti, quantità e rimozione bloccate", () => {
    const report = h.db.dailyReports.find((r) => ["inviato", "da_revisionare", "respinto"].includes(r.status) && r.materials.some((m) => m.movementId && h.db.movements.find((x) => x.id === m.movementId)?.operationKey.includes(":submit:")));
    expect(report).toBeDefined();
    if (!report) return;
    const legacyLine = report.materials.find((m) => m.movementId)!;
    if (report.status !== "respinto") expect(h.run(rejectReport, { id: report.id, reason: "Prova di reinvio" }).ok).toBe(true);
    const r = h.db.dailyReports.find((x) => x.id === report.id)!;
    const base = { ...values(r.materials), siteId: r.siteId, date: r.date, works: r.works, workers: r.workers };
    const author = r.authorId;
    expect(h.run(saveReportDraft, { id: r.id, values: { ...base, materials: r.materials.map((m) => (m.id === legacyLine.id ? { ...m, quantity: m.quantity + 1 } : m)) }, photos: [] }, author).ok).toBe(false);
    expect(h.run(saveReportDraft, { id: r.id, values: { ...base, materials: r.materials.filter((m) => m.id !== legacyLine.id) }, photos: [] }, author).ok).toBe(false);
    expect(errorOf(h.run(saveReportDraft, { id: r.id, values: base, photos: [] }, author))).toBe("");
    const n = h.db.movements.length;
    const sent = h.run(submitReport, { id: r.id }, author);
    expect(errorOf(sent)).toBe("");
    if (sent.ok) expect(sent.value.movements).toBe(0);
    expect(h.db.movements.length).toBe(n);
  });
});

describe("0017 — chi registra e chi ha usato", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });
  const user = (id: string) => h.db.users.find((u) => u.id === id)!;

  it("materialUser: capocantiere e operaio solo sé stessi; titolare indica una persona attiva", () => {
    expect(materialUser(h.db, user(USER.luca), null)).toBe(EMP.luca);
    expect(() => materialUser(h.db, user(USER.luca), EMP.giuseppe)).toThrow(/che hai usato tu/);
    expect(() => materialUser(h.db, user(USER.giuseppe), EMP.luca)).toThrow(/che hai usato tu/);
    expect(materialUser(h.db, user(USER.admin), EMP.giuseppe)).toBe(EMP.giuseppe);
    expect(() => materialUser(h.db, { role: "admin", employeeId: null }, null)).toThrow(/chi ha usato/);
    expect(() => materialUser(h.db, user(USER.admin), "sconosciuto")).toThrow(/non trovata/);
    const inactive = { ...h.db, employees: h.db.employees.map((e) => (e.id === EMP.giuseppe ? { ...e, status: "non_attivo" as const } : e)) };
    expect(() => materialUser(inactive, user(USER.admin), EMP.giuseppe)).toThrow(/non è attivo/);
  });

  it("consumo del titolare per un operaio: user_id = titolare, employee_id = operaio", () => {
    const siteWh = entrustToSite(h, SITE.villa, CEMENTO, 3);
    expect(errorOf(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: CEMENTO, quantity: 1, note: "", employeeId: EMP.giuseppe }, operationKey: "c-adm" }))).toBe("");
    expect(h.db.movements.at(-1)).toMatchObject({ userId: USER.admin, employeeId: EMP.giuseppe, fromWarehouseId: siteWh });
  });

  it("operazione con la stessa chiave e un campo diverso: errore, nulla registrato", () => {
    const siteWh = entrustToSite(h, SITE.villa, CEMENTO, 5);
    const op: StockOperationInput = { kind: "consumo", fromWarehouseId: siteWh, toWarehouseId: null, siteId: SITE.villa, supplierId: null, employeeId: null, adjustment: null, note: "A", reason: "", documentRef: "", lines: [{ productId: CEMENTO, quantity: 1 }] };
    expect(errorOf(h.run(registerStockOperation, { values: op, operationKey: "same" }, USER.luca))).toBe("");
    const n = h.db.movements.length;
    const dup = h.run(registerStockOperation, { values: op, operationKey: "same" }, USER.luca);
    expect(dup.ok && dup.duplicate).toBe(true);
    for (const patch of [{ note: "B" }, { documentRef: "DDT 1" }, { lines: [{ productId: CEMENTO, quantity: 2 }] }]) {
      expect(h.run(registerStockOperation, { values: { ...op, ...patch }, operationKey: "same" }, USER.luca).ok).toBe(false);
    }
    expect(h.db.movements.length).toBe(n);
  });

  it("«Affida e consuma»: solo titolare, due testate atomiche, idempotente su tutto il contenuto", () => {
    const v: AssignConsumeInput = { fromWarehouseId: WH.central, toWarehouseId: null, siteId: SITE.villa, employeeId: EMP.giuseppe, reason: "Preso al volo", note: "", documentRef: "", lines: [{ productId: CEMENTO, quantity: 2 }] };
    expect(h.run(assignAndConsume, { values: v, operationKey: "ac-1" }, USER.luca).ok).toBe(false);
    const central0 = getStock(h.db, CEMENTO, WH.central);
    const n = h.db.movements.length;
    expect(errorOf(h.run(assignAndConsume, { values: v, operationKey: "ac-1" }))).toBe("");
    expect(h.db.movements.length).toBe(n + 2);
    const [aff, con] = h.db.movements.slice(-2);
    expect(aff).toMatchObject({ type: "affidamento", fromWarehouseId: WH.central, userId: USER.admin });
    expect(con).toMatchObject({ type: "scarico_cantiere", siteId: SITE.villa, userId: USER.admin, employeeId: EMP.giuseppe });
    expect(getStock(h.db, CEMENTO, WH.central)).toBe(central0 - 2);
    const again = h.run(assignAndConsume, { values: v, operationKey: "ac-1" });
    expect(again.ok && again.duplicate).toBe(true);
    expect(h.run(assignAndConsume, { values: { ...v, reason: "Altro motivo" }, operationKey: "ac-1" }).ok).toBe(false);
    // dal magazzino fisso il consumo diretto resta vietato
    expect(errorOf(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: CEMENTO, quantity: 1, note: "", employeeId: EMP.giuseppe }, operationKey: "c-fix" }))).toMatch(/prima affida il materiale/);
    expect(h.db.movements.length).toBe(n + 2);
  });

  it("«Affida e consuma» multi-riga: più articoli, un'unica operazione atomica con una sola chiave", () => {
    const v: AssignConsumeInput = { fromWarehouseId: WH.central, toWarehouseId: null, siteId: SITE.villa, employeeId: EMP.giuseppe, reason: "Preso al volo", note: "", documentRef: "", lines: [{ productId: CEMENTO, quantity: 2 }, { productId: p(2), quantity: 1 }] };
    const n = h.db.movements.length;
    const ops = h.db.stockOperations.length;
    expect(errorOf(h.run(assignAndConsume, { values: v, operationKey: "ac-multi" }))).toBe("");
    expect(h.db.movements.length).toBe(n + 4);
    expect(h.db.stockOperations.length).toBe(ops + 2);
    const created = h.db.movements.slice(-4);
    expect(created.every((m) => m.operationKey.startsWith("affcons:ac-multi:"))).toBe(true);
    expect(created.filter((m) => m.type === "scarico_cantiere").every((m) => m.employeeId === EMP.giuseppe && m.userId === USER.admin)).toBe(true);
    // ripetizione identica: nessun movimento; una riga diversa: errore e nulla registrato
    expect(h.run(assignAndConsume, { values: v, operationKey: "ac-multi" }).ok).toBe(true);
    expect(h.run(assignAndConsume, { values: { ...v, lines: [v.lines[0]] }, operationKey: "ac-multi" }).ok).toBe(false);
    // una riga non valida annulla tutta l'operazione
    const bad = { ...v, lines: [{ productId: CEMENTO, quantity: 1 }, { productId: p(2), quantity: 1e9 }] };
    expect(h.run(assignAndConsume, { values: bad, operationKey: "ac-bad" }).ok).toBe(false);
    expect(h.db.movements.length).toBe(n + 4);
    expect(h.db.stockOperations.length).toBe(ops + 2);
  });
});

describe("0017 — employee_id solo per i consumi; user_id = chi esegue", () => {
  let h: ReturnType<typeof harness>;
  let siteWh = "";
  beforeEach(() => {
    h = harness();
    siteWh = entrustToSite(h, SITE.villa, CEMENTO, 10);
  });
  const op = (over: Partial<StockOperationInput>): StockOperationInput => ({ kind: "consumo", fromWarehouseId: siteWh, toWarehouseId: null, siteId: SITE.villa, supplierId: null, employeeId: null, adjustment: null, note: "", reason: "", documentRef: "", lines: [{ productId: CEMENTO, quantity: 1 }], ...over });

  it("consumo: capocantiere con un collega → errore (negativo); a suo nome → user_id ed employee_id suoi (positivo)", () => {
    const n = h.db.movements.length;
    expect(errorOf(h.run(registerStockOperation, { values: op({ employeeId: EMP.giuseppe }), operationKey: "n1" }, USER.luca))).toMatch(/che hai usato tu/);
    expect(errorOf(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: CEMENTO, quantity: 1, note: "", employeeId: EMP.giuseppe }, operationKey: "n2" }, USER.luca))).toMatch(/che hai usato tu/);
    expect(h.db.movements.length).toBe(n);
    expect(errorOf(h.run(registerStockOperation, { values: op({}), operationKey: "p1" }, USER.luca))).toBe("");
    expect(h.db.movements.at(-1)).toMatchObject({ userId: USER.luca, employeeId: EMP.luca });
  });

  it("rientro (non consumo): il capocantiere indica il responsabile della squadra; user_id resta il capocantiere", () => {
    const back = op({ kind: "rientro", toWarehouseId: WH.central, siteId: null, employeeId: EMP.giuseppe });
    expect(errorOf(h.run(registerStockOperation, { values: back, operationKey: "r1" }, USER.luca))).toBe("");
    expect(h.db.movements.at(-1)).toMatchObject({ type: "rientro", userId: USER.luca });
  });

  it("resi del rapportino: sempre l'utilizzatore originale, user_id = chi invia (anche se il titolare ha cambiato i presenti)", () => {
    const line: ReportMaterialLine = { id: "r-1", productId: CEMENTO, quantity: 4, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null };
    const saved = h.run(saveReportDraft, { values: values([line]), photos: [] }, USER.luca);
    const id = saved.ok ? saved.value.id : "";
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    expect(h.run(rejectReport, { id, reason: "Ricontrolla le quantità" }).ok).toBe(true);
    // Giuseppe non è più tra i presenti, la riga è ridotta a 1: il reso resta a nome di Giuseppe
    const r = h.db.dailyReports.find((x) => x.id === id)!;
    const reduced = { ...values(r.materials.map((m) => ({ ...m, quantity: 1 }))), workers: [{ employeeId: EMP.davide, hours: 8 }] };
    expect(errorOf(h.run(saveReportDraft, { id, values: reduced, photos: [] }, USER.luca))).toBe("");
    expect(errorOf(h.run(submitReport, { id }, USER.luca))).toBe("");
    const reso = h.db.movements.filter((m) => m.sourceId === id && m.type === "reso_cantiere");
    expect(reso).toHaveLength(1);
    expect(reso[0]).toMatchObject({ quantity: 3, employeeId: EMP.giuseppe, userId: USER.luca, toWarehouseId: siteWh });
    // negativo: il client non può spostare l'utilizzatore di una riga scaricata
    expect(h.run(rejectReport, { id, reason: "Ricontrolla ancora" }).ok).toBe(true);
    const r2 = h.db.dailyReports.find((x) => x.id === id)!;
    expect(h.run(saveReportDraft, { id, values: { ...reduced, materials: r2.materials.map((m) => ({ ...m, employeeId: EMP.davide })) }, photos: [] }, USER.luca).ok).toBe(false);
  });
});
