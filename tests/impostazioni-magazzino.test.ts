import { describe, expect, it } from "vitest";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import type { Action, ActionContext } from "@/lib/domain/core";
import type { DemoDatabase, ID } from "@/types/domain";
import {
  closeWarehouse,
  createLocation,
  renameLocation,
  renameWarehouse,
  setLocationActive,
} from "@/features/inventory/warehouses";
import { createProductCategory, mainCategories, renameProductCategory, setProductCategoryActive, subcategoriesOf } from "@/features/inventory/categories";
import { locationsOf } from "@/features/inventory/locations";
import { isPermanentWarehouse, warehouseNameAt } from "@/lib/domain/inventory";
import { INITIAL_INVENTORY_REF, STOCK_OPERATION_KIND, ddtLabels, operationLabel } from "@/config/labels";
import { formatGeneratedAt } from "@/lib/utils/format";
import { REMOTE_COMMANDS, remoteCommandFor, renameWarehousePayload } from "@/store/remote-commands";

const NOW = new Date("2026-12-10T08:00:00Z");
const base = createDemoDatabase(NOW);
const admin = base.users.find((u) => u.role === "admin")!;
const foreman = base.users.find((u) => u.role === "capocantiere")!;
const worker = base.users.find((u) => u.role === "operaio")!;
const main = base.warehouses.find((w) => w.active && w.kind === "principale")!;

let seq = 0;
const ctxOf = (user = admin, now = NOW): ActionContext => ({ user, now, newId: () => `id-test-${++seq}` });

function run<I, T>(db: DemoDatabase, action: Action<I, T>, input: I, user = admin, now = NOW) {
  const res = action(db, input, ctxOf(user, now));
  return res;
}
function must<I, T>(db: DemoDatabase, action: Action<I, T>, input: I, user = admin, now = NOW): { db: DemoDatabase; value: T } {
  const res = run(db, action, input, user, now);
  if (!res.ok) throw new Error(res.error);
  return { db: res.db, value: res.value };
}
function fails<I, T>(db: DemoDatabase, action: Action<I, T>, input: I, user = admin): string {
  const res = run(db, action, input, user);
  if (res.ok) throw new Error("doveva fallire");
  return res.error;
}

/** Magazzino principale con «Scaffale A» › {«A1», «A2»} e «Scaffale B». */
function withLocations() {
  let db = base;
  const a = must(db, createLocation, { warehouseId: main.id, parentId: null, name: "Scaffale Prova A" });
  db = a.db;
  const a1 = must(db, createLocation, { warehouseId: main.id, parentId: a.value, name: "PA1" });
  db = a1.db;
  const a2 = must(db, createLocation, { warehouseId: main.id, parentId: a.value, name: "PA2" });
  db = a2.db;
  const b = must(db, createLocation, { warehouseId: main.id, parentId: null, name: "Scaffale Prova B" });
  return { db: b.db, a: a.value, a1: a1.value, a2: a2.value, b: b.value };
}

/** «Prova elettrico» › {«Cavi prova», «Prese prova»} e «Prova idraulica». */
function withCategories() {
  let db = base;
  const e = must(db, createProductCategory, { parentId: null, name: "Prova elettrico" });
  db = e.db;
  const c = must(db, createProductCategory, { parentId: e.value, name: "Cavi prova" });
  db = c.db;
  const p = must(db, createProductCategory, { parentId: e.value, name: "Prese prova" });
  db = p.db;
  const i = must(db, createProductCategory, { parentId: null, name: "Prova idraulica" });
  return { db: i.db, e: e.value, c: c.value, p: p.value, i: i.value };
}

const lastAudit = (db: DemoDatabase) => db.auditLogs[0];

