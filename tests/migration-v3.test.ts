import { describe, expect, it } from "vitest";
import type { DemoDatabase } from "@/types/domain";
import { SCHEMA_VERSION, createDemoDatabase } from "@/lib/seed/demo-seed";
import { buildStockIndex, isPermanentWarehouse, stockFromIndex } from "@/lib/domain/inventory";
import { validateDatabaseIntegrity } from "@/lib/domain/integrity";
import { migrateStoredDatabase } from "@/repositories/local/local-storage-repository";
import { WH } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");

/**
 * Ricostruisce un documento salvato con lo schema v2 a partire dal seed attuale: magazzini senza i campi v3 (e senza
 * i temporanei, che in v2 non esistevano), nessuna collezione nuova, movimenti senza `operationId` / `employeeId`.
 * Passa da JSON come il documento letto da localStorage.
 */
function asStoredV2(db: DemoDatabase): Record<string, unknown> {
  const v3 = JSON.parse(JSON.stringify(db)) as Record<string, unknown>;
  for (const key of ["locations", "productLocations", "stockOperations"]) delete v3[key];
  return {
    ...v3,
    schemaVersion: 2,
    warehouses: db.warehouses.filter(isPermanentWarehouse).map(({ id, name, code, address, isMain }) => ({ id, name, code, address, isMain })),
    movements: db.movements.map((m) => {
      const copy: Partial<typeof m> = { ...m };
      delete copy.operationId;
      delete copy.employeeId;
      return copy;
    }),
  };
}

describe("Migrazione dei dati locali v2 → v3", () => {
  const stored = asStoredV2(createDemoDatabase(NOW));
  const v2Movements = structuredClone(stored.movements) as DemoDatabase["movements"];
  const v2Warehouses = stored.warehouses as { id: string }[];
  const { db, migratedFrom } = migrateStoredDatabase(structuredClone(stored));

  it("porta il documento alla versione corrente", () => {
    expect(SCHEMA_VERSION).toBe(6);
    expect(db.schemaVersion).toBe(6);
    expect(migratedFrom).toBe(2);
  });

  it("lascia i movimenti invariati: stesso numero, stesso contenuto", () => {
    expect(db.movements).toHaveLength(v2Movements.length);
    expect(db.movements).toEqual(v2Movements);
  });

  it("conserva la giacenza di ogni coppia (prodotto, magazzino)", () => {
    const before = buildStockIndex(v2Movements);
    const after = buildStockIndex(db.movements);
    for (const product of db.products) {
      for (const w of v2Warehouses) {
        expect(stockFromIndex(after, product.id, w.id)).toBe(stockFromIndex(before, product.id, w.id));
      }
      expect(stockFromIndex(after, product.id)).toBe(stockFromIndex(before, product.id));
    }
  });

  it("assegna il tipo ai magazzini e i valori predefiniti ai campi nuovi", () => {
    expect(db.warehouses.map((w) => [w.id, w.kind, w.isMain])).toEqual([
      [WH.central, "principale", true],
      [WH.bergamo, "deposito", false],
    ]);
    for (const w of db.warehouses) {
      expect(w).toMatchObject({ active: true, closedAt: null, responsibleEmployeeId: null, plate: null, siteId: null, equipmentId: null });
      expect(w.createdAt).toBe(stored.seededAt);
    }
    expect(db.locations).toEqual([]);
    expect(db.productLocations).toEqual([]);
    expect(db.stockOperations).toEqual([]);
  });

  it("non tocca il resto dei dati", () => {
    for (const key of ["sites", "employees", "products", "dailyReports", "materialRequests", "purchaseOrders", "workEntries", "counters"] as const) {
      expect(db[key]).toEqual(stored[key]);
    }
  });

  it("produce un documento integro", () => {
    expect(validateDatabaseIntegrity(db)).toEqual([]);
  });

  it("migra in sequenza anche un documento v1", () => {
    const v1 = structuredClone(stored);
    delete v1.workEntries;
    const res = migrateStoredDatabase({ ...v1, schemaVersion: 1 });
    expect(res.db.schemaVersion).toBe(6);
    expect(res.migratedFrom).toBe(1);
    expect(res.db.workEntries).toEqual([]);
    expect(res.db.movements).toEqual(v2Movements);
  });

  it("rifiuta un documento di una versione più recente", () => {
    expect(() => migrateStoredDatabase({ ...structuredClone(stored), schemaVersion: SCHEMA_VERSION + 1 })).toThrow();
  });
});
