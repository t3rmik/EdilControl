import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser, Unit } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { committedToSites, getStock, incomingFromOrders, openRequestLines } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { ceilToUnit, fitsUnitPrecision, quantityError } from "@/lib/domain/quantity";
import { createProduct, registerConsumption, registerManualMovement } from "@/features/inventory/service";
import { approveRequest, closeRequestResidual, createOrderFromRequest, createRequest, deliverRequest } from "@/features/procurement/requests";
import { closeOrderResidual, createOrder, orderOpenValue, receiveOrder, setOrderStatus } from "@/features/procurement/orders";
import { saveReportDraft, submitReport } from "@/features/reports/service";
import { registerWork } from "@/features/worker/service";
import {
  deliveredNotDeclaredForLines,
  otherUnloadsSince,
  reportUnloadsOnDay,
  siteDeliveredBalance,
} from "@/features/reports/direct-unload-check";
import { productSchema, requestFormSchema, type ReportInput } from "@/lib/validation/schemas";
import { EMP, SITE, SUP, USER, WH, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");
const TODAY = "2026-12-03";
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `rp-${++counter}` });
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

const cement = p(1); // sacchi (interi)
const bricks = p(4); // pz (interi)
const sand = p(6); // t (2 decimali)
const anchors = p(10); // conf (interi)
const cable = p(11); // m (1 decimale)
const paint = p(15); // l (1 decimale)

const errorOf = (res: { ok: boolean; error?: string }) => (res.ok ? "" : res.error ?? "");

// ---------------------------------------------------------------------------
// Chiusura dei residui
// ---------------------------------------------------------------------------

import { entrustToSite } from "./helpers/entrust";

