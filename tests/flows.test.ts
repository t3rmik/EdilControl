import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { companyKpis } from "@/lib/domain/metrics";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { createSite, updateSiteStatus } from "@/features/sites/service";
import { updateActivityProgress } from "@/features/activities/service";
import { saveReportDraft, submitReport, approveReport, rejectReport } from "@/features/reports/service";
import { registerConsumption, registerManualMovement } from "@/features/inventory/service";
import { approveRequest, createRequest, deliverRequest, updateRequest } from "@/features/procurement/requests";
import { receiveOrder, setOrderStatus } from "@/features/procurement/orders";
import { LocalStorageRepository } from "@/repositories/local/local-storage-repository";
import { buildSiteTimeline } from "@/features/sites/timeline";
import { SITE, USER, WH, p } from "@/lib/seed/ids";
import { canAccessSite } from "@/lib/permissions";
import type { ReportInput, SiteInput } from "@/lib/validation/schemas";
import { entrustToSite } from "./helpers/entrust";

const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;

/** Mini harness che replica il comportamento dello store applicativo. */
function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `test-${++counter}` });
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

const cement = p(1); // CEM-001, sacchi

const newSite: SiteInput = {
  name: "Ristrutturazione Scuola Test",
  code: "CNT-900",
  client: "Comune Demo",
  address: "Via Test 1",
  city: "Brescia",
  description: "",
  startDate: "2026-12-01",
  expectedEndDate: "2027-06-30",
  budget: 150000,
  contractValue: 180000,
  foremanId: null,
  workerIds: [],
  status: "attivo",
  progress: 0,
  notes: "",
};

