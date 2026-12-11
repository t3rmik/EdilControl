import { describe, expect, it } from "vitest";
import { SCHEMA_VERSION, createDemoDatabase } from "@/lib/seed/demo-seed";
import { buildStockIndex, isPermanentWarehouse, lowStockProducts, stockFromIndex } from "@/lib/domain/inventory";
import { EMP, EQ_FURGONE, WH } from "@/lib/seed/ids";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";

const NOW = new Date("2026-12-03T10:00:00");

describe("Dataset dimostrativo", () => {
  const db = createDemoDatabase(NOW);

  it("contiene i volumi minimi richiesti", () => {
    expect(db.sites.length).toBeGreaterThanOrEqual(4);
    expect(db.employees).toHaveLength(8);
    expect(db.suppliers).toHaveLength(4);
    expect(db.products.length).toBeGreaterThanOrEqual(15);
    expect(db.dailyReports.length).toBeGreaterThanOrEqual(8);
    expect(db.materialRequests.length).toBeGreaterThanOrEqual(6);
    expect(db.movements.length).toBeGreaterThanOrEqual(20);
    expect(db.activities.length).toBeGreaterThanOrEqual(12);
    expect(db.purchaseOrders.length).toBeGreaterThanOrEqual(4);
    expect(db.documents.length).toBeGreaterThanOrEqual(8);
  });

  it("è deterministico", () => {
    expect(createDemoDatabase(NOW)).toEqual(db);
  });

  it("non ha mai giacenze negative, nemmeno nello storico", () => {
    const sorted = [...db.movements].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
    for (let i = 1; i <= sorted.length; i++) {
      const index = buildStockIndex(sorted.slice(0, i));
      for (const [, byWh] of index) for (const q of byWh.values()) expect(q).toBeGreaterThanOrEqual(0);
    }
  });

  it("ha relazioni valide e numerazioni uniche", () => {
    expect(validateDatabaseIntegrity(db)).toEqual([]);
  });

  it("presenta prodotti sotto scorta coerenti con i movimenti", () => {
    const low = lowStockProducts(db).map((x) => x.product.sku).sort();
    expect(low).toEqual(["CEM-003", "DPI-002", "EDI-003", "PIT-001"]);
    const index = buildStockIndex(db.movements);
    const cement = db.products.find((p) => p.sku === "CEM-001")!;
    expect(stockFromIndex(index, cement.id)).toBe(165);
  });

  it("è alla versione 6 dello schema, con magazzini tipizzati, categorie a due livelli e conte", () => {
    expect(SCHEMA_VERSION).toBe(6);
    expect(db.schemaVersion).toBe(6);
    expect(db.productCategories.filter((c) => !c.parentId).map((c) => c.name)).toEqual(["ATTREZZATURA", "COMPONENTI", "DISPOSITIVI", "DPI-VESTIARIO"]);
    expect(db.productCategories.some((c) => c.name === "PASSANTI a SIGILLO")).toBe(true);
    expect(db.warehouses.map((w) => [w.id, w.kind, w.isMain, w.active])).toEqual([
      [WH.central, "principale", true, true],
      [WH.bergamo, "deposito", false, true],
      [WH.furgone, "furgone", false, true],
    ]);
  });

  it("ha il furgone FUR-01 come magazzino temporaneo, con targa e un operaio responsabile", () => {
    const furgone = db.warehouses.find((w) => w.id === WH.furgone)!;
    expect(isPermanentWarehouse(furgone)).toBe(false);
    expect(furgone.plate).toMatch(/^[A-Z0-9]+$/);
    expect(furgone.equipmentId).toBe(EQ_FURGONE);
    expect(db.equipment.find((e) => e.id === EQ_FURGONE)).toMatchObject({ code: "FUR-01", category: "veicoli" });
    expect(furgone.responsibleEmployeeId).toBe(EMP.giuseppe);
    expect(db.users.find((u) => u.employeeId === furgone.responsibleEmployeeId)?.role).toBe("operaio");
  });

  it("ha ubicazioni a due livelli nel Centrale e alcune ubicazioni degli articoli", () => {
    const top = db.locations.filter((l) => !l.parentId);
    const sub = db.locations.filter((l) => l.parentId);
    expect(top.length).toBeGreaterThanOrEqual(2);
    expect(sub.length).toBeGreaterThanOrEqual(2);
    expect(db.locations.every((l) => l.warehouseId === WH.central)).toBe(true);
    expect(db.productLocations.length).toBeGreaterThanOrEqual(3);
    expect(db.stockOperations).toEqual([]);
  });

  it("le giacenze iniziali non cambiano: nessun movimento sul furgone", () => {
    expect(db.movements.some((m) => m.fromWarehouseId === WH.furgone || m.toWarehouseId === WH.furgone)).toBe(false);
    const index = buildStockIndex(db.movements);
    for (const product of db.products) expect(stockFromIndex(index, product.id, WH.furgone)).toBe(0);
  });

  it("le righe materiali da magazzino dei rapportini inviati hanno un movimento", () => {
    for (const r of db.dailyReports) {
      for (const m of r.materials) {
        if (m.source === "magazzino" && r.status !== "bozza") expect(m.movementId).toBeTruthy();
        if (r.status === "bozza" || m.source === "cantiere") expect(m.movementId).toBeNull();
      }
    }
  });
});