describe("Chiusura del residuo di una richiesta consegnata in parte", () => {
  let h: ReturnType<typeof harness>;
  let id = "";
  const req = () => h.db.materialRequests.find((r) => r.id === id)!;

  beforeEach(() => {
    h = harness();
    const created = h.run(
      createRequest,
      {
        siteId: SITE.villa,
        neededBy: "2026-12-10",
        priority: "media",
        items: [
          { productId: cement, quantityRequested: 20, note: "" },
          { productId: bricks, quantityRequested: 100, note: "" },
        ],
        notes: "",
      },
      USER.luca,
    );
    id = created.ok ? created.value : "";
    h.run(approveRequest, { id, quantities: {} });
  });

  it("prima di una consegna non si chiude: si annulla", () => {
    const res = h.run(closeRequestResidual, { id, itemIds: [req().items[0].id], reason: "Non serve più", operationKey: "c0" }, USER.luca);
    expect(errorOf(res)).toMatch(/annulla la richiesta/);
  });

  it("chiude il residuo senza movimenti, conserva quantità e storico, poi la richiesta è «Chiusa»", () => {
    const [c, b] = req().items;
    expect(h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: c.id, quantity: 12 }, { itemId: b.id, quantity: 100 }], note: "", operationKey: "d1" }).ok).toBe(true);
    expect(req().status).toBe("parzialmente_consegnata");

    const movements = h.db.movements.length;
    const stock = getStock(h.db, cement, WH.central);
    const res = h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Il cantiere ha finito il getto", operationKey: "close-1" }, USER.luca);
    expect(res.ok).toBe(true);

    const after = req();
    expect(after.status).toBe("chiusa");
    expect(after.items[0]).toMatchObject({ quantityRequested: 20, quantityApproved: 20, quantityDelivered: 12, quantityClosed: 8 });
    expect(after.closures).toEqual([{ id: "close-1", date: expect.any(String), userId: USER.luca, reason: "Il cantiere ha finito il getto", lines: [{ itemId: c.id, quantity: 8 }] }]);
    expect(after.history.at(-1)!.label).toContain("Il cantiere ha finito il getto");
    expect(after.deliveries).toHaveLength(1);
    // Nessun movimento, nessun cambio di giacenza.
    expect(h.db.movements.length).toBe(movements);
    expect(getStock(h.db, cement, WH.central)).toBe(stock);
    // Il residuo chiuso non è più «da consegnare».
    expect(committedToSites(h.db).get(cement) ?? 0).toBe(committedToSites(createDemoDatabase(NOW)).get(cement) ?? 0);
    expect(openRequestLines(h.db, cement).some((l) => l.request.id === id)).toBe(false);
    // Il titolare riceve l'avviso; la richiesta non accetta altre consegne.
    expect(h.db.notifications[0]).toMatchObject({ audience: ["admin"], href: `/richieste/${id}` });
    expect(errorOf(h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: c.id, quantity: 1 }], note: "", operationKey: "d2" }))).toMatch(/già chiusa/);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("stessa chiave: nessuna seconda chiusura; motivo e righe controllati", () => {
    const [c] = req().items;
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: c.id, quantity: 5 }], note: "", operationKey: "d1" });
    expect(errorOf(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "no", operationKey: "k" }, USER.luca))).toMatch(/motivo/);
    expect(errorOf(h.run(closeRequestResidual, { id, itemIds: [], reason: "Non serve più", operationKey: "k" }, USER.luca))).toMatch(/almeno una riga/);
    expect(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Non serve più", operationKey: "k" }, USER.luca).ok).toBe(true);
    const again = h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Non serve più", operationKey: "k" }, USER.luca);
    expect(again.ok && again.duplicate).toBe(true);
    expect(req().closures).toHaveLength(1);
    expect(req().items[0].quantityClosed).toBe(15);
  });

  it("chiusura parziale: la richiesta resta aperta, la consegna del resto la chiude come «Chiusa»", () => {
    const [c, b] = req().items;
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: c.id, quantity: 10 }], note: "", operationKey: "d1" });
    expect(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Cemento sufficiente", operationKey: "k" }).ok).toBe(true);
    expect(req().status).toBe("parzialmente_consegnata");
    // Il residuo esclude il chiuso: l'ordine dal residuo riguarda solo i mattoni.
    const order = h.run(createOrderFromRequest, { id, supplierId: SUP.edil, expectedDate: "2026-12-12" });
    expect(order.ok).toBe(true);
    const created = h.db.purchaseOrders.find((o) => o.id === (order.ok ? order.value : ""))!;
    expect(created.items.map((it) => [it.productId, it.quantity])).toEqual([[bricks, 100]]);
    expect(h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: b.id, quantity: 100 }], note: "", operationKey: "d2" }).ok).toBe(true);
    expect(req().status).toBe("chiusa");
  });

  it("permessi: solo richiedente o titolare, e mai fuori dai propri cantieri", () => {
    const [c] = req().items;
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: c.id, quantity: 5 }], note: "", operationKey: "d1" });
    expect(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Non serve più", operationKey: "a" }, USER.giuseppe).ok).toBe(false);
    expect(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Non serve più", operationKey: "b" }, USER.andrea).ok).toBe(false);
    expect(h.run(closeRequestResidual, { id, itemIds: [c.id], reason: "Non serve più", operationKey: "c" }, USER.admin).ok).toBe(true);
    // Chiude il titolare: avviso al capocantiere del cantiere.
    expect(h.db.notifications[0]).toMatchObject({ audience: ["capocantiere"], siteId: SITE.villa });
  });
});

