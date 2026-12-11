import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { DailyReport, DemoDatabase, DemoUser, ReportMaterialLine, ReportWorker, ReportWorkLine } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { confirmWorkEntry, importableWorkEntries, registerWork, type WorkEntryInput } from "@/features/worker/service";
import { rejectReport, saveReportDraft, submitReport } from "@/features/reports/service";
import {
  applyImportPlan,
  applyRemovalPlan,
  planWorkEntryImport,
  planWorkEntryRemoval,
  type ImportedLines,
  type ImportFormAdapter,
} from "@/features/reports/work-entry-import";
import type { ReportInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
import { entrustToSite } from "./helpers/entrust";

/**
 * Importazione delle registrazioni degli operai nel rapportino: la logica usata dal form
 * (`report-form.tsx`) e il flusso completo fino al magazzino.
 * Scenario: l'operaio dichiara 4 sacchi di cemento (p(1) = Cemento Portland 42,5R).
 */

const NOW = new Date("2026-12-03T10:00:00");
const CEMENTO = p(1);
let counter = 0;
const newId = () => `line-${++counter}`;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `id-${++counter}` });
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

/** Form in memoria con la stessa semantica dei metodi di react-hook-form usati dal componente. */
function memoryForm(values: ReportInput) {
  const v: ReportInput = structuredClone(values);
  const adapter: ImportFormAdapter = {
    removeWorks: (idx) => (v.works = v.works.filter((_, i) => !idx.includes(i))),
    appendWork: (line: ReportWorkLine) => v.works.push(line),
    appendMaterial: (line: ReportMaterialLine) => v.materials.push(line),
    removeMaterials: (idx) => (v.materials = v.materials.filter((_, i) => !idx.includes(i))),
    setWorkerHours: (i, hours) => (v.workers[i] = { ...v.workers[i], hours }),
    appendWorker: (w: ReportWorker) => v.workers.push(w),
    removeWorker: (i) => (v.workers = v.workers.filter((_, j) => j !== i)),
    setProblems: (text) => (v.problems = text),
  };
  return { values: v, adapter };
}

/** Valori iniziali di un nuovo rapportino, come in `report-form.tsx` (una riga lavorazione vuota). */
const newReportValues = (): ReportInput => ({
  siteId: SITE.villa,
  date: "2026-12-03",
  weather: "sereno",
  temperature: null,
  workers: [],
  works: [{ id: "empty-work", description: "", activityId: null, quantity: null, unit: "" }],
  materials: [],
  problems: "",
  delays: "",
  incident: { occurred: false, description: "" },
  notes: "",
  photoIds: [],
});

/** Valori di un rapportino salvato riaperto in modifica. */
const reopened = (r: DailyReport): ReportInput => ({
  siteId: r.siteId,
  date: r.date,
  weather: r.weather,
  temperature: r.temperature,
  workers: r.workers.map((w) => ({ ...w })),
  works: r.works.map((w) => ({ ...w })),
  materials: r.materials.map((m) => ({ ...m })),
  problems: r.problems,
  delays: r.delays,
  incident: { ...r.incident },
  notes: r.notes,
  photoIds: [...r.photoIds],
});

const snapshot = (v: ReportInput) => ({ works: v.works, workers: v.workers, problems: v.problems, photoIds: v.photoIds });

