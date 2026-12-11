import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser, StockOperationKind } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { applyMovements, getStock, movementScope, selectableWarehouses } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { registerStockOperation } from "@/features/inventory/operations";
import { closeWarehouse, createLocation, createWarehouse, setProductLocation, setWarehouseResponsible } from "@/features/inventory/warehouses";
import { registerManualMovement } from "@/features/inventory/service";
import type { StockOperationInput, WarehouseInput } from "@/lib/validation/schemas";
import { EMP, EQ_FURGONE, SITE, SUP, USER, WH, demoId, TABLE, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");

const cement = p(1); // CEM-001: 125 sacchi nel Centrale, 40 nel Deposito Bergamo
const gloves = p(17); // DPI-002
const tubes = p(13); // IDR-001: su Appartamento Bianchi 120 m consegnati e 20 resi → netto 100

let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `op-test-${++counter}` });
  const h = {
    get db() {
      return db;
    },
    run<I, T>(action: Action<I, T>, input: I, userId: string = USER.admin) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
    /** Registra un'operazione; `values` parziali sopra valori neutri. */
    op(kind: StockOperationKind, values: Partial<StockOperationInput>, userId: string = USER.admin, key = `k-${++counter}`) {
      const full: StockOperationInput = {
        kind,
        fromWarehouseId: null,
        toWarehouseId: null,
        siteId: null,
        supplierId: null,
        employeeId: null,
        adjustment: null,
        note: "",
        reason: "",
        documentRef: "",
        lines: [{ productId: cement, quantity: 1 }],
        ...values,
      };
      return h.run(registerStockOperation, { values: full, operationKey: key }, userId);
    },
    warehouse(values: Partial<WarehouseInput> & Pick<WarehouseInput, "kind" | "code">) {
      const res = h.run(createWarehouse, { name: `Magazzino ${values.code}`, address: "", responsibleEmployeeId: null, plate: null, siteId: null, equipmentId: null, ...values });
      if (!res.ok) throw new Error(res.error);
      return res.value;
    },
  };
  return h;
}

const error = (res: { ok: true } | { ok: false; error: string }) => (res.ok ? "" : res.error);

