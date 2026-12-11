import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import {
  applyMovements,
  buildStockIndex,
  committedToSites,
  getStock,
  incomingFromOrders,
  incomingOrderLines,
  movementScope,
  movementEffects,
  openRequestLines,
  stockByWarehouse,
  stockFromIndex,
  stockLevel,
  visibleMovements,
} from "@/lib/domain/inventory";
import { registerConsumption, registerManualMovement } from "@/features/inventory/service";
import { approveRequest, createRequest, deliverRequest } from "@/features/procurement/requests";
import { receiveOrder, setOrderStatus } from "@/features/procurement/orders";
import type { ManualMovementInput } from "@/lib/validation/schemas";
import { SITE, SUP, USER, WH, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `inv-${++counter}` });
  return {
    get db() {
      return db;
    },
    set db(next: DemoDatabase) {
      db = next;
    },
    user,
    ctx,
    run<I, T>(action: Action<I, T>, input: I, userId: string = USER.admin) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
  };
}

const cement = p(1); // CEM-001, sacchi: 125 nel Magazzino Centrale, 40 nel Deposito Bergamo
const bricks = p(4); // LAT-001, pezzi (solo numeri interi)
const sand = p(6); // EDI-001, tonnellate

const movement = (values: Partial<ManualMovementInput>): ManualMovementInput => ({
  type: "carico_iniziale",
  productId: cement,
  quantity: 1,
  fromWarehouseId: null,
  toWarehouseId: null,
  siteId: null,
  supplierId: null,
  adjustment: "diminuzione",
  reason: "",
  documentRef: "",
  ...values,
});

import { entrustToSite } from "./helpers/entrust";