describe("Chiusura del residuo di un ordine ricevuto in parte", () => {
  let h: ReturnType<typeof harness>;
  let id = "";
  const order = () => h.db.purchaseOrders.find((o) => o.id === id)!;

  beforeEach(() => {
    h = harness();
    const created = h.run(createOrder, {
      supplierId: SUP.edil,
      siteId: null,
      orderDate: TODAY,
      expectedDate: "2026-12-10",
      items: [
        { productId: cement, quantity: 50, unitPrice: 6.8 },
        { productId: sand, quantity: 4.5, unitPrice: 32 },
      ],
      notes: "",
    });
    id = created.ok ? created.value : "";
    h.run(setOrderStatus, { id, status: "inviato" });
  });

  it("chiude il residuo: niente più in arrivo né valore aperto, quantità ricevute invariate", () => {
    const [c, s] = order().items;
    expect(h.run(closeOrderResidual, { id, itemIds: [c.id], reason: "Fornitore senza scorte", operationKey: "x" }).ok).toBe(false);
    expect(h.run(receiveOrder, { id, warehouseId: WH.central, ddtNumber: "DDT 1", lines: [{ itemId: c.id, quantity: 30 }, { itemId: s.id, quantity: 4.5 }], note: "", operationKey: "r1" }).ok).toBe(true);
    const incomingBefore = incomingFromOrders(h.db).get(cement) ?? 0;
    const movements = h.db.movements.length;

    expect(h.run(closeOrderResidual, { id, itemIds: [c.id], reason: "Fornitore senza scorte", operationKey: "close" }, USER.luca).ok).toBe(false);
    expect(h.run(closeOrderResidual, { id, itemIds: [c.id], reason: "Fornitore senza scorte", operationKey: "close" }).ok).toBe(true);

    expect(order().status).toBe("chiuso");
    expect(order().items[0]).toMatchObject({ quantity: 50, quantityReceived: 30, quantityClosed: 20 });
    expect(order().closures?.[0]).toMatchObject({ reason: "Fornitore senza scorte", lines: [{ itemId: c.id, quantity: 20 }] });
    expect(orderOpenValue(order())).toBe(0);
    expect(incomingFromOrders(h.db).get(cement) ?? 0).toBe(incomingBefore - 20);
    expect(h.db.movements.length).toBe(movements);
    expect(errorOf(h.run(receiveOrder, { id, warehouseId: WH.central, ddtNumber: "DDT 2", lines: [{ itemId: c.id, quantity: 1 }], note: "", operationKey: "r2" }))).toMatch(/già chiuso/);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Precisione per unità
// ---------------------------------------------------------------------------

describe("Regola unica di precisione per unità", () => {
  it("interi per pz, sacchi e confezioni; decimali dichiarati per le altre unità", () => {
    const cases: [number, Unit, boolean][] = [
      [3, "pz", true],
      [2.5, "pz", false],
      [10, "sacchi", true],
      [1.5, "sacchi", false],
      [2, "conf", true],
      [0.5, "conf", false],
      [0.25, "t", true],
      [0.255, "t", false],
      [1.15, "kg", true],
      [1.155, "kg", false],
      [0.1 + 0.2, "m2", true],
      [12.5, "m", true],
      [12.55, "m", false],
      [1.5, "l", true],
      [1.25, "l", false],
    ];
    for (const [qty, unit, ok] of cases) expect(fitsUnitPrecision(qty, unit), `${qty} ${unit}`).toBe(ok);
    expect(quantityError(0, "t")).toMatch(/maggiore di zero/);
    expect(quantityError(0, "t", { allowZero: true })).toBeNull();
    expect(quantityError(0.255, "t")).toMatch(/al massimo 2 decimali/);
    expect(quantityError(1.5, "sacchi")).toMatch(/numero intero/);
    expect(ceilToUnit(0.1 + 0.2, "t")).toBe(0.3);
    expect(ceilToUnit(2.01, "sacchi")).toBe(3);
  });

  it("i servizi rifiutano la precisione eccessiva invece di arrotondarla", () => {
    const h = harness();
    const req = (productId: string, quantityRequested: number) =>
      h.run(createRequest, { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media", items: [{ productId, quantityRequested, note: "" }], notes: "" }, USER.luca);
    expect(errorOf(req(bricks, 2.5))).toMatch(/numero intero/);
    expect(errorOf(req(sand, 0.255))).toMatch(/al massimo 2 decimali/);
    const okReq = req(sand, 2.5);
    expect(okReq.ok).toBe(true);
    const id = okReq.ok ? okReq.value : "";
    const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    expect(errorOf(h.run(approveRequest, { id, quantities: { [itemId]: 1.255 } }))).toMatch(/approvata/);
    expect(h.run(approveRequest, { id, quantities: { [itemId]: 1.25 } }).ok).toBe(true);
    expect(errorOf(h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId, quantity: 0.125 }], note: "", operationKey: "d" }))).toMatch(/consegnata/);

    const order = (productId: string, quantity: number) =>
      h.run(createOrder, { supplierId: SUP.edil, siteId: null, orderDate: TODAY, expectedDate: "2026-12-10", items: [{ productId, quantity, unitPrice: 1 }], notes: "" });
    expect(errorOf(order(anchors, 1.5))).toMatch(/numero intero/);
    expect(errorOf(order(cable, 10.25))).toMatch(/un decimale/);
    const okOrder = order(cable, 10.5);
    const orderId = okOrder.ok ? okOrder.value : "";
    h.run(setOrderStatus, { id: orderId, status: "inviato" });
    const line = h.db.purchaseOrders.find((o) => o.id === orderId)!.items[0];
    expect(errorOf(h.run(receiveOrder, { id: orderId, warehouseId: WH.central, ddtNumber: "D", lines: [{ itemId: line.id, quantity: 5.25 }], note: "", operationKey: "r" }))).toMatch(/ricevuta/);

    const manual = h.run(registerManualMovement, {
      values: { type: "carico_iniziale", productId: paint, quantity: 2.25, fromWarehouseId: null, toWarehouseId: WH.central, siteId: null, supplierId: null, adjustment: "aumento", reason: "", documentRef: "" },
      operationKey: "m",
    });
    expect(errorOf(manual)).toMatch(/un decimale/);
    const villaWh = entrustToSite(h, SITE.villa, cement, 5);
    const consumption = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: villaWh, productId: cement, quantity: 1.5, note: "" }, operationKey: "c" }, USER.luca);
    expect(errorOf(consumption)).toMatch(/numero intero/);

    const product = (unit: Unit, minStock: number) =>
      h.run(createProduct, { sku: `T-${++counter}`, name: "Prova", category: "varie", description: "", unit, minStock, unitCost: 1, supplierId: null, location: "", active: true });
    expect(errorOf(product("sacchi", 12.5))).toMatch(/scorta minima/i);
    expect(product("kg", 12.5).ok).toBe(true);
    expect(product("t", 0).ok).toBe(true);
    expect(h.db.movements.some((m) => m.operationKey.endsWith(":m") || m.operationKey === "consumo:c")).toBe(false);
  });

  it("rapportino e «Registra lavoro» usano la stessa regola", () => {
    const h = harness();
    const values = (quantity: number, productId = cement): ReportInput => ({
      siteId: SITE.villa,
      date: TODAY,
      weather: "sereno",
      temperature: null,
      workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
      works: [{ id: "w1", description: "Getto massetto", activityId: null, quantity: null, unit: "" }],
      materials: [{ id: "m1", productId, quantity, source: "magazzino", warehouseId: WH.central, movementId: null }],
      problems: "",
      delays: "",
      incident: { occurred: false, description: "" },
      notes: "",
      photoIds: [],
    });
    expect(errorOf(h.run(saveReportDraft, { values: values(2.5), photos: [] }, USER.luca))).toMatch(/numero intero/);
    expect(errorOf(h.run(saveReportDraft, { values: values(0.255, sand), photos: [] }, USER.luca))).toMatch(/al massimo 2 decimali/);
    expect(h.run(saveReportDraft, { values: values(0.25, sand), photos: [] }, USER.luca).ok).toBe(true);

    const activity = h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
    // 0018: il lavoro usa solo materiale affidato al cantiere.
    const workWh = entrustToSite(h, activity.siteId!, cement, 10);
    const work = (quantity: number) =>
      h.run(
        registerWork,
        { activityId: activity.id, progress: 60, hours: 4, description: "Posa blocchi", materials: [{ productId: cement, quantity }], warehouseId: workWh, photos: [], operationKey: `w-${quantity}` },
        USER.giuseppe,
      );
    expect(errorOf(work(2.5))).toMatch(/numero intero/);
    expect(work(3).ok).toBe(true);
  });

  it("modulo: l'errore di precisione compare sul campo della riga", () => {
    const units: Record<string, Unit> = { [bricks]: "pz", [sand]: "t" };
    const schema = requestFormSchema((id) => units[id]);
    const res = schema.safeParse({
      siteId: SITE.villa,
      neededBy: "2026-12-10",
      priority: "media",
      items: [
        { productId: sand, quantityRequested: 1.25, note: "" },
        { productId: bricks, quantityRequested: 2.5, note: "" },
      ],
      notes: "",
    });
    expect(res.success).toBe(false);
    expect(res.error?.issues.map((i) => i.path.join("."))).toEqual(["items.1.quantityRequested"]);
    expect(productSchema.safeParse({ sku: "X-1", name: "Prova", category: "varie", description: "", unit: "conf", minStock: 2.5, unitCost: 1, supplierId: null, location: "", active: true }).success).toBe(false);
  });

  it("i dati demo rispettano la precisione di ogni unità", () => {
    const db = createDemoDatabase(NOW);
    const unitOf = (id: string) => db.products.find((x) => x.id === id)!.unit;
    const bad: string[] = [];
    const check = (what: string, productId: string, qty: number | null) => {
      if (qty !== null && !fitsUnitPrecision(qty, unitOf(productId))) bad.push(`${what}: ${qty}`);
    };
    for (const x of db.products) if (!fitsUnitPrecision(x.minStock, x.unit)) bad.push(`scorta minima ${x.sku}: ${x.minStock}`);
    for (const m of db.movements) check(`movimento ${m.id}`, m.productId, m.quantity);
    for (const r of db.materialRequests)
      for (const it of r.items) {
        check(`${r.number} richiesto`, it.productId, it.quantityRequested);
        check(`${r.number} approvato`, it.productId, it.quantityApproved);
        check(`${r.number} consegnato`, it.productId, it.quantityDelivered);
      }
    for (const o of db.purchaseOrders)
      for (const it of o.items) {
        check(`${o.number} ordinato`, it.productId, it.quantity);
        check(`${o.number} ricevuto`, it.productId, it.quantityReceived);
      }
    for (const r of db.dailyReports) for (const l of r.materials) check(`${r.number} materiale`, l.productId, l.quantity);
    for (const w of db.workEntries) for (const l of w.materials) check(`${w.number} materiale`, l.productId, l.quantity);
    expect(bad).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Doppi scarichi: avvisi basati sui dati, non garanzie
// ---------------------------------------------------------------------------

describe("Doppi scarichi: avvisi sui dati disponibili", () => {
  it("materiale consegnato al cantiere e non dichiarato usato: segnalato, ma l'invio non è bloccato", () => {
    const h = harness();
    const before = siteDeliveredBalance(h.db, SITE.villa, cement).unaccounted;
    const created = h.run(createRequest, { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media", items: [{ productId: cement, quantityRequested: 10, note: "" }], notes: "" }, USER.luca);
    const id = created.ok ? created.value : "";
    h.run(approveRequest, { id, quantities: {} });
    const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId, quantity: 10 }], note: "", operationKey: "dd" });

    // 0017: la consegna è un affidamento al magazzino del cantiere: sta in giacenza, non nel saldo «consegnato e non
    // dichiarato» (che resta per le consegne storiche, scaricate direttamente al cantiere).
    const balance = siteDeliveredBalance(h.db, SITE.villa, cement);
    expect(balance.unaccounted).toBe(before);
    expect(before).toBeGreaterThan(0);
    const siteWh = h.db.warehouses.find((w) => w.kind === "cantiere" && w.siteId === SITE.villa && w.active)!.id;
    expect(getStock(h.db, cement, siteWh)).toBe(10);

    // Riga «Materiale affidato» nel rapportino: avviso sul saldo storico. Una riga «Già presente» lo riduce.
    const lines = [{ id: "a", productId: cement, quantity: 10, source: "affidato" as const, movementId: null }];
    expect(deliveredNotDeclaredForLines(h.db, { siteId: SITE.villa, materials: lines }).get("a")?.unaccounted).toBe(before);
    const declared = [...lines, { id: "b", productId: cement, quantity: before, source: "cantiere" as const, movementId: null }];
    expect(deliveredNotDeclaredForLines(h.db, { siteId: SITE.villa, materials: declared }).has("a")).toBe(false);

    // Il servizio non blocca: i dati non dicono se è lo stesso materiale.
    const report = h.run(
      saveReportDraft,
      {
        values: {
          siteId: SITE.villa,
          date: TODAY,
          weather: "sereno",
          temperature: null,
          workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
          works: [{ id: "w1", description: "Getto massetto", activityId: null, quantity: null, unit: "" }],
          materials: [{ id: "a", productId: cement, quantity: 10, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null }],
          problems: "",
          delays: "",
          incident: { occurred: false, description: "" },
          notes: "",
          photoIds: [],
        },
        photos: [],
      },
      USER.luca,
    );
    expect(report.ok).toBe(true);
    expect(reportUnloadsOnDay(h.db, SITE.villa, cement, TODAY)).toMatchObject({ quantity: 10 });
    expect(h.run(submitReport, { id: report.ok ? report.value.id : "" }, USER.luca).ok).toBe(true);
  });

  it("scarichi fuori dalla richiesta dopo la sua data: segnalati prima della consegna", () => {
    const h = harness();
    expect(otherUnloadsSince(h.db, SITE.villa, sand, TODAY)).toBeNull();
    const siteWh = entrustToSite(h, SITE.villa, sand, 1);
    expect(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: sand, quantity: 0.5, note: "" }, operationKey: "cs" }, USER.luca).ok).toBe(true);
    expect(otherUnloadsSince(h.db, SITE.villa, sand, TODAY)).toEqual({ quantity: 0.5, count: 1 });
    expect(otherUnloadsSince(h.db, SITE.condominio, sand, TODAY)).toBeNull();
  });
});