describe("Impostazioni › Magazzino: permessi", () => {
  const { db, a } = withLocations();
  const cats = withCategories();
  it.each([
    ["capocantiere", foreman],
    ["operaio", worker],
  ])("%s: nessuna rinomina né disattivazione", (_, user) => {
    expect(fails(db, renameWarehouse, { id: main.id, name: "Altro", address: "" }, user)).toMatch(/non può/);
    expect(fails(db, renameLocation, { id: a, name: "Altro" }, user)).toBeTruthy();
    expect(fails(db, setLocationActive, { id: a, active: false }, user)).toBeTruthy();
    expect(fails(cats.db, renameProductCategory, { id: cats.e, name: "Altro" }, user)).toBeTruthy();
    expect(fails(cats.db, setProductCategoryActive, { id: cats.e, active: false }, user)).toBeTruthy();
    expect(fails(db, closeWarehouse, { id: main.id }, user)).toBeTruthy();
  });
});

describe("Rinomina dei magazzini fissi", () => {
  it("cambia solo nome e indirizzo, lascia lo storico e l'audit; i movimenti non cambiano", () => {
    const r = must(base, renameWarehouse, { id: main.id, name: "  Sede nuova  ", address: "Via di prova 1" });
    const w = r.db.warehouses.find((x) => x.id === main.id)!;
    expect(r.value.changed).toBe(true);
    expect(w).toMatchObject({ name: "Sede nuova", address: "Via di prova 1", code: main.code, kind: main.kind, plate: main.plate, responsibleEmployeeId: main.responsibleEmployeeId, active: true });
    expect(r.db.warehouseRenames).toHaveLength(1);
    expect(r.db.warehouseRenames[0]).toMatchObject({ warehouseId: main.id, oldName: main.name, newName: "Sede nuova", newAddress: "Via di prova 1" });
    expect(lastAudit(r.db)).toMatchObject({ action: "magazzino.rinominato", entityId: main.id });
    expect(r.db.movements).toBe(base.movements);
    expect(r.db.stockOperations).toBe(base.stockOperations);
  });

  it("stessi valori: nessuna modifica, nessuno storico, nessun audit", () => {
    const r = must(base, renameWarehouse, { id: main.id, name: main.name, address: main.address });
    expect(r.value.changed).toBe(false);
    expect(r.db).toBe(base);
  });

  it("rifiuta nome già usato da un magazzino aperto (maiuscole indifferenti), temporanei e magazzini chiusi", () => {
    const other = base.warehouses.find((w) => w.active && w.id !== main.id)!;
    expect(fails(base, renameWarehouse, { id: main.id, name: other.name.toUpperCase(), address: "" })).toContain("Esiste già");
    const temp = base.warehouses.find((w) => w.active && !isPermanentWarehouse(w))!;
    expect(fails(base, renameWarehouse, { id: temp.id, name: "Nuovo nome", address: "" })).toContain("Furgoni e squadre");
    const closed: DemoDatabase = { ...base, warehouses: base.warehouses.map((w) => (w.id === main.id ? { ...w, active: false } : w)) };
    expect(fails(closed, renameWarehouse, { id: main.id, name: "Nuovo nome", address: "" })).toContain("chiuso");
    expect(fails(base, renameWarehouse, { id: main.id, name: "x".repeat(81), address: "" })).toBeTruthy();
  });

  it("i fogli e gli elenchi delle operazioni già registrate mostrano il nome di allora", () => {
    const before = "2026-12-01T10:00:00.000Z";
    const r1 = must(base, renameWarehouse, { id: main.id, name: "Nome due", address: "" }, admin, new Date("2026-12-05T10:00:00Z"));
    const r2 = must(r1.db, renameWarehouse, { id: main.id, name: "Nome tre", address: "" }, admin, new Date("2026-12-08T10:00:00Z"));
    expect(warehouseNameAt(r2.db, main.id, before)).toBe(main.name);
    expect(warehouseNameAt(r2.db, main.id, "2026-12-06T10:00:00.000Z")).toBe("Nome due");
    expect(warehouseNameAt(r2.db, main.id, "2026-12-09T10:00:00.000Z")).toBe("Nome tre");
    expect(warehouseNameAt(r2.db, "inesistente", before)).toBeUndefined();
    // Senza storico (rinomine anteriori alla 0019): nome attuale.
    expect(warehouseNameAt(base, main.id, before)).toBe(main.name);
  });
});