describe("Giacenze: letture pure", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("giacenza per magazzino: la somma coincide con il totale per ogni articolo", () => {
    const index = buildStockIndex(h.db.movements);
    expect(stockByWarehouse(index, cement, h.db.warehouses)).toEqual([
      { warehouseId: WH.central, quantity: 125 },
      { warehouseId: WH.bergamo, quantity: 40 },
      // Il furgone (magazzino temporaneo, dalla v3) è vuoto nel seed.
      { warehouseId: WH.furgone, quantity: 0 },
    ]);
    for (const product of h.db.products) {
      const sum = stockByWarehouse(index, product.id, h.db.warehouses).reduce((s, x) => s + x.quantity, 0);
      expect(Math.round(sum * 1000) / 1000).toBe(stockFromIndex(index, product.id));
    }
  });

  it("stato della scorta: non attivo, esaurito, sotto scorta, disponibile", () => {
    expect(stockLevel({ active: false, minStock: 10 }, 50)).toBe("non_attivo");
    expect(stockLevel({ active: true, minStock: 10 }, 0)).toBe("esaurito");
    expect(stockLevel({ active: true, minStock: 10 }, 9.5)).toBe("sotto_scorta");
    expect(stockLevel({ active: true, minStock: 10 }, 10)).toBe("disponibile");
  });

  it("anteprima del movimento: trasferimento, uscita oltre giacenza, quantità non valide", () => {
    const index = buildStockIndex(h.db.movements);
    const transfer = movementEffects(index, cement, WH.central, WH.bergamo, 10);
    expect(transfer).toEqual({
      effects: [
        { warehouseId: WH.central, before: 125, after: 115 },
        { warehouseId: WH.bergamo, before: 40, after: 50 },
      ],
      insufficient: false,
    });
    // dal Deposito Bergamo non si possono togliere 50 sacchi anche se il totale (165) basterebbe
    expect(movementEffects(index, cement, WH.bergamo, null, 50)?.insufficient).toBe(true);
    expect(movementEffects(index, cement, null, WH.central, Number.NaN)).toBeNull();
    expect(movementEffects(index, cement, null, WH.central, 0)).toBeNull();
    expect(movementEffects(index, cement, null, WH.central, 0.0004)).toBeNull();
    expect(movementEffects(index, "", null, WH.central, 5)).toBeNull();
  });

  it("materiale da consegnare ai cantieri: solo richieste approvate, residuo dopo le consegne", () => {
    const before = committedToSites(h.db).get(cement) ?? 0;
    const created = h.run(
      createRequest,
      { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media", items: [{ productId: cement, quantityRequested: 20, note: "" }], notes: "" },
      USER.luca,
    );
    const id = created.ok ? created.value : "";
    const itemId = () => h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    // in attesa: non ancora impegnata, ma visibile come "da approvare"
    expect(committedToSites(h.db).get(cement) ?? 0).toBe(before);
    expect(openRequestLines(h.db, cement).some((l) => l.request.id === id && l.stage === "da_approvare" && l.quantity === 20)).toBe(true);

    h.run(approveRequest, { id, quantities: { [itemId()]: 12 } });
    expect(committedToSites(h.db).get(cement)).toBe(before + 12);
    h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId: itemId(), quantity: 5 }], note: "", operationKey: "c1" });
    expect(committedToSites(h.db).get(cement)).toBe(before + 7);
    expect(openRequestLines(h.db, cement).find((l) => l.request.id === id)).toMatchObject({ stage: "da_consegnare", quantity: 7 });
    // limitato ai cantieri visibili: Villa Rossi non è tra quelli del Condominio
    expect(committedToSites(h.db, new Set([SITE.condominio])).get(cement) ?? 0).toBeLessThan(before + 7);
  });

  it("quantità in arrivo dagli ordini: esclude bozze, scala con il ricevimento", () => {
    const sent = h.db.purchaseOrders.find((o) => o.status === "inviato")!;
    const item = sent.items[0];
    const incoming = incomingFromOrders(h.db).get(item.productId) ?? 0;
    expect(incoming).toBeGreaterThanOrEqual(item.quantity - item.quantityReceived);
    h.run(receiveOrder, { id: sent.id, warehouseId: WH.central, ddtNumber: "DDT-X", lines: [{ itemId: item.id, quantity: 10 }], note: "", operationKey: "r1" });
    expect(incomingFromOrders(h.db).get(item.productId)).toBe(incoming - 10);
    expect(incomingOrderLines(h.db, item.productId).some((l) => l.order.id === sent.id)).toBe(true);

    const draft = h.db.purchaseOrders.find((o) => o.status === "bozza");
    if (draft) {
      const fromDraft = draft.items[0];
      const withoutDraft = incomingFromOrders(h.db).get(fromDraft.productId) ?? 0;
      expect(h.run(setOrderStatus, { id: draft.id, status: "inviato" }).ok).toBe(true);
      expect(incomingFromOrders(h.db).get(fromDraft.productId)).toBe(withoutDraft + fromDraft.quantity - fromDraft.quantityReceived);
    }
  });

  it("visibilità dei movimenti: il capocantiere non riceve affatto i movimenti dei cantieri che non segue", () => {
    const admin = movementScope(h.db, h.user(USER.admin));
    expect(admin.all).toBe(true);
    expect(visibleMovements(h.db, h.user(USER.admin))).toHaveLength(h.db.movements.length);

    const luca = movementScope(h.db, h.user(USER.luca));
    expect(luca.all).toBe(false);
    const villa = h.db.movements.find((m) => m.siteId === SITE.villa)!;
    const condominio = h.db.movements.find((m) => m.siteId === SITE.condominio)!;
    const internal = h.db.movements.find((m) => m.siteId === null)!;
    expect(luca.canSee(villa)).toBe(true);
    expect(luca.canSee(condominio)).toBe(false);
    expect(luca.canSee(internal)).toBe(true);

    // Elenco, conteggi, filtri e CSV partono da qui: nessun movimento di un cantiere non suo, nemmeno anonimo.
    const lucaSites = new Set(h.db.sites.filter((s) => s.foremanId === h.user(USER.luca).employeeId).map((s) => s.id));
    const seen = visibleMovements(h.db, h.user(USER.luca));
    expect(seen.length).toBeLessThan(h.db.movements.length);
    expect(seen.every((m) => m.siteId === null || lucaSites.has(m.siteId))).toBe(true);
    expect(seen.some((m) => m.siteId === SITE.condominio)).toBe(false);

    // l'operaio non consulta il magazzino: niente movimenti interni, solo quelli del proprio cantiere
    const giuseppe = movementScope(h.db, h.user(USER.giuseppe));
    expect(giuseppe.all).toBe(false);
    expect(giuseppe.canSee(internal)).toBe(false);
  });
});

