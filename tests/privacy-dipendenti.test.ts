/**
 * Migrazione 0011 vista dall'app: chi non è titolare legge solo il personale dei suoi cantieri, senza stato, data di
 * assunzione e note (solo `availability`), e conosce gli altri solo per nome (`people_directory()`, `db.people`).
 * `viewAs` riproduce ciò che il database restituisce a capocantiere e operaio.
 */
import { describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser, Employee, StockOperationKind } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { employeeName } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { visibleSiteIds } from "@/lib/permissions";
import {
  assigneeOptions,
  availabilityFromStatus,
  availabilityOf,
  canBeAssignee,
  matchesEmployeeStatus,
  reportWorkerOptions,
} from "@/lib/domain/people";
import { saveReportDraft } from "@/features/reports/service";
import { createActivity, updateActivity } from "@/features/activities/service";
import { registerStockOperation } from "@/features/inventory/operations";
import { createWarehouse } from "@/features/inventory/warehouses";
import type { ActivityInput, ReportInput, StockOperationInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;
const cement = p(1);

const ctx = (db: DemoDatabase, userId: string): ActionContext => ({
  user: db.users.find((u) => u.id === userId) as DemoUser,
  now: NOW,
  newId: () => `priv-${++counter}`,
});
const run = <I, T>(db: DemoDatabase, action: Action<I, T>, input: I, userId: string) => action(db, input, ctx(db, userId));
const error = (res: { ok: true } | { ok: false; error: string }) => (res.ok ? "" : res.error);

/** Dati come li legge dal database chi non è titolare dopo la 0011 (l'elenco dei nomi resta completo). */
function viewAs(full: DemoDatabase, userId: string): DemoDatabase {
  const user = full.users.find((u) => u.id === userId) as DemoUser;
  const sites = visibleSiteIds(full, user);
  const people = [
    ...full.users.map((u) => ({ profileId: u.id, employeeId: u.employeeId, displayName: u.fullName, role: u.role })),
    ...full.employees
      .filter((e) => !full.users.some((u) => u.employeeId === e.id))
      .map((e) => ({ profileId: null, employeeId: e.id, displayName: `${e.firstName} ${e.lastName}`, role: null })),
  ];
  const visible = (e: Employee) =>
    user.role === "admin" || e.id === user.employeeId || (user.role === "capocantiere" && e.siteId !== null && sites !== null && sites.has(e.siteId));
  return {
    ...full,
    employees: full.employees
      .filter(visible)
      .map((e) => ({ ...e, status: null, notes: null, hireDate: "", hourlyCost: null, availability: availabilityFromStatus(e.status!) })),
    people,
  };
}

const report = (workers: string[]): ReportInput => ({
  siteId: SITE.villa,
  date: "2026-12-03",
  weather: "sereno",
  temperature: 10,
  workers: workers.map((employeeId) => ({ employeeId, hours: 8 })),
  works: [],
  materials: [],
  problems: "",
  delays: "",
  incident: { occurred: false, description: "" },
  notes: "",
  photoIds: [],
});

const activity = (siteId: string, assigneeId: string | null): ActivityInput => ({
  siteId,
  title: "Attività di prova",
  category: "varie",
  description: "",
  assigneeId,
  startDate: "2026-12-03",
  dueDate: "2026-12-10",
  status: "da_iniziare",
  priority: "media",
  progress: 0,
  plannedHours: 0,
  actualHours: 0,
  notes: "",
});

describe("Disponibilità dei dipendenti (0011)", () => {
  it("ferie e malattia diventano entrambe «assente»; lo stato, se leggibile, ha la precedenza", () => {
    expect(availabilityFromStatus("ferie")).toBe("assente");
    expect(availabilityFromStatus("malattia")).toBe("assente");
    expect(availabilityOf({ status: null, availability: "non_attivo" })).toBe("non_attivo");
    expect(availabilityOf({ status: "attivo", availability: "assente" })).toBe("attivo");
    const hidden = { status: null, availability: "assente" } as unknown as Employee;
    expect(matchesEmployeeStatus(hidden, "malattia")).toBe(true);
    expect(matchesEmployeeStatus(hidden, "ferie")).toBe(true);
    expect(matchesEmployeeStatus(hidden, "attivo")).toBe(false);
  });

  it("capocantiere e operaio non hanno stato, data di assunzione né note; i nomi degli altri dall'elenco", () => {
    const full = createDemoDatabase(NOW);
    for (const who of [USER.luca, USER.giuseppe]) {
      const db = viewAs(full, who);
      expect(db.employees.every((e) => e.status === null && e.notes === null && e.hireDate === "")).toBe(true);
      expect(employeeName(db, EMP.paolo)).toMatch(/^Paolo /);
    }
    expect(viewAs(full, USER.giuseppe).employees.map((e) => e.id)).toEqual([EMP.giuseppe]);
    expect(viewAs(full, USER.luca).employees.some((e) => e.id === EMP.paolo)).toBe(false);
  });
});

describe("Rapportino: operai di altri cantieri (prestito) dall'elenco dei nomi", () => {
  it("il capocantiere sceglie e salva un operaio che non vede tra i dipendenti", () => {
    const db = viewAs(createDemoDatabase(NOW), USER.luca);
    const options = reportWorkerOptions(db);
    expect(options.find((o) => o.id === EMP.paolo)).toMatchObject({ otherSite: true });
    expect(options.find((o) => o.id === EMP.giuseppe)).toMatchObject({ otherSite: false });
    expect(error(run(db, saveReportDraft, { values: report([EMP.giuseppe, EMP.paolo]), photos: [] }, USER.luca))).toBe("");
  });

  it("persona sconosciuta o non attiva: rifiutata", () => {
    const full = createDemoDatabase(NOW);
    const db = viewAs(full, USER.luca);
    expect(error(run(db, saveReportDraft, { values: report(["sconosciuto"]), photos: [] }, USER.luca))).toMatch(/non trovato/);
    const inactive = { ...db, employees: db.employees.map((e) => (e.id === EMP.davide ? { ...e, availability: "non_attivo" as const } : e)) };
    expect(reportWorkerOptions(inactive).some((o) => o.id === EMP.davide)).toBe(false);
    expect(error(run(inactive, saveReportDraft, { values: report([EMP.davide]), photos: [] }, USER.luca))).toMatch(/non è attivo/);
  });
});

describe("Assegnatario delle attività: solo chi può accedere al cantiere", () => {
  it("personale del cantiere o suo capocantiere; non chi lavora altrove", () => {
    const db = viewAs(createDemoDatabase(NOW), USER.luca);
    expect(canBeAssignee(db, EMP.davide, SITE.villa)).toBe(true);
    expect(canBeAssignee(db, EMP.luca, SITE.bianchi)).toBe(true);
    expect(canBeAssignee(db, EMP.giuseppe, SITE.bianchi)).toBe(false);
    expect(assigneeOptions(db, SITE.capannone).map((e) => e.id).sort()).toEqual([EMP.luca, EMP.matteo, EMP.stefano].sort());
    expect(error(run(db, createActivity, activity(SITE.villa, EMP.davide), USER.luca))).toBe("");
    expect(error(run(db, createActivity, activity(SITE.bianchi, EMP.giuseppe), USER.luca))).toMatch(/cantiere dell'attività/);
  });

  it("le attività esistenti si modificano se assegnatario e cantiere non cambiano (anche se fuori regola)", () => {
    const full = createDemoDatabase(NOW);
    const legacy = full.activities.find((a) => a.siteId === SITE.bianchi && a.assigneeId === EMP.giuseppe)!;
    expect(legacy).toBeDefined();
    const values: ActivityInput = { ...activity(legacy.siteId, legacy.assigneeId), title: legacy.title, notes: "aggiornata" };
    expect(error(run(full, updateActivity, { id: legacy.id, values }, USER.luca))).toBe("");
    expect(error(run(full, updateActivity, { id: legacy.id, values: { ...values, assigneeId: EMP.paolo } }, USER.luca))).toMatch(/cantiere dell'attività/);
  });
});

describe("Magazzino: persone di altri cantieri senza errori di validazione", () => {
  /** Magazzini temporanei e giacenze preparati dal titolare sui dati completi, poi la vista del capocantiere. */
  function setup() {
    let full = createDemoDatabase(NOW);
    const make = (code: string, siteId: string, responsible: string) => {
      const res = run(full, createWarehouse, { name: code, code, kind: "squadra", address: "", responsibleEmployeeId: responsible, plate: null, siteId, equipmentId: null }, USER.admin);
      if (!res.ok) throw new Error(res.error);
      full = res.db;
      return res.value;
    };
    // Squadra sul Capannone (cantiere di Luca) affidata a Paolo, che lavora sul Condominio (cantiere di Andrea).
    const squadra = make("SQ-PRESTITO", SITE.capannone, EMP.paolo);
    const res = run(full, registerStockOperation, {
      values: op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: squadra, lines: [{ productId: cement, quantity: 10 }] }),
      operationKey: `k-${++counter}`,
    }, USER.admin);
    if (!res.ok) throw new Error(res.error);
    full = res.db;
    return { full, squadra, luca: viewAs(full, USER.luca) };
  }
  const op = (kind: StockOperationKind, v: Partial<StockOperationInput>): StockOperationInput => ({
    kind, fromWarehouseId: null, toWarehouseId: null, siteId: null, supplierId: null, employeeId: null, adjustment: null,
    note: "", reason: "", documentRef: "", lines: [{ productId: cement, quantity: 1 }], ...v,
  });
  const send = (db: DemoDatabase, v: StockOperationInput, userId: string) =>
    run(db, registerStockOperation, { values: v, operationKey: `k-${++counter}` }, userId);

  it("consumo: con il nome di un operaio di un altro cantiere (dall'elenco)", () => {
    const { luca, squadra } = setup();
    expect(luca.employees.some((e) => e.id === EMP.paolo)).toBe(false);
    // 0017: il capocantiere consuma solo a suo nome, e solo da temporanei di persone autorizzate sul cantiere.
    // Paolo è assegnato al Condominio: la sua squadra non è ammessa per il Capannone, nemmeno con un nome dall'elenco.
    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: EMP.paolo }), USER.luca))).toMatch(/che hai usato tu/);
    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: "sconosciuto" }), USER.luca))).toMatch(/che hai usato tu/);
    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone }), USER.luca))).toMatch(/puoi usare solo/i);
  });

  it("rientro: dalla squadra con responsabile di un altro cantiere", () => {
    const { luca, squadra } = setup();
    expect(error(send(luca, op("rientro", { fromWarehouseId: squadra, toWarehouseId: WH.central, employeeId: EMP.paolo }), USER.luca))).toBe("");
  });

  it("reso da cantiere: invariato per il capocantiere", () => {
    const { luca } = setup();
    expect(error(send(luca, op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: p(13), quantity: 1 }] }), USER.luca))).toBe("");
  });

  it("affidamento: resta del titolare; con dati completi il responsabile di un altro cantiere è accettato", () => {
    const { full, luca, squadra } = setup();
    expect(send(luca, op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: squadra }), USER.luca).ok).toBe(false);
    expect(error(send(full, op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: squadra }), USER.admin))).toBe("");
  });
});