describe("Operazioni di magazzino", () => {
  let h: ReturnType<typeof harness>;
  let cantiereVilla: string; // magazzino di cantiere su Villa Rossi (cantiere di Luca, dove lavora Giuseppe)
  let squadraCapannone: string; // squadra su Capannone (cantiere di Luca)
  let squadraCondominio: string; // squadra su Condominio (cantiere di Andrea)

  beforeEach(() => {
    h = harness();
    cantiereVilla = h.warehouse({ kind: "cantiere", code: "CNT-VR", siteId: SITE.villa, responsibleEmployeeId: EMP.davide });
    squadraCapannone = h.warehouse({ kind: "squadra", code: "SQ-CAP", siteId: SITE.capannone, responsibleEmployeeId: EMP.matteo });
    squadraCondominio = h.warehouse({ kind: "squadra", code: "SQ-CON", siteId: SITE.condominio, responsibleEmployeeId: EMP.paolo });
  });

  /** Affida 10 sacchi di cemento e 5 paia di guanti dal Centrale a ogni magazzino temporaneo. */
  const stockTemporaries = () => {
    for (const to of [WH.furgone, cantiereVilla, squadraCapannone, squadraCondominio]) {
      const res = h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: to, lines: [{ productId: cement, quantity: 10 }, { productId: gloves, quantity: 5 }] });
      expect(error(res)).toBe("");
    }
  };

  describe("carico", () => {
    it("verso un magazzino fisso genera un carico iniziale numerato, collegato all'operazione", () => {
      const res = h.op("carico", { toWarehouseId: WH.central, lines: [{ productId: cement, quantity: 5 }, { productId: gloves, quantity: 3 }] });
      expect(error(res)).toBe("");
      if (!res.ok) return;
      expect(res.value.number).toBe("MOV-2026-001");
      const op = h.db.stockOperations.find((o) => o.id === res.value.operationId)!;
      const lines = h.db.movements.filter((m) => m.operationId === op.id);
      expect(lines).toHaveLength(2);
      expect(lines.every((m) => m.type === "carico_iniziale" && m.sourceType === "operazione" && m.toWarehouseId === WH.central)).toBe(true);
      expect(getStock(h.db, cement, WH.central)).toBe(130);
    });
    it("verso un temporaneo è rifiutato", () => {
      expect(h.op("carico", { toWarehouseId: WH.furgone }).ok).toBe(false);
    });
    it("solo il titolare", () => {
      expect(error(h.op("carico", { toWarehouseId: WH.central }, USER.luca))).toMatch(/Capocantiere non può/);
      expect(h.op("carico", { toWarehouseId: WH.central }, USER.giuseppe).ok).toBe(false);
    });
  });

  describe("acquisto", () => {
    it("richiede il fornitore e un magazzino fisso", () => {
      expect(error(h.op("acquisto", { toWarehouseId: WH.bergamo }))).toMatch(/fornitore/);
      expect(h.op("acquisto", { toWarehouseId: WH.furgone, supplierId: SUP.edil }).ok).toBe(false);
      const res = h.op("acquisto", { toWarehouseId: WH.bergamo, supplierId: SUP.edil });
      expect(error(res)).toBe("");
      expect(h.db.movements.at(-1)).toMatchObject({ type: "acquisto", supplierId: SUP.edil, toWarehouseId: WH.bergamo });
    });
    it("solo il titolare", () => {
      expect(h.op("acquisto", { toWarehouseId: WH.central, supplierId: SUP.edil }, USER.luca).ok).toBe(false);
    });
  });

  describe("trasferimento", () => {
    it("solo tra magazzini fissi diversi", () => {
      expect(error(h.op("trasferimento", { fromWarehouseId: WH.central, toWarehouseId: WH.bergamo }))).toBe("");
      expect(h.op("trasferimento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone }).ok).toBe(false);
      expect(h.op("trasferimento", { fromWarehouseId: WH.central, toWarehouseId: WH.central }).ok).toBe(false);
    });
    it("solo il titolare", () => {
      expect(h.op("trasferimento", { fromWarehouseId: WH.central, toWarehouseId: WH.bergamo }, USER.luca).ok).toBe(false);
    });
  });

  describe("affidamento", () => {
    it("da fisso a temporaneo: affidato al responsabile, con la targa del furgone", () => {
      const res = h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 4 }] });
      expect(error(res)).toBe("");
      if (!res.ok) return;
      const op = h.db.stockOperations.find((o) => o.id === res.value.operationId)!;
      expect(op).toMatchObject({ employeeId: EMP.giuseppe, plateSnapshot: "XX000EC", siteId: null });
      expect(h.db.movements.at(-1)).toMatchObject({ type: "affidamento", employeeId: EMP.giuseppe, fromWarehouseId: WH.central, toWarehouseId: WH.furgone });
      expect(getStock(h.db, cement, WH.furgone)).toBe(4);
      expect(getStock(h.db, cement)).toBe(165); // il totale dell'impresa non cambia
    });
    it("al magazzino di cantiere porta il cantiere del magazzino", () => {
      const res = h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: cantiereVilla });
      expect(res.ok && h.db.stockOperations.find((o) => o.id === res.value.operationId)?.siteId).toBe(SITE.villa);
      expect(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: cantiereVilla, siteId: SITE.capannone }).ok).toBe(false);
    });
    it("rifiuta destinazione fissa, origine temporanea e magazzini chiusi", () => {
      expect(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.bergamo }).ok).toBe(false);
      stockTemporaries();
      expect(h.op("affidamento", { fromWarehouseId: WH.furgone, toWarehouseId: cantiereVilla }).ok).toBe(false);
      const empty = h.warehouse({ kind: "squadra", code: "SQ-X", responsibleEmployeeId: EMP.francesco });
      expect(h.run(closeWarehouse, { id: empty }).ok).toBe(true);
      expect(error(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: empty }))).toMatch(/chiuso/);
    });
    it("il capocantiere non affida (domanda 2 del titolare senza risposta: no)", () => {
      expect(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: squadraCapannone }, USER.luca).ok).toBe(false);
      expect(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone }, USER.giuseppe).ok).toBe(false);
    });
  });

  describe("rientro", () => {
    beforeEach(stockTemporaries);

    it("da temporaneo a fisso", () => {
      expect(error(h.op("rientro", { fromWarehouseId: WH.furgone, toWarehouseId: WH.central, lines: [{ productId: cement, quantity: 10 }] }))).toBe("");
      expect(getStock(h.db, cement, WH.furgone)).toBe(0);
      expect(h.db.movements.at(-1)?.type).toBe("rientro");
      expect(h.op("rientro", { fromWarehouseId: WH.bergamo, toWarehouseId: WH.central }).ok).toBe(false);
      expect(h.op("rientro", { fromWarehouseId: cantiereVilla, toWarehouseId: squadraCapannone }).ok).toBe(false);
    });
    it("capocantiere: solo dai temporanei dei suoi cantieri o di cui è responsabile", () => {
      expect(error(h.op("rientro", { fromWarehouseId: squadraCapannone, toWarehouseId: WH.central }, USER.luca))).toBe("");
      expect(error(h.op("rientro", { fromWarehouseId: cantiereVilla, toWarehouseId: WH.central }, USER.luca))).toBe("");
      expect(error(h.op("rientro", { fromWarehouseId: squadraCondominio, toWarehouseId: WH.central }, USER.luca))).toMatch(/solo i magazzini temporanei/);
      expect(h.op("rientro", { fromWarehouseId: WH.furgone, toWarehouseId: WH.central }, USER.luca).ok).toBe(false);
      expect(error(h.op("rientro", { fromWarehouseId: squadraCondominio, toWarehouseId: WH.central }, USER.andrea))).toBe("");
    });
    it("l'operaio non registra rientri", () => {
      expect(h.op("rientro", { fromWarehouseId: WH.furgone, toWarehouseId: WH.central }, USER.giuseppe).ok).toBe(false);
    });
  });

  describe("consumo", () => {
    beforeEach(stockTemporaries);

    it("da un temporaneo, con il cantiere dell'operazione: genera uno scarico per cantiere", () => {
      const res = h.op("consumo", { fromWarehouseId: WH.furgone, siteId: SITE.villa, lines: [{ productId: cement, quantity: 3 }] }, USER.giuseppe);
      expect(error(res)).toBe("");
      expect(h.db.movements.at(-1)).toMatchObject({ type: "scarico_cantiere", siteId: SITE.villa, fromWarehouseId: WH.furgone, employeeId: EMP.giuseppe, sourceType: "operazione" });
      expect(getStock(h.db, cement, WH.furgone)).toBe(7);
    });
    it("richiede il cantiere e un magazzino temporaneo", () => {
      expect(error(h.op("consumo", { fromWarehouseId: WH.furgone }))).toMatch(/cantiere/);
      expect(h.op("consumo", { fromWarehouseId: WH.central, siteId: SITE.villa }).ok).toBe(false);
    });
    it("il magazzino di cantiere si consuma solo nel suo cantiere", () => {
      expect(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.capannone }).ok).toBe(false);
      // 0017: il titolare indica chi ha usato il materiale (senza dipendente collegato è obbligatorio).
      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa }))).toMatch(/chi ha usato/);
      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa, employeeId: EMP.giuseppe }))).toBe("");
    });
    it("operaio: dai temporanei di cui è responsabile o del suo cantiere, solo sul suo cantiere e a suo nome", () => {
      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa }, USER.giuseppe))).toBe("");
      expect(h.op("consumo", { fromWarehouseId: squadraCapannone, siteId: SITE.capannone }, USER.giuseppe).ok).toBe(false);
      expect(h.op("consumo", { fromWarehouseId: WH.furgone, siteId: SITE.capannone }, USER.giuseppe).ok).toBe(false);
      expect(error(h.op("consumo", { fromWarehouseId: WH.furgone, siteId: SITE.villa, employeeId: EMP.davide }, USER.giuseppe))).toMatch(/che hai usato tu/);
    });
    it("capocantiere: dai temporanei dei suoi cantieri", () => {
      expect(error(h.op("consumo", { fromWarehouseId: squadraCapannone, siteId: SITE.capannone }, USER.luca))).toBe("");
      expect(h.op("consumo", { fromWarehouseId: squadraCondominio, siteId: SITE.condominio }, USER.luca).ok).toBe(false);
    });
  });

  describe("rettifica", () => {
    it("su un solo magazzino (anche temporaneo), con motivo e verso", () => {
      expect(error(h.op("rettifica", { toWarehouseId: WH.furgone, adjustment: "aumento" }))).toMatch(/motivo/);
      expect(h.op("rettifica", { toWarehouseId: WH.furgone, reason: "Conta furgone" }).ok).toBe(false); // verso mancante
      expect(h.op("rettifica", { fromWarehouseId: WH.central, toWarehouseId: WH.bergamo, adjustment: "aumento", reason: "Conta" }).ok).toBe(false);
      expect(error(h.op("rettifica", { toWarehouseId: WH.furgone, adjustment: "aumento", reason: "Conta furgone" }))).toBe("");
      expect(getStock(h.db, cement, WH.furgone)).toBe(1);
      expect(error(h.op("rettifica", { fromWarehouseId: WH.furgone, adjustment: "diminuzione", reason: "Conta furgone", lines: [{ productId: cement, quantity: 2 }] }))).toMatch(/Giacenza insufficiente/);
    });
    it("solo il titolare", () => {
      expect(h.op("rettifica", { fromWarehouseId: WH.central, adjustment: "diminuzione", reason: "Conta" }, USER.luca).ok).toBe(false);
    });
  });

  describe("reso a fornitore", () => {
    it("da un magazzino fisso, con il fornitore", () => {
      expect(h.op("reso_fornitore", { fromWarehouseId: WH.central }).ok).toBe(false);
      stockTemporaries();
      expect(h.op("reso_fornitore", { fromWarehouseId: WH.furgone, supplierId: SUP.edil }).ok).toBe(false);
      expect(error(h.op("reso_fornitore", { fromWarehouseId: WH.central, supplierId: SUP.edil }))).toBe("");
      expect(h.op("reso_fornitore", { fromWarehouseId: WH.central, supplierId: SUP.edil }, USER.luca).ok).toBe(false);
    });
  });

  describe("reso da cantiere", () => {
    it("verso un magazzino fisso, entro il netto consegnato al cantiere", () => {
      expect(error(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 101 }] }))).toMatch(/al netto 100 m/);
      expect(h.op("reso_cantiere", { toWarehouseId: WH.furgone, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 1 }] }).ok).toBe(false);
      expect(error(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 100 }] }))).toBe("");
      expect(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 1 }] }).ok).toBe(false);
    });
    it("capocantiere: solo dei suoi cantieri; l'operaio no", () => {
      expect(error(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 1 }] }, USER.luca))).toBe("");
      expect(error(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 1 }] }, USER.andrea))).toMatch(/accesso/);
      expect(h.op("reso_cantiere", { toWarehouseId: WH.central, siteId: SITE.bianchi, lines: [{ productId: tubes, quantity: 1 }] }, USER.giuseppe).ok).toBe(false);
    });
  });

  describe("atomicità e idempotenza", () => {
    it("una riga senza giacenza: nessuna riga, nessuna testata, nessun numero consumato", () => {
      const before = h.db;
      const res = h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: gloves, quantity: 5 }, { productId: cement, quantity: 10_000 }] });
      expect(error(res)).toMatch(/Giacenza insufficiente/);
      expect(h.db).toBe(before);
      expect(h.db.stockOperations).toHaveLength(0);
    });
    it("lo stesso articolo due volte nella stessa operazione è rifiutato", () => {
      const res = h.op("carico", { toWarehouseId: WH.central, lines: [{ productId: cement, quantity: 1 }, { productId: cement, quantity: 2 }] });
      expect(error(res)).toMatch(/due volte/);
    });
    it("stessa chiave inviata due volte: nessun doppione", () => {
      const values = { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 4 }, { productId: gloves, quantity: 2 }] };
      const first = h.op("affidamento", values, USER.admin, "same");
      const movements = h.db.movements.length;
      const again = h.op("affidamento", values, USER.admin, "same");
      expect(again.ok && again.duplicate).toBe(true);
      expect(again.ok && first.ok && again.value.operationId).toBe(first.ok && first.value.operationId);
      expect(h.db.movements).toHaveLength(movements);
      expect(h.db.stockOperations).toHaveLength(1);
      expect(getStock(h.db, cement, WH.furgone)).toBe(4);
      // Chiavi come sul server: testata op:{chiave}, righe ordinate per articolo op:{chiave}:line:{n}.
      expect(h.db.stockOperations[0].operationKey).toBe("op:same");
      const sorted = [cement, gloves].sort();
      expect(h.db.movements.filter((m) => m.operationKey.startsWith("op:same:")).map((m) => [m.operationKey, m.productId]).sort()).toEqual(sorted.map((id, i) => [`op:same:line:${i + 1}`, id]));
    });
    it("stessa chiave con contenuto diverso: errore, nulla cambia", () => {
      h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 4 }] }, USER.admin, "k");
      const before = h.db;
      expect(error(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 5 }] }, USER.admin, "k"))).toMatch(/dati diversi/);
      expect(error(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: cantiereVilla, lines: [{ productId: cement, quantity: 4 }] }, USER.admin, "k"))).toMatch(/dati diversi/);
      expect(h.db).toBe(before);
    });
    it("applyMovements: chiave esistente con prodotto, quantità, tipo o magazzini diversi → errore", () => {
      const base = { productId: cement, quantity: 2, type: "trasferimento" as const, fromWarehouseId: WH.central, toWarehouseId: WH.bergamo, reason: "", sourceType: "manuale" as const, operationKey: "raw-1" };
      const ctx: ActionContext = { user: h.db.users[0], now: NOW, newId: () => `raw-${++counter}` };
      const first = applyMovements(h.db, [base], ctx);
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      const same = applyMovements(first.db, [base], ctx);
      expect(same.ok && same.value.skipped).toHaveLength(1);
      for (const change of [{ quantity: 3 }, { productId: gloves }, { toWarehouseId: null, type: "reso_fornitore" as const }, { fromWarehouseId: WH.bergamo, toWarehouseId: WH.central }]) {
        expect(() => applyMovements(first.db, [{ ...base, ...change }], ctx)).toThrow(/dati diversi/);
      }
    });
    it("movimento manuale: stessa chiave con quantità diversa → errore", () => {
      const movement = { type: "carico_iniziale" as const, productId: cement, quantity: 1, fromWarehouseId: null, toWarehouseId: WH.central, siteId: null, supplierId: null, adjustment: "diminuzione" as const, reason: "", documentRef: "" };
      expect(h.run(registerManualMovement, { values: movement, operationKey: "m" }).ok).toBe(true);
      expect(error(h.run(registerManualMovement, { values: { ...movement, quantity: 2 }, operationKey: "m" }))).toMatch(/dati diversi/);
    });
    it("dopo molte operazioni il database resta integro", () => {
      stockTemporaries();
      h.op("consumo", { fromWarehouseId: WH.furgone, siteId: SITE.villa }, USER.giuseppe);
      h.op("rientro", { fromWarehouseId: squadraCapannone, toWarehouseId: WH.central }, USER.luca);
      expect(validateDatabaseIntegrity(h.db)).toEqual([]);
    });
  });
});