describe("Registrazione movimenti: controlli del servizio", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("trasferimento: esce da un magazzino ed entra nell'altro, il totale non cambia", () => {
    const total = getStock(h.db, cement);
    const res = h.run(registerManualMovement, { values: movement({ type: "trasferimento", quantity: 10, fromWarehouseId: WH.central, toWarehouseId: WH.bergamo }), operationKey: "t1" });
    expect(res.ok).toBe(true);
    expect(getStock(h.db, cement, WH.central)).toBe(115);
    expect(getStock(h.db, cement, WH.bergamo)).toBe(50);
    expect(getStock(h.db, cement)).toBe(total);
    const created = h.db.movements.find((m) => m.operationKey === "manual:t1")!;
    expect(created).toMatchObject({ type: "trasferimento", fromWarehouseId: WH.central, toWarehouseId: WH.bergamo, quantity: 10 });
  });

  it("trasferimento rifiutato se l'origine non basta (anche con totale sufficiente) o coincide con la destinazione", () => {
    const count = h.db.movements.length;
    const over = h.run(registerManualMovement, { values: movement({ type: "trasferimento", quantity: 50, fromWarehouseId: WH.bergamo, toWarehouseId: WH.central }), operationKey: "t2" });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.error).toMatch(/Giacenza insufficiente/);
    const same = h.run(registerManualMovement, { values: movement({ type: "trasferimento", quantity: 1, fromWarehouseId: WH.central, toWarehouseId: WH.central }), operationKey: "t3" });
    expect(same.ok).toBe(false);
    expect(h.db.movements.length).toBe(count);
  });

  it("stessa chiave di operazione: un solo movimento manuale", () => {
    const values = movement({ type: "acquisto", quantity: 5, toWarehouseId: WH.central });
    expect(h.run(registerManualMovement, { values, operationKey: "dup" }).ok).toBe(true);
    const count = h.db.movements.length;
    const again = h.run(registerManualMovement, { values, operationKey: "dup" });
    expect(again.ok && again.duplicate).toBe(true);
    expect(h.db.movements.length).toBe(count);
  });

  it("rettifica: causale obbligatoria, aumento e diminuzione nello stesso magazzino", () => {
    const count = h.db.movements.length;
    expect(h.run(registerManualMovement, { values: movement({ type: "rettifica", quantity: 2, fromWarehouseId: WH.central, reason: "" }), operationKey: "r0" }).ok).toBe(false);
    expect(h.run(registerManualMovement, { values: movement({ type: "rettifica", quantity: 2, fromWarehouseId: WH.central, reason: "ok" }), operationKey: "r0b" }).ok).toBe(false);
    expect(h.db.movements.length).toBe(count);

    const down = h.run(registerManualMovement, { values: movement({ type: "rettifica", quantity: 2, fromWarehouseId: WH.central, adjustment: "diminuzione", reason: "Sacchi rotti" }), operationKey: "r1" });
    expect(down.ok).toBe(true);
    expect(getStock(h.db, cement, WH.central)).toBe(123);
    const up = h.run(registerManualMovement, { values: movement({ type: "rettifica", quantity: 3, fromWarehouseId: WH.central, adjustment: "aumento", reason: "Conteggio fisico" }), operationKey: "r2" });
    expect(up.ok).toBe(true);
    expect(getStock(h.db, cement, WH.central)).toBe(126);
  });

  it("quantità non valide rifiutate: decimali su pezzi, zero, negative, NaN, valori che si arrotondano a zero", () => {
    const count = h.db.movements.length;
    const tryQty = (productId: string, quantity: number, key: string) =>
      h.run(registerManualMovement, { values: movement({ type: "acquisto", productId, quantity, toWarehouseId: WH.central }), operationKey: key });
    const decimals = tryQty(bricks, 2.5, "q1");
    expect(decimals.ok).toBe(false);
    if (!decimals.ok) expect(decimals.error).toMatch(/numero intero/);
    expect(tryQty(cement, 0, "q2").ok).toBe(false);
    expect(tryQty(cement, -1, "q3").ok).toBe(false);
    expect(tryQty(cement, Number.NaN, "q4").ok).toBe(false);
    expect(tryQty(sand, 0.0004, "q5").ok).toBe(false);
    expect(h.db.movements.length).toBe(count);
    expect(h.db.movements.some((m) => m.quantity === 0)).toBe(false);
    // una quantità decimale valida su un'unità che la ammette passa
    expect(tryQty(sand, 1.25, "q6").ok).toBe(true);
  });

  it("reso a fornitore senza fornitore rifiutato anche dal servizio", () => {
    const count = h.db.movements.length;
    expect(h.run(registerManualMovement, { values: movement({ type: "reso_fornitore", quantity: 1, fromWarehouseId: WH.central }), operationKey: "rf1" }).ok).toBe(false);
    expect(h.db.movements.length).toBe(count);
    expect(h.run(registerManualMovement, { values: movement({ type: "reso_fornitore", quantity: 1, fromWarehouseId: WH.central, supplierId: SUP.edil }), operationKey: "rf2" }).ok).toBe(true);
  });

  it("reso da cantiere: non oltre il materiale uscito verso quel cantiere", () => {
    const net = (siteId: string) =>
      h.db.movements
        .filter((m) => m.siteId === siteId && m.productId === cement)
        .reduce((s, m) => s + (m.type === "scarico_cantiere" ? m.quantity : m.type === "reso_cantiere" ? -m.quantity : 0), 0);
    const villaNet = net(SITE.villa);
    const count = h.db.movements.length;
    const over = h.run(registerManualMovement, { values: movement({ type: "reso_cantiere", quantity: villaNet + 1, toWarehouseId: WH.central, siteId: SITE.villa }), operationKey: "rc1" });
    expect(over.ok).toBe(false);
    expect(h.db.movements.length).toBe(count);
    if (villaNet > 0) {
      expect(h.run(registerManualMovement, { values: movement({ type: "reso_cantiere", quantity: 1, toWarehouseId: WH.central, siteId: SITE.villa }), operationKey: "rc2" }).ok).toBe(true);
    }
    // cantiere senza consegne di cemento: nessun reso possibile
    const none = h.db.sites.find((s) => net(s.id) === 0 && s.status !== "archiviato")!;
    expect(h.run(registerManualMovement, { values: movement({ type: "reso_cantiere", quantity: 1, toWarehouseId: WH.central, siteId: none.id }), operationKey: "rc3" }).ok).toBe(false);
  });

  it("articolo non attivo e cantiere archiviato: nessun movimento", () => {
    const ctx = h.ctx(USER.admin);
    const inactive: DemoDatabase = { ...h.db, products: h.db.products.map((x) => (x.id === cement ? { ...x, active: false } : x)) };
    const draft = { productId: cement, quantity: 1, type: "acquisto" as const, toWarehouseId: WH.central, reason: "", sourceType: "manuale" as const, operationKey: "na1" };
    // applyMovements segnala l'errore con DomainError: le azioni lo trasformano in esito negativo (guard)
    expect(() => applyMovements(inactive, [draft], ctx)).toThrow(/non è attivo/);

    const archived: DemoDatabase = { ...h.db, sites: h.db.sites.map((s) => (s.id === SITE.villa ? { ...s, status: "archiviato" as const } : s)) };
    h.db = archived;
    const unload = h.run(registerManualMovement, { values: movement({ type: "scarico_cantiere", quantity: 1, fromWarehouseId: WH.central, siteId: SITE.villa }), operationKey: "ar1" });
    expect(unload.ok).toBe(false);
  });

  it("più righe in un'unica operazione: se una non basta, nessuna viene applicata", () => {
    const ctx = h.ctx(USER.admin);
    const count = h.db.movements.length;
    const before = h.db;
    expect(() =>
      applyMovements(
        h.db,
        [
          { productId: cement, quantity: 5, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.villa, reason: "", sourceType: "manuale", operationKey: "b1" },
          { productId: cement, quantity: 500, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.villa, reason: "", sourceType: "manuale", operationKey: "b2" },
        ],
        ctx,
      ),
    ).toThrow(/Giacenza insufficiente/);
    // il documento di partenza non è stato toccato: la prima riga non è stata applicata
    expect(h.db).toBe(before);
    expect(h.db.movements.length).toBe(count);
    expect(getStock(h.db, cement, WH.central)).toBe(125);
  });

  it("consegna di una richiesta con la stessa riga ripetuta: rifiutata, nessun movimento", () => {
    const created = h.run(
      createRequest,
      { siteId: SITE.villa, neededBy: "2026-12-10", priority: "media", items: [{ productId: cement, quantityRequested: 10, note: "" }], notes: "" },
      USER.luca,
    );
    const id = created.ok ? created.value : "";
    h.run(approveRequest, { id, quantities: {} });
    const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
    const count = h.db.movements.length;
    const res = h.run(deliverRequest, {
      id,
      warehouseId: WH.central,
      lines: [
        { itemId, quantity: 6 },
        { itemId, quantity: 6 },
      ],
      note: "",
      operationKey: "dd1",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/compare due volte/);
    expect(h.db.movements.length).toBe(count);
  });

  it("consumo del capocantiere: solo sui propri cantieri, una volta sola", () => {
    // 0017: dal magazzino fisso mai; dal magazzino del cantiere solo sui propri cantieri.
    expect(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 2, note: "" }, operationKey: "cc0" }, USER.luca).ok).toBe(false);
    const villaWh = entrustToSite(h, SITE.villa, cement, 5);
    const condoWh = entrustToSite(h, SITE.condominio, cement, 5);
    const values = { siteId: SITE.condominio, warehouseId: condoWh, productId: cement, quantity: 2, note: "" };
    expect(h.run(registerConsumption, { values, operationKey: "cc1" }, USER.luca).ok).toBe(false);
    const own = { ...values, siteId: SITE.villa, warehouseId: villaWh };
    expect(h.run(registerConsumption, { values: own, operationKey: "cc2" }, USER.luca).ok).toBe(true);
    const count = h.db.movements.length;
    const again = h.run(registerConsumption, { values: own, operationKey: "cc2" }, USER.luca);
    expect(again.ok && again.duplicate).toBe(true);
    expect(h.db.movements.length).toBe(count);
  });
});

describe("Giacenze dal server (stock_levels)", () => {
  it("con stockLevels presente getStock e stockIndexOf usano quelle, non i movimenti", async () => {
    const { createDemoDatabase } = await import("@/lib/seed/demo-seed");
    const { getStock, stockIndexOf, stockFromIndex } = await import("@/lib/domain/inventory");
    const db = createDemoDatabase(new Date("2026-12-10T09:00:00.000Z"));
    const product = db.products[0];
    const [w1, w2] = db.warehouses;
    // Movimenti volutamente incoerenti con le giacenze del server: contano le giacenze.
    const remote = { ...db, stockLevels: [{ productId: product.id, warehouseId: w1.id, quantity: 12.5 }, { productId: product.id, warehouseId: w2.id, quantity: 1 }] };
    expect(getStock(remote, product.id, w1.id)).toBe(12.5);
    expect(getStock(remote, product.id)).toBe(13.5);
    expect(getStock(remote, db.products[1].id)).toBe(0);
    expect(stockFromIndex(stockIndexOf(remote), product.id, w2.id)).toBe(1);
    // Senza stockLevels (demo locale) si ricalcola dai movimenti.
    expect(stockFromIndex(stockIndexOf(db), product.id)).toBe(getStock(db, product.id));
  });
});