describe("Chiusura dei magazzini fissi", () => {
  it("il principale non si chiude, con un messaggio chiaro", () => {
    expect(fails(base, closeWarehouse, { id: main.id })).toContain("è il magazzino principale e non si può chiudere");
  });

  it("l'ultimo magazzino fisso attivo non si chiude; con un altro fisso aperto sì", () => {
    // Organizzazione senza principale aperto e con due depositi vuoti.
    const empty = (id: ID) => !base.movements.some((m) => m.fromWarehouseId === id || m.toWarehouseId === id);
    const deps = base.warehouses.filter((w) => w.kind === "deposito" && w.active && empty(w.id));
    const d1 = { ...main, id: "dep-1", name: "Deposito uno", code: "DEP-T1", kind: "deposito" as const };
    const d2 = { ...main, id: "dep-2", name: "Deposito due", code: "DEP-T2", kind: "deposito" as const };
    const db: DemoDatabase = {
      ...base,
      warehouses: [...base.warehouses.filter((w) => !isPermanentWarehouse(w)), d1, d2, ...deps.map((d) => ({ ...d, active: false }))].map((w) => (w.id === main.id ? { ...w, active: false } : w)),
    };
    const first = must(db, closeWarehouse, { id: "dep-1" });
    expect(first.db.warehouses.find((w) => w.id === "dep-1")!.active).toBe(false);
    expect(fails(first.db, closeWarehouse, { id: "dep-2" })).toContain("è l'ultimo magazzino fisso attivo e non si può chiudere");
  });
});

describe("Ubicazioni: rinomina, disattivazione e riattivazione", () => {
  it("rinomina; rifiuta un nome già usato allo stesso livello, ammette lo stesso nome sotto un altro padre", () => {
    const { db, a, a1, b } = withLocations();
    const r = must(db, renameLocation, { id: a1, name: "PA1 alto" });
    expect(r.db.locations.find((l) => l.id === a1)!.name).toBe("PA1 alto");
    expect(lastAudit(r.db)).toMatchObject({ action: "ubicazione.rinominata", entityId: a1 });
    expect(fails(db, renameLocation, { id: a1, name: "pa2" })).toContain("Esiste già");
    expect(fails(db, renameLocation, { id: b, name: "SCAFFALE PROVA A" })).toContain("Esiste già");
    const sameNameOtherParent = must(db, createLocation, { warehouseId: main.id, parentId: b, name: "PA1" });
    expect(sameNameOtherParent.db.locations.filter((l) => l.name === "PA1")).toHaveLength(2);
    expect(must(db, renameLocation, { id: a, name: "Scaffale Prova A" }).value.changed).toBe(false);
    expect(fails(db, renameLocation, { id: a, name: "x".repeat(41) })).toBeTruthy();
  });

  it("disattivare un'ubicazione disattiva le sotto-ubicazioni attive (elencate nell'audit); non si propone più ma resta", () => {
    const { db, a, a1, a2 } = withLocations();
    const r = must(db, setLocationActive, { id: a, active: false });
    expect(r.value).toEqual({ changed: true, children: ["PA1", "PA2"] });
    for (const id of [a, a1, a2]) expect(r.db.locations.find((l) => l.id === id)!.active).toBe(false);
    expect(r.db.locations).toHaveLength(db.locations.length);
    expect(lastAudit(r.db).action).toBe("ubicazione.disattivata");
    expect(lastAudit(r.db).summary).toContain("2 sotto-ubicazioni: PA1, PA2");
    expect(locationsOf(r.db, main.id, null).map((l) => l.id)).not.toContain(a);
    expect(r.db.movements).toBe(db.movements);
    // Ripetere non cambia nulla.
    const again = must(r.db, setLocationActive, { id: a, active: false });
    expect(again.value.changed).toBe(false);
    expect(again.db).toBe(r.db);
  });

  it("riattivare il padre non riattiva le figlie; una figlia si riattiva solo con il padre attivo", () => {
    const { db, a, a1, a2 } = withLocations();
    const off = must(db, setLocationActive, { id: a, active: false }).db;
    expect(fails(off, setLocationActive, { id: a1, active: true })).toContain("riattivala prima");
    const on = must(off, setLocationActive, { id: a, active: true });
    expect(on.db.locations.find((l) => l.id === a)!.active).toBe(true);
    expect(on.db.locations.find((l) => l.id === a1)!.active).toBe(false);
    expect(on.db.locations.find((l) => l.id === a2)!.active).toBe(false);
    expect(lastAudit(on.db).action).toBe("ubicazione.riattivata");
    const child = must(on.db, setLocationActive, { id: a1, active: true });
    expect(child.db.locations.find((l) => l.id === a1)!.active).toBe(true);
    // Disattivata: non si rinomina finché non torna attiva.
    expect(fails(off, renameLocation, { id: a2, name: "PA2 bis" })).toContain("riattivala prima");
  });

  it("magazzino chiuso: niente modifiche alle sue ubicazioni", () => {
    const { db, a } = withLocations();
    const closed: DemoDatabase = { ...db, warehouses: db.warehouses.map((w) => (w.id === main.id ? { ...w, active: false } : w)) };
    expect(fails(closed, renameLocation, { id: a, name: "Nuovo" })).toContain("chiuso");
    expect(fails(closed, setLocationActive, { id: a, active: false })).toContain("chiuso");
  });
});