describe("Magazzini e ubicazioni", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("creazione: regole per tipo", () => {
    const base = { name: "Nuovo", address: "", responsibleEmployeeId: null, plate: null, siteId: null, equipmentId: null };
    // Un nuovo furgone nasce da un veicolo libero e ha la targa: si libera il veicolo del furgone demo (vuoto).
    expect(error(h.run(createWarehouse, { ...base, kind: "furgone", code: "FUR-02", responsibleEmployeeId: EMP.paolo, plate: "ab 123 cd" }))).toMatch(/mezzo/);
    expect(error(h.run(closeWarehouse, { id: WH.furgone }))).toBe("");
    expect(error(h.run(createWarehouse, { ...base, kind: "furgone", code: "FUR-02", responsibleEmployeeId: EMP.paolo, equipmentId: EQ_FURGONE }))).toMatch(/targa/);
    const fur = h.run(createWarehouse, { ...base, kind: "furgone", code: "FUR-02", responsibleEmployeeId: EMP.paolo, plate: "ab 123 cd", equipmentId: EQ_FURGONE });
    expect(error(fur)).toBe("");
    expect(fur.ok && h.db.warehouses.find((w) => w.id === fur.value)).toMatchObject({ plate: "AB123CD", isMain: false, active: true, kind: "furgone" });
    expect(error(h.run(createWarehouse, { ...base, name: "Senza responsabile", kind: "squadra", code: "SQ-1" }))).toMatch(/responsabile/);
    expect(error(h.run(createWarehouse, { ...base, name: "Squadra con targa", kind: "squadra", code: "SQ-2", responsibleEmployeeId: EMP.paolo, plate: "AB123CD" }))).toMatch(/targa/);
    expect(error(h.run(createWarehouse, { ...base, name: "Cantiere senza", kind: "cantiere", code: "CN-1", responsibleEmployeeId: EMP.paolo }))).toMatch(/cantiere/);
    expect(error(h.run(createWarehouse, { ...base, name: "Cantiere A", kind: "cantiere", code: "CN-2", responsibleEmployeeId: EMP.paolo, siteId: SITE.villa }))).toBe("");
    expect(error(h.run(createWarehouse, { ...base, name: "Cantiere B", kind: "cantiere", code: "CN-3", responsibleEmployeeId: EMP.paolo, siteId: SITE.villa }))).toMatch(/già un magazzino di cantiere aperto/);
    expect(error(h.run(createWarehouse, { ...base, name: "Secondo principale", kind: "principale", code: "MP-2" }))).toMatch(/principale/);
    expect(error(h.run(createWarehouse, { ...base, name: "Furgone betoniera", kind: "furgone", code: "FUR-03", responsibleEmployeeId: EMP.paolo, equipmentId: demoId(TABLE.equipment, 1) }))).toMatch(/non è un veicolo/);
    expect(error(h.run(createWarehouse, { ...base, name: "Doppione", kind: "deposito", code: "mc" }))).toMatch(/già usato/);
    expect(h.run(createWarehouse, { ...base, name: "Del capocantiere", kind: "deposito", code: "DP-9" }, USER.luca).ok).toBe(false);
  });

  it("i menu di scelta esistenti propongono solo i magazzini fissi aperti", () => {
    expect(selectableWarehouses(h.db).map((w) => w.id)).toEqual([WH.central, WH.bergamo]);
  });

  it("chiusura solo a giacenza zero; il principale non si chiude", () => {
    expect(error(h.run(closeWarehouse, { id: WH.bergamo }))).toMatch(/contiene ancora/);
    expect(error(h.run(closeWarehouse, { id: WH.central }))).toMatch(/principale/);
    h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 2 }] });
    expect(error(h.run(closeWarehouse, { id: WH.furgone }))).toMatch(/1 articolo/);
    h.op("rientro", { fromWarehouseId: WH.furgone, toWarehouseId: WH.central, lines: [{ productId: cement, quantity: 2 }] });
    expect(error(h.run(closeWarehouse, { id: WH.furgone }))).toBe("");
    expect(h.db.warehouses.find((w) => w.id === WH.furgone)).toMatchObject({ active: false, closedAt: NOW.toISOString() });
    expect(h.op("rientro", { fromWarehouseId: WH.furgone, toWarehouseId: WH.central }).ok).toBe(false);
    expect(validateDatabaseIntegrity(h.db)).toEqual([]);
  });

  it("responsabile obbligatorio per i temporanei", () => {
    expect(h.run(setWarehouseResponsible, { id: WH.furgone, employeeId: null }).ok).toBe(false);
    expect(error(h.run(setWarehouseResponsible, { id: WH.furgone, employeeId: EMP.paolo }))).toBe("");
    expect(h.db.warehouses.find((w) => w.id === WH.furgone)?.responsibleEmployeeId).toBe(EMP.paolo);
    expect(error(h.run(setWarehouseResponsible, { id: WH.bergamo, employeeId: null }))).toBe("");
  });

  describe("ubicazioni", () => {
    const create = (warehouseId: string, name: string, parentId: string | null = null) => h.run(createLocation, { warehouseId, name, parentId });

    it("due livelli al massimo: il terzo è rifiutato", () => {
      const top = create(WH.bergamo, "Scaffale Z");
      expect(top.ok).toBe(true);
      if (!top.ok) return;
      const sub = create(WH.bergamo, "Z1", top.value);
      expect(sub.ok).toBe(true);
      if (!sub.ok) return;
      expect(error(create(WH.bergamo, "Z1-a", sub.value))).toMatch(/due livelli/);
    });
    it("il padre deve essere dello stesso magazzino", () => {
      const top = create(WH.bergamo, "Scaffale Z");
      expect(top.ok && error(create(WH.central, "Z1", top.value))).toMatch(/altro magazzino/);
    });
    it("nomi unici tra fratelli senza distinzione tra maiuscole e minuscole", () => {
      // Il seed ha già «Scaffale A» con «A1» nel Centrale.
      const scaffaleA = h.db.locations.find((l) => l.name === "Scaffale A")!;
      expect(error(create(WH.central, "scaffale a"))).toMatch(/Esiste già/);
      expect(error(create(WH.central, " a1 ", scaffaleA.id))).toMatch(/Esiste già/);
      expect(error(create(WH.bergamo, "Scaffale A"))).toBe(""); // altro magazzino: ammesso
      expect(error(create(WH.central, "A1"))).toBe(""); // altro livello: ammesso
    });
    it("ubicazione dell'articolo: una per coppia, nello stesso magazzino", () => {
      const a2 = h.db.locations.find((l) => l.name === "A2")!;
      const other = create(WH.bergamo, "Scaffale Z");
      expect(other.ok && error(h.run(setProductLocation, { productId: cement, warehouseId: WH.central, locationId: other.value }))).toMatch(/non è in/);
      expect(error(h.run(setProductLocation, { productId: cement, warehouseId: WH.central, locationId: a2.id }))).toBe("");
      expect(h.db.productLocations.filter((pl) => pl.productId === cement && pl.warehouseId === WH.central)).toEqual([{ productId: cement, warehouseId: WH.central, locationId: a2.id }]);
      expect(error(h.run(setProductLocation, { productId: cement, warehouseId: WH.central, locationId: null }))).toBe("");
      expect(h.db.productLocations.some((pl) => pl.productId === cement && pl.warehouseId === WH.central)).toBe(false);
      expect(h.run(setProductLocation, { productId: cement, warehouseId: WH.central, locationId: a2.id }, USER.luca).ok).toBe(false);
      expect(validateDatabaseIntegrity(h.db)).toEqual([]);
    });
  });

  describe("Visibilità dei movimenti (stessa regola di can_see_movement)", () => {
    const user = (id: string) => h.db.users.find((u) => u.id === id) as DemoUser;
    const visible = (userId: string, operationId: string) => {
      const scope = movementScope(h.db, user(userId));
      return h.db.movements.filter((m) => m.operationId === operationId).every((m) => scope.canSee(m));
    };
    const opId = (res: ReturnType<typeof h.op>) => (res.ok ? res.value.operationId : "");

    it("affidamento al furgone: lo vedono il titolare e l'operaio responsabile, non un capocantiere che non lo segue", () => {
      const aff = opId(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: WH.furgone, lines: [{ productId: cement, quantity: 2 }] }));
      expect(aff).not.toBe("");
      expect(visible(USER.admin, aff)).toBe(true);
      expect(visible(USER.giuseppe, aff)).toBe(true);
      expect(visible(USER.luca, aff)).toBe(false);
    });
    it("movimenti interni tra magazzini fissi: li vede il capocantiere, non l'operaio", () => {
      const tr = opId(h.op("trasferimento", { fromWarehouseId: WH.central, toWarehouseId: WH.bergamo, lines: [{ productId: cement, quantity: 1 }] }));
      expect(visible(USER.luca, tr)).toBe(true);
      expect(visible(USER.giuseppe, tr)).toBe(false);
    });
    it("magazzino temporaneo di un cantiere non suo: escluso anche se il movimento non ha cantiere", () => {
      const squadraCondominio = h.warehouse({ kind: "squadra", code: "SQ-CON", siteId: SITE.condominio, responsibleEmployeeId: EMP.paolo });
      const aff = opId(h.op("affidamento", { fromWarehouseId: WH.central, toWarehouseId: squadraCondominio, lines: [{ productId: cement, quantity: 1 }] }));
      expect(visible(USER.luca, aff)).toBe(false);
      expect(visible(USER.andrea, aff)).toBe(true);
    });
  });
});