describe("Importazione dei lavori degli operai nel rapportino", () => {
  let h: ReturnType<typeof harness>;
  let siteWh = "";
  const activity = () => h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
  const entryInput = (over: Partial<WorkEntryInput> = {}): WorkEntryInput => ({
    activityId: activity().id,
    progress: 70,
    hours: 6,
    description: "Posati blocchi forati piano terra lato nord",
    materials: [{ productId: CEMENTO, quantity: 4 }],
    warehouseId: siteWh,
    photos: [],
    notes: "",
    operationKey: `op-${++counter}`,
    ...over,
  });
  /** L'operaio registra e il capocantiere conferma: restituisce la registrazione confermata. */
  const confirmedEntry = (over: Partial<WorkEntryInput> = {}) => {
    const res = h.run(registerWork, entryInput(over), USER.giuseppe);
    expect(res.ok).toBe(true);
    const id = res.ok ? res.value.id : "";
    expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(true);
    return h.db.workEntries.find((w) => w.id === id)!;
  };
  const cementLines = (v: ReportInput) => v.materials.filter((m) => m.productId === CEMENTO);
  const reportMovements = (reportId: string) => h.db.movements.filter((m) => m.sourceId === reportId);

  beforeEach(() => {
    h = harness();
    // 0017: il materiale del lavoro viene dal magazzino del cantiere, dopo l'affidamento.
    siteWh = entrustToSite(h, SITE.villa, CEMENTO, 10);
  });

  it("un lavoro con 4 sacchi di cemento genera una sola riga da 4 sacchi, senza toccare il magazzino", () => {
    const e = confirmedEntry();
    const movements0 = h.db.movements.length;
    const form = memoryForm(newReportValues());
    const plan = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(plan, form.adapter);

    expect(plan.freshIds).toEqual([e.id]);
    expect(plan.linkedIds).toEqual([e.id]);
    expect(cementLines(form.values)).toHaveLength(1);
    expect(form.values.materials).toEqual([
      { id: expect.any(String), productId: CEMENTO, quantity: 4, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
    ]);
    // la riga lavorazione vuota iniziale è sostituita dalla lavorazione importata
    expect(form.values.works).toHaveLength(1);
    expect(form.values.works[0]).toMatchObject({ activityId: activity().id });
    expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 6 }]);
    expect(plan.imported[e.id]).toMatchObject({ materialLineIds: [form.values.materials[0].id], hours: 6, employeeId: EMP.giuseppe });
    // il piano è solo calcolo: nessun movimento
    expect(h.db.movements.length).toBe(movements0);
  });

  it("reimportazione: un lavoro già collegato, o ripetuto nella stessa richiesta, non aggiunge righe", () => {
    const e = confirmedEntry();
    const form = memoryForm(newReportValues());
    // stessa registrazione due volte nella stessa richiesta: una sola riga
    const first = planWorkEntryImport(h.db, [e, e], snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(first, form.adapter);
    expect(cementLines(form.values)).toHaveLength(1);
    expect(first.linkedIds).toEqual([e.id]);

    // seconda importazione con il lavoro già collegato: nessuna modifica
    const again = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: first.linkedIds, detached: [] }, newId);
    expect(again.noop).toBe(true);
    applyImportPlan(again, form.adapter);
    expect(cementLines(form.values)).toHaveLength(1);
    expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 6 }]);
  });

  it("rimozione e reinserimento nella stessa sessione: le righe si tolgono e tornano una volta sola", () => {
    const e = confirmedEntry();
    const form = memoryForm(newReportValues());
    const plan = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(plan, form.adapter);
    let imported: Record<string, ImportedLines> = { ...plan.imported };

    const removal = planWorkEntryRemoval(e.id, imported, form.values, plan.linkedIds);
    expect(removal.detach).toBe(false);
    applyRemovalPlan(removal, form.adapter);
    expect(form.values.materials).toEqual([]);
    expect(form.values.workers).toEqual([]);
    expect(removal.linkedIds).toEqual([]);
    imported = {};

    const back = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: removal.linkedIds, detached: [] }, newId);
    applyImportPlan(back, form.adapter);
    expect(cementLines(form.values)).toHaveLength(1);
    expect(cementLines(form.values)[0].quantity).toBe(4);
    expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 6 }]);
  });

  it("rapportino riaperto: togliere e reinserire un lavoro già salvato lo ricollega senza duplicare le righe", () => {
    const e = confirmedEntry();
    const form = memoryForm(newReportValues());
    const plan = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(plan, form.adapter);
    const saved = h.run(saveReportDraft, { values: form.values, photos: [], workEntryIds: plan.linkedIds }, USER.luca);
    expect(saved.ok).toBe(true);
    const reportId = saved.ok ? saved.value.id : "";

    // riapertura: le righe di quel lavoro non sono "di questa sessione"
    const report = h.db.dailyReports.find((r) => r.id === reportId)!;
    const edit = memoryForm(reopened(report));
    const removal = planWorkEntryRemoval(e.id, {}, edit.values, report.workEntryIds ?? []);
    expect(removal.detach).toBe(true);
    applyRemovalPlan(removal, edit.adapter);
    expect(cementLines(edit.values)).toHaveLength(1); // le righe restano

    const relink = planWorkEntryImport(h.db, [e], snapshot(edit.values), { linkedIds: removal.linkedIds, detached: [e.id] }, newId);
    expect(relink.relinkedIds).toEqual([e.id]);
    expect(relink.freshIds).toEqual([]);
    expect(relink.notice).toContain("non sono state aggiunte di nuovo");
    applyImportPlan(relink, edit.adapter);
    expect(cementLines(edit.values)).toHaveLength(1);
    expect(edit.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 6 }]);
    expect(relink.linkedIds).toEqual([e.id]);
    expect(relink.detached).toEqual([]);
  });

  it("ore: un lavoro di chi è già in squadra somma le ore e la rimozione le toglie", () => {
    const e = confirmedEntry({ hours: 3 });
    const start = { ...newReportValues(), workers: [{ employeeId: EMP.giuseppe, hours: 4 }] };
    const form = memoryForm(start);
    const plan = planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(plan, form.adapter);
    expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 7 }]);
    expect(plan.notice).toContain("4 h + 3 h = 7 h");
    applyRemovalPlan(planWorkEntryRemoval(e.id, plan.imported, form.values, plan.linkedIds), form.adapter);
    expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 4 }]);
  });

  it("0017: un lavoro dal magazzino fisso si importa come riga storica «Dal magazzino», che l'invio rifiuta", () => {
    // 0018: un lavoro nuovo dal magazzino fisso è rifiutato già alla registrazione…
    expect(h.run(registerWork, entryInput({ warehouseId: WH.central, operationKey: "fisso-nuovo" }), USER.giuseppe).ok).toBe(false);
    // …ma un lavoro storico (registrato prima della 0018) può ancora averlo: lo simuliamo sui dati.
    const e = confirmedEntry();
    e.warehouseId = WH.central;
    const form = memoryForm(newReportValues());
    applyImportPlan(planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId), form.adapter);
    expect(form.values.materials).toEqual([{ id: expect.any(String), productId: CEMENTO, quantity: 4, source: "magazzino", warehouseId: WH.central, movementId: null }]);
    const saved = h.run(saveReportDraft, { values: form.values, photos: [], workEntryIds: [e.id] }, USER.luca);
    expect(saved.ok).toBe(true);
    const movements0 = h.db.movements.length;
    const sent = h.run(submitReport, { id: saved.ok ? saved.value.id : "" }, USER.luca);
    expect(sent.ok).toBe(false);
    if (!sent.ok) expect(sent.error).toMatch(/Sostituisci la riga con materiale affidato/);
    expect(h.db.movements.length).toBe(movements0);
  });

  it("flusso completo: registrazione → conferma → importazione → salvataggi → invio = un solo movimento da 4 sacchi", () => {
    const stock0 = getStock(h.db, CEMENTO, siteWh);
    const movements0 = h.db.movements.length;

    // 1-2. l'operaio registra 4 sacchi, il capocantiere conferma: nessun movimento
    const e = confirmedEntry();
    expect(h.db.movements.length).toBe(movements0);
    expect(importableWorkEntries(h.db, SITE.villa).map((w) => w.id)).toEqual([e.id]);

    // 3. importazione nel nuovo rapportino, con la logica del form
    const form = memoryForm(newReportValues());
    const plan = planWorkEntryImport(h.db, importableWorkEntries(h.db, SITE.villa), snapshot(form.values), { linkedIds: [], detached: [] }, newId);
    applyImportPlan(plan, form.adapter);
    const saved = h.run(saveReportDraft, { values: form.values, photos: [], workEntryIds: plan.linkedIds }, USER.luca);
    expect(saved.ok).toBe(true);
    const reportId = saved.ok ? saved.value.id : "";
    expect(importableWorkEntries(h.db, SITE.villa)).toHaveLength(0);

    // 4. salvataggi ripetuti, anche dopo una reimportazione dal rapportino riaperto: nessun movimento, nessuna riga in più
    for (let i = 0; i < 3; i++) {
      const report = h.db.dailyReports.find((r) => r.id === reportId)!;
      const edit = memoryForm(reopened(report));
      const re = planWorkEntryImport(h.db, importableWorkEntries(h.db, SITE.villa, reportId), snapshot(edit.values), { linkedIds: report.workEntryIds ?? [], detached: [] }, newId);
      expect(re.noop).toBe(true);
      applyImportPlan(re, edit.adapter);
      expect(h.run(saveReportDraft, { id: reportId, values: edit.values, photos: [], workEntryIds: report.workEntryIds }, USER.luca).ok).toBe(true);
    }
    expect(cementLines(h.db.dailyReports.find((r) => r.id === reportId)!)).toHaveLength(1);
    expect(h.db.movements.length).toBe(movements0);

    // 5. invio: un solo movimento, di 4 sacchi
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(reportMovements(reportId)).toHaveLength(1);
    expect(reportMovements(reportId)[0]).toMatchObject({ productId: CEMENTO, quantity: 4, type: "scarico_cantiere", fromWarehouseId: siteWh });
    expect(h.db.movements.length).toBe(movements0 + 1);
    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 4);

    // 6. secondo invio: nessun nuovo movimento
    h.run(submitReport, { id: reportId }, USER.luca);
    expect(h.db.movements.length).toBe(movements0 + 1);

    // 7. lo stesso lavoro non entra in un secondo rapportino
    expect(importableWorkEntries(h.db, SITE.villa)).toHaveLength(0);
    const other = memoryForm({ ...newReportValues(), date: "2026-12-02" });
    const otherPlan = planWorkEntryImport(h.db, importableWorkEntries(h.db, SITE.villa), snapshot(other.values), { linkedIds: [], detached: [] }, newId);
    expect(otherPlan.noop).toBe(true);
    expect(h.run(saveReportDraft, { values: other.values, photos: [], workEntryIds: [e.id] }, USER.luca).ok).toBe(false);

    // 8. rapportino respinto, lavoro tolto e reinserito, reinvio: nessun nuovo movimento
    expect(h.run(rejectReport, { id: reportId, reason: "Ricontrolla" }, USER.admin).ok).toBe(true);
    const back = h.db.dailyReports.find((r) => r.id === reportId)!;
    const edit = memoryForm(reopened(back));
    const removal = planWorkEntryRemoval(e.id, {}, edit.values, back.workEntryIds ?? []);
    applyRemovalPlan(removal, edit.adapter);
    const relink = planWorkEntryImport(h.db, importableWorkEntries(h.db, SITE.villa, reportId), snapshot(edit.values), { linkedIds: removal.linkedIds, detached: [e.id] }, newId);
    applyImportPlan(relink, edit.adapter);
    expect(cementLines(edit.values)).toHaveLength(1);
    expect(h.run(saveReportDraft, { id: reportId, values: edit.values, photos: [], workEntryIds: relink.linkedIds }, USER.luca).ok).toBe(true);
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(reportMovements(reportId)).toHaveLength(1);
    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 4);

    // 9. modifica della quantità a 5: solo la rettifica di +1
    expect(h.run(rejectReport, { id: reportId, reason: "Erano 5" }, USER.admin).ok).toBe(true);
    const r2 = h.db.dailyReports.find((r) => r.id === reportId)!;
    const changed = reopened(r2);
    changed.materials = changed.materials.map((m) => (m.productId === CEMENTO ? { ...m, quantity: 5 } : m));
    h.run(saveReportDraft, { id: reportId, values: changed, photos: [], workEntryIds: r2.workEntryIds }, USER.luca);
    expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
    expect(reportMovements(reportId)).toHaveLength(2);
    expect(reportMovements(reportId)[1]).toMatchObject({ productId: CEMENTO, quantity: 1 });
    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 5);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("report-form.tsx usa la logica verificata: importazione e rimozione passano da questi piani", () => {
    const source = readFileSync(fileURLToPath(new URL("../src/components/rapportini/report-form.tsx", import.meta.url)), "utf8");
    expect(source).toMatch(/from "@\/features\/reports\/work-entry-import"/);
    const importBody = source.slice(source.indexOf("const importEntries"), source.indexOf("const removeEntry"));
    expect(importBody).toContain("planWorkEntryImport(");
    expect(importBody).toContain("applyImportPlan(plan, formAdapter)");
    expect(importBody).toContain("{ linkedIds, detached }");
    const removeBody = source.slice(source.indexOf("const removeEntry"), source.indexOf("// Registrazioni preselezionate"));
    expect(removeBody).toContain("planWorkEntryRemoval(");
    expect(removeBody).toContain("applyRemovalPlan(plan, formAdapter)");
    // nessuna riga materiale costruita a mano dalle registrazioni fuori dal piano
    expect(source).not.toMatch(/e\.materials\.map/);
    // sia il pulsante di importazione sia la preselezione da "Lavori degli operai" usano importEntries
    expect(source).toContain("onImport={importEntries}");
    expect(source).toContain("onRemove={removeEntry}");
    expect(source).toMatch(/if \(available\.length\) importEntries\(available\)/);
  });
});