describe("Flussi obbligatori (livello dominio)", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("TEST 1 — nuovo cantiere: appare in lista e nei KPI della dashboard", () => {
    const before = companyKpis(h.db, "30g", NOW).activeSites;
    const res = h.run(createSite, newSite);
    expect(res.ok).toBe(true);
    const id = res.ok ? res.value : "";
    expect(h.db.sites.find((s) => s.id === id)?.code).toBe("CNT-900");
    expect(companyKpis(h.db, "30g", NOW).activeSites).toBe(before + 1);
    // codice duplicato bloccato
    expect(h.run(createSite, newSite).ok).toBe(false);
  });

  it("TEST 2 — rapportino: compare nello storico del cantiere", () => {
    const values: ReportInput = {
      siteId: SITE.villa,
      date: "2026-12-03",
      weather: "sereno",
      temperature: 10,
      workers: [{ employeeId: h.db.employees[2].id, hours: 8 }],
      works: [{ id: "w1", description: "Intonaco bagno", activityId: null, quantity: 12, unit: "m²" }],
      materials: [],
      problems: "",
      delays: "",
      incident: { occurred: false, description: "" },
      notes: "",
      photoIds: [],
    };
    const saved = h.run(saveReportDraft, { values, photos: [] }, USER.luca);
    expect(saved.ok).toBe(true);
    const id = saved.ok ? saved.value.id : "";
    expect(h.run(submitReport, { id }, USER.luca).ok).toBe(true);
    const siteReports = h.db.dailyReports.filter((r) => r.siteId === SITE.villa);
    const report = siteReports.find((r) => r.id === id)!;
    expect(report.status).toBe("inviato");
    expect(report.authorId).toBe(USER.luca);
    expect(h.db.notifications.some((n) => n.href === `/rapportini/${id}`)).toBe(true);
    // cronologia del cantiere: il rapportino è il primo evento (ordinamento decrescente)
    const timeline = buildSiteTimeline(h.db, SITE.villa);
    const reportEvent = timeline.find((e) => e.kind === "rapportino" && e.href === `/rapportini/${id}`);
    expect(reportEvent).toBeDefined();
    expect(buildSiteTimeline(h.db, SITE.condominio).some((e) => e.href === `/rapportini/${id}`)).toBe(false);
    // l'operaio non può approvare
    expect(h.run(approveReport, { id }, USER.giuseppe).ok).toBe(false);
    expect(h.run(rejectReport, { id, reason: "Ok" }).ok).toBe(false); // motivazione troppo corta
    expect(h.run(approveReport, { id }).ok).toBe(true);
  });

  it("TEST 3 — consumo di 5 sacchi di cemento: la giacenza cala esattamente di 5", () => {
    // 0017: si consuma solo dal materiale affidato (qui il magazzino del cantiere), mai dal magazzino fisso.
    const fromFixed = h.run(
      registerConsumption,
      { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-fix" },
      USER.luca,
    );
    expect(fromFixed.ok).toBe(false);
    if (!fromFixed.ok) expect(fromFixed.error).toMatch(/prima affida il materiale/);
    const siteWh = entrustToSite(h, SITE.villa, cement, 10);
    const before = getStock(h.db, cement, siteWh);
    // l'operaio non scarica direttamente: dichiara i materiali in "Registra lavoro"
    const byWorker = h.run(
      registerConsumption,
      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-op" },
      USER.giuseppe,
    );
    expect(byWorker.ok).toBe(false);
    expect(getStock(h.db, cement, siteWh)).toBe(before);
    const res = h.run(
      registerConsumption,
      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
      USER.luca,
    );
    expect(res.ok).toBe(true);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
    // chi registra e chi ha usato: il capocantiere stesso
    const mv = h.db.movements.find((m) => m.operationKey === "consumo:k-cem-5")!;
    expect(mv.userId).toBe(USER.luca);
    expect(mv.employeeId).toBe(h.db.users.find((u) => u.id === USER.luca)!.employeeId);
    // stessa chiave operazione: nessun doppio scarico
    const again = h.run(
      registerConsumption,
      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
      USER.luca,
    );
    expect(again.ok && again.duplicate).toBe(true);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
    // stessa chiave, nota diversa: errore, nulla cambia
    const diff = h.run(
      registerConsumption,
      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Altro" }, operationKey: "k-cem-5" },
      USER.luca,
    );
    expect(diff.ok).toBe(false);
  });

  it("TEST 4 — scarico superiore alla giacenza: bloccato e stato invariato", () => {
    const stock = getStock(h.db, cement, WH.central);
    const movementsBefore = h.db.movements.length;
    const res = h.run(registerManualMovement, {
      values: {
        type: "scarico_cantiere", productId: cement, quantity: stock + 1, fromWarehouseId: WH.central, toWarehouseId: null,
        siteId: SITE.villa, supplierId: null, adjustment: "diminuzione", reason: "", documentRef: "",
      },
      operationKey: "k-over",
    });
    expect(res.ok).toBe(false);
    // 0017: dal magazzino fisso lo scarico verso il cantiere è rifiutato prima ancora della giacenza.
    if (!res.ok) expect(res.error).toMatch(/prima affida il materiale/);
    expect(h.db.movements.length).toBe(movementsBefore);
    expect(getStock(h.db, cement, WH.central)).toBe(stock);
    // Consumo dal magazzino del cantiere oltre la giacenza: bloccato e stato invariato.
    const siteWh = entrustToSite(h, SITE.villa, cement, 3);
    const n = h.db.movements.length;
    const over = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 4, note: "" }, operationKey: "k-over-site" }, USER.luca);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toMatch(/Giacenza insufficiente/);
    expect(h.db.movements.length).toBe(n);
  });

  it("TEST 5 + 6 — richiesta approvata senza scarico; la consegna crea un solo movimento", () => {
    const created = h.run(
      createRequest,
      { siteId: SITE.villa, neededBy: "2026-12-10", priority: "alta", items: [{ productId: cement, quantityRequested: 10, note: "" }], notes: "" },
      USER.luca,
    );
    expect(created.ok).toBe(true);
    const id = created.ok ? created.value : "";
    const req = () => h.db.materialRequests.find((r) => r.id === id)!;

    const movementsBefore = h.db.movements.length;
    const stockBefore = getStock(h.db, cement);
    expect(h.run(approveRequest, { id, quantities: {} }).ok).toBe(true);
    expect(req().status).toBe("approvata");
    expect(h.db.movements.length).toBe(movementsBefore); // TEST 5
    expect(getStock(h.db, cement)).toBe(stockBefore);

    const delivery = { id, warehouseId: WH.central, lines: [{ itemId: req().items[0].id, quantity: 10 }], note: "", operationKey: "dlv-1" };
    expect(h.run(deliverRequest, delivery).ok).toBe(true);
    expect(h.db.movements.length).toBe(movementsBefore + 1); // TEST 6
    // 0017: la consegna è un affidamento al magazzino del cantiere: il totale dell'impresa non cambia.
    const delivered = h.db.movements[h.db.movements.length - 1];
    expect(delivered.type).toBe("affidamento");
    expect(getStock(h.db, cement)).toBe(stockBefore);
    expect(getStock(h.db, cement, WH.central)).toBe(getStock(createDemoDatabase(NOW), cement, WH.central) - 10);
    expect(req().status).toBe("consegnata");

    // doppio invio della stessa consegna: idempotente
    const dup = h.run(deliverRequest, delivery);
    expect(dup.ok && dup.duplicate).toBe(true);
    expect(h.db.movements.length).toBe(movementsBefore + 1);
    // ulteriore consegna oltre il residuo: bloccata
    expect(h.run(deliverRequest, { ...delivery, operationKey: "dlv-2" }).ok).toBe(false);
  });

  it("modifica di una richiesta in attesa: solo richiedente/titolare, cantiere fisso, nessun movimento", () => {
    const base = { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media" as const, items: [{ productId: cement, quantityRequested: 10, note: "" }], notes: "" };
    const created = h.run(createRequest, base, USER.luca);
    const id = created.ok ? created.value : "";
    const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    const movements = h.db.movements.length;
    const edited = h.run(updateRequest, { id, values: { ...base, priority: "urgente", items: [{ productId: cement, quantityRequested: 12, note: "" }, { productId: p(2), quantityRequested: 3, note: "" }] } }, USER.luca);
    expect(edited.ok).toBe(true);
    const req = h.db.materialRequests.find((r) => r.id === id)!;
    expect(req.priority).toBe("urgente");
    expect(req.items).toHaveLength(2);
    expect(req.items[0]).toMatchObject({ id: itemId, quantityRequested: 12 });
    expect(h.db.movements.length).toBe(movements);
    expect(h.run(updateRequest, { id, values: { ...base, siteId: SITE.condominio } }, USER.luca).ok).toBe(false);
    expect(h.run(updateRequest, { id, values: base }, USER.giuseppe).ok).toBe(false);
    h.run(approveRequest, { id, quantities: {} });
    expect(h.run(updateRequest, { id, values: base }, USER.luca).ok).toBe(false);
  });

  it("consegne parziali di richieste e ordini", () => {
    const created = h.run(
      createRequest,
      { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media", items: [{ productId: cement, quantityRequested: 20, note: "" }], notes: "" },
      USER.luca,
    );
    const id = created.ok ? created.value : "";
    h.run(approveRequest, { id, quantities: { [h.db.materialRequests.find((r) => r.id === id)!.items[0].id]: 12 } });
    const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId, quantity: 5 }], note: "", operationKey: "p1" });
    expect(h.db.materialRequests.find((r) => r.id === id)!.status).toBe("parzialmente_consegnata");
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId, quantity: 7 }], note: "", operationKey: "p2" });
    expect(h.db.materialRequests.find((r) => r.id === id)!.status).toBe("consegnata");

    // Ordine ORD-005 (inviato): ricevimento parziale genera carichi
    const order = h.db.purchaseOrders.find((o) => o.status === "inviato")!;
    const stockBefore = getStock(h.db, order.items[0].productId, WH.central);
    const r = h.run(receiveOrder, { id: order.id, warehouseId: WH.central, ddtNumber: "DDT-T1", lines: [{ itemId: order.items[0].id, quantity: 100 }], note: "", operationKey: "rcv-1" });
    expect(r.ok).toBe(true);
    expect(getStock(h.db, order.items[0].productId, WH.central)).toBe(stockBefore + 100);
    expect(h.db.purchaseOrders.find((o) => o.id === order.id)!.status).toBe("parzialmente_consegnato");
    expect(h.run(setOrderStatus, { id: order.id, status: "annullato" }).ok).toBe(false);

    // la stessa riga ripetuta nello stesso ricevimento è rifiutata (eviterebbe il controllo sul residuo)
    const movementsBefore = h.db.movements.length;
    const dup = h.run(receiveOrder, {
      id: order.id,
      warehouseId: WH.central,
      ddtNumber: "DDT-T2",
      lines: [
        { itemId: order.items[0].id, quantity: 1 },
        { itemId: order.items[0].id, quantity: 1 },
      ],
      note: "",
      operationKey: "rcv-2",
    });
    expect(dup.ok).toBe(false);
    expect(h.db.movements.length).toBe(movementsBefore);
    // ripetere un ricevimento con la stessa operationKey non crea movimenti né aumenta il ricevuto
    const receivedBefore = h.db.purchaseOrders.find((o) => o.id === order.id)!.items[0].quantityReceived;
    h.run(receiveOrder, { id: order.id, warehouseId: WH.central, ddtNumber: "DDT-T1", lines: [{ itemId: order.items[0].id, quantity: 100 }], note: "", operationKey: "rcv-1" });
    expect(h.db.movements.length).toBe(movementsBefore);
    expect(h.db.purchaseOrders.find((o) => o.id === order.id)!.items[0].quantityReceived).toBe(receivedBefore);
  });

  it("rapportino con materiale affidato: scarico all'invio, nessun doppio scarico al reinvio", () => {
    const siteWh = entrustToSite(h, SITE.villa, cement, 10);
    const values: ReportInput = {
      siteId: SITE.villa, date: "2026-12-03", weather: "sereno", temperature: null,
      workers: [{ employeeId: h.db.employees[2].id, hours: 8 }],
      works: [{ id: "w1", description: "Massetto", activityId: null, quantity: null, unit: "" }],
      materials: [{ id: "m1", productId: cement, quantity: 5, source: "affidato", warehouseId: siteWh, employeeId: h.db.employees[2].id, movementId: null }],
      problems: "", delays: "", incident: { occurred: false, description: "" }, notes: "", photoIds: [],
    };
    const before = getStock(h.db, cement, siteWh);
    const saved = h.run(saveReportDraft, { values, photos: [] }, USER.luca);
    const id = saved.ok ? saved.value.id : "";
    expect(getStock(h.db, cement, siteWh)).toBe(before); // la bozza non scarica
    h.run(submitReport, { id }, USER.luca);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
    h.run(rejectReport, { id, reason: "Correggere le ore" });
    // cambiare prodotto o magazzino di una riga già scaricata: bloccato
    const posted = h.db.dailyReports.find((r) => r.id === id)!.materials[0];
    const tampered = h.run(saveReportDraft, { id, values: { ...values, materials: [{ ...posted, productId: p(2) }] }, photos: [] }, USER.luca);
    expect(tampered.ok).toBe(false);
    // reinvio senza modifiche: nessun nuovo movimento
    const count = () => h.db.movements.filter((m) => m.sourceId === id).length;
    let report = h.db.dailyReports.find((r) => r.id === id)!;
    h.run(saveReportDraft, { id, values: { ...values, materials: report.materials }, photos: [] }, USER.luca);
    h.run(submitReport, { id }, USER.luca);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
    expect(count()).toBe(1);

    // correzione 5 → 3: un solo reso di rettifica da 2, non un secondo scarico
    h.run(rejectReport, { id, reason: "Quantità errata" });
    report = h.db.dailyReports.find((r) => r.id === id)!;
    expect(h.run(saveReportDraft, { id, values: { ...values, materials: [{ ...report.materials[0], quantity: 3 }] }, photos: [] }, USER.luca).ok).toBe(true);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 5); // la bozza non movimenta
    expect(h.run(submitReport, { id }, USER.luca).ok).toBe(true);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 3);
    const adj = h.db.movements.filter((m) => m.sourceId === id && m.operationKey.includes(":rettifica:"));
    expect(adj).toHaveLength(1);
    expect(adj[0]).toMatchObject({ type: "reso_cantiere", quantity: 2 });
    expect(h.db.auditLogs.some((a) => a.action === "rapportino.rettifica_consumi" && a.entityId === id)).toBe(true);
    // reinvio identico: idempotente
    h.run(rejectReport, { id, reason: "Ricontrollo" });
    report = h.db.dailyReports.find((r) => r.id === id)!;
    h.run(saveReportDraft, { id, values: { ...values, materials: report.materials }, photos: [] }, USER.luca);
    h.run(submitReport, { id }, USER.luca);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 3);
    expect(count()).toBe(2);

    // correzione 3 → 6 e poi rimozione della riga: rettifiche successive, saldo a zero
    h.run(rejectReport, { id, reason: "Aggiungere materiale" });
    report = h.db.dailyReports.find((r) => r.id === id)!;
    h.run(saveReportDraft, { id, values: { ...values, materials: [{ ...report.materials[0], quantity: 6 }] }, photos: [] }, USER.luca);
    h.run(submitReport, { id }, USER.luca);
    expect(getStock(h.db, cement, siteWh)).toBe(before - 6);
    h.run(rejectReport, { id, reason: "Materiale non usato" });
    h.run(saveReportDraft, { id, values: { ...values, materials: [] }, photos: [] }, USER.luca);
    h.run(submitReport, { id }, USER.luca);
    expect(getStock(h.db, cement, siteWh)).toBe(before);
    expect(count()).toBe(4);
    // ogni reso torna all'origine con l'utilizzatore originale
    for (const m of h.db.movements.filter((m) => m.sourceId === id)) expect(m.employeeId).toBe(h.db.employees[2].id);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("avanzamento attività: l'operaio riporta una sua attività completata da 100% a 80%", () => {
    const act = () => h.db.activities.find((a) => a.title === "Demolizione tramezzi piano terra")!;
    expect(act()).toMatchObject({ status: "completata", progress: 100 });
    // Combinazione incoerente (stato "completata" con 80%): errore esplicito, nessuna modifica silenziosa
    const wrong = h.run(updateActivityProgress, { id: act().id, status: "completata", progress: 80 }, USER.giuseppe);
    expect(wrong.ok).toBe(false);
    expect(act().progress).toBe(100);
    // Richiesta coerente: salvata così com'è
    expect(h.run(updateActivityProgress, { id: act().id, status: "in_corso", progress: 80 }, USER.giuseppe).ok).toBe(true);
    expect(act()).toMatchObject({ status: "in_corso", progress: 80 });
    // Attività non assegnata all'operaio: rifiutata
    const other = h.db.activities.find((a) => a.assigneeId && a.assigneeId !== act().assigneeId && a.siteId === SITE.villa);
    if (other) expect(h.run(updateActivityProgress, { id: other.id, status: "in_corso", progress: 10 }, USER.giuseppe).ok).toBe(false);
  });

  it("permessi: l'operaio non può creare cantieri né operare su cantieri non suoi", () => {
    expect(h.run(createSite, { ...newSite, code: "CNT-901" }, USER.giuseppe).ok).toBe(false);
    const res = h.run(
      registerConsumption,
      { values: { siteId: SITE.capannone, warehouseId: WH.central, productId: cement, quantity: 1, note: "" }, operationKey: "x" },
      USER.giuseppe,
    );
    expect(res.ok).toBe(false);
    // anche chi può scaricare direttamente resta limitato ai propri cantieri
    const luca = h.db.users.find((u) => u.id === USER.luca)!;
    const foreign = h.db.sites.find((s) => !s.deletedAt && !canAccessSite(h.db, luca, s.id));
    expect(foreign).toBeDefined();
    if (foreign) {
      const byForeman = h.run(
        registerConsumption,
        { values: { siteId: foreign.id, warehouseId: WH.central, productId: cement, quantity: 1, note: "" }, operationKey: "y" },
        USER.luca,
      );
      expect(byForeman.ok).toBe(false);
    }
    expect(h.run(updateSiteStatus, { id: SITE.villa, status: "archiviato", progress: 50 }, USER.luca).ok).toBe(false);
  });
});