describe("Categorie: rinomina, disattivazione e riattivazione", () => {
  it("rinomina; nome unico allo stesso livello", () => {
    const { db, e, c, i } = withCategories();
    const r = must(db, renameProductCategory, { id: c, name: "Cavi e corde" });
    expect(r.db.productCategories.find((x) => x.id === c)!.name).toBe("Cavi e corde");
    expect(lastAudit(r.db)).toMatchObject({ action: "categoria.rinominata", entityId: c });
    expect(fails(db, renameProductCategory, { id: c, name: "PRESE PROVA" })).toContain("Esiste già");
    expect(fails(db, renameProductCategory, { id: i, name: "prova elettrico" })).toContain("Esiste già");
    expect(must(db, renameProductCategory, { id: e, name: "Prova elettrico" }).value.changed).toBe(false);
  });

  it("cascata come le ubicazioni; gli articoli già classificati conservano la categoria", () => {
    const { db, e, c, p } = withCategories();
    const product = db.products[0];
    const classified: DemoDatabase = { ...db, products: db.products.map((x) => (x.id === product.id ? { ...x, categoryId: e, subcategoryId: c } : x)) };
    const off = must(classified, setProductCategoryActive, { id: e, active: false });
    expect(off.value).toEqual({ changed: true, children: ["Cavi prova", "Prese prova"] });
    expect(lastAudit(off.db).summary).toContain("2 sottocategorie: Cavi prova, Prese prova");
    expect(mainCategories(off.db).map((x) => x.id)).not.toContain(e);
    expect(subcategoriesOf(off.db, e)).toEqual([]);
    expect(off.db.products.find((x) => x.id === product.id)).toMatchObject({ categoryId: e, subcategoryId: c });
    expect(fails(off.db, setProductCategoryActive, { id: p, active: true })).toContain("riattivala prima");
    const on = must(off.db, setProductCategoryActive, { id: e, active: true });
    expect(on.db.productCategories.find((x) => x.id === c)!.active).toBe(false);
  });
});