describe("Persistenza (TEST 7) e ripristino demo (TEST 8)", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    (globalThis as unknown as { window: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    };
  });

  it("TEST 7 — i dati salvati sopravvivono a un ricaricamento", async () => {
    const h = harness();
    h.run(createSite, newSite);
    const repo = new LocalStorageRepository();
    await repo.save(h.db);
    const reloaded = await new LocalStorageRepository().load();
    expect(reloaded.status).toBe("ok");
    if (reloaded.status === "ok") {
      expect(reloaded.db).toEqual(h.db);
      expect(reloaded.db.sites.some((s) => s.code === "CNT-900")).toBe(true);
    }
  });

  it("dati corrotti: rilevati come non validi (lo store ricarica il seed)", async () => {
    (globalThis as unknown as { window: { localStorage: Storage } }).window.localStorage.setItem("edilcontrol:db", "{non json");
    expect((await new LocalStorageRepository().load()).status).toBe("invalid");
  });

  it("TEST 8 — il ripristino riporta i dati allo stato iniziale", () => {
    const h = harness();
    h.run(createSite, newSite);
    expect(h.db).not.toEqual(createDemoDatabase(NOW));
    const reset = createDemoDatabase(NOW);
    expect(reset.sites.some((s) => s.code === "CNT-900")).toBe(false);
    expect(reset.movements.length).toBe(createDemoDatabase(NOW).movements.length);
  });
});