describe("Comandi remoti delle impostazioni: solo online", () => {
  const names = ["warehouses.rename", "locations.rename", "locations.active", "categories.rename", "categories.active"];
  it("registrati, mai in coda", () => {
    const byName = new Map([...REMOTE_COMMANDS.values()].map((c) => [c.name, c]));
    for (const n of names) {
      expect(byName.get(n), n).toBeDefined();
      expect(byName.get(n)!.queue, n).toBeUndefined();
    }
  });

  it("chiamano le RPC della 0019 con i parametri attesi", async () => {
    const calls: [string, Record<string, unknown>][] = [];
    const writer = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return true;
      },
      insert: async () => {},
      update: async () => {},
    };
    const ctx = <I, T>(input: I, value: T) => ({ input, before: base, user: admin, local: { db: base, value } });
    expect(renameWarehousePayload({ id: "w", name: " Nome ", address: " Via " })).toEqual({ p_warehouse: "w", p_name: "Nome", p_address: "Via" });
    await remoteCommandFor(renameWarehouse)!.send(writer, ctx({ id: "w", name: "N", address: "" }, { changed: true }));
    await remoteCommandFor(renameLocation)!.send(writer, ctx({ id: "l", name: " L " }, { changed: true }));
    const act = await remoteCommandFor(setLocationActive)!.send(writer, ctx({ id: "l", active: false }, { changed: true, children: ["x"] }));
    await remoteCommandFor(renameProductCategory)!.send(writer, ctx({ id: "c", name: "C" }, { changed: true }));
    await remoteCommandFor(setProductCategoryActive)!.send(writer, ctx({ id: "c", active: true }, { changed: true, children: [] }));
    expect(calls).toEqual([
      ["rename_warehouse", { p_warehouse: "w", p_name: "N", p_address: "" }],
      ["rename_location", { p_location: "l", p_name: "L" }],
      ["set_location_active", { p_location: "l", p_active: false }],
      ["rename_product_category", { p_category: "c", p_name: "C" }],
      ["set_product_category_active", { p_category: "c", p_active: true }],
    ]);
    expect(act.value).toEqual({ changed: true, children: ["x"] });
    expect(remoteCommandFor(renameWarehouse)!.reload).toContain("warehouse_renames");
  });
});

describe("Etichette dell'operazione", () => {
  it("«Carico cliente» per il carico, ma l'inventario iniziale resta «Inventario iniziale»", () => {
    expect(STOCK_OPERATION_KIND.carico.label).toBe("Carico cliente");
    expect(operationLabel({ kind: "carico", documentRef: "DDT 15" })).toBe("Carico cliente");
    expect(operationLabel({ kind: "carico", documentRef: "" })).toBe("Carico cliente");
    expect(operationLabel({ kind: "carico", documentRef: INITIAL_INVENTORY_REF })).toBe("Inventario iniziale");
    expect(operationLabel({ kind: "acquisto", documentRef: INITIAL_INVENTORY_REF })).toBe("Acquisto");
    expect(operationLabel({ kind: "affidamento" })).toBe("Affidamento");
  });

  it("suggerimento del tipo «Carico cliente»: solo il materiale del cliente, nessun riferimento ad apertura o merce ritrovata", () => {
    expect(STOCK_OPERATION_KIND.carico.hint).toBe("Materiale consegnato dal cliente, con il suo DDT");
    expect(STOCK_OPERATION_KIND.carico.hint).not.toMatch(/apertura|ritrovat/i);
  });

  it("campi DDT: del cliente per il carico, del fornitore per l'acquisto", () => {
    expect(ddtLabels("carico")).toEqual({ number: "Numero DDT del cliente", date: "Data DDT del cliente" });
    expect(ddtLabels("acquisto")).toEqual({ number: "Numero DDT del fornitore", date: "Data DDT" });
  });
});

describe("«Generato il» sul foglio stampato (ora italiana)", () => {
  it.each([
    ["2026-01-15T09:05:00Z", "Generato il 15/01/2026 10:05"], // inverno, CET +1
    ["2026-07-15T09:05:00Z", "Generato il 15/07/2026 11:05"], // estate, CEST +2
    ["2026-12-10T23:30:00Z", "Generato il 11/12/2026 00:30"], // mezzanotte passata in Italia
    ["2026-12-31T23:00:00Z", "Generato il 01/01/2027 00:00"], // capodanno
    ["2026-03-29T01:00:00Z", "Generato il 29/03/2026 03:00"], // cambio dell'ora legale
  ])("%s → %s", (iso, expected) => {
    expect(formatGeneratedAt(new Date(iso))).toBe(expected);
  });
});
