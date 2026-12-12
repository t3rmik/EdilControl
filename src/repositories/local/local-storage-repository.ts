import { z } from "zod";
import type { DemoDatabase } from "@/types/domain";
import type { DataRepository, LoadResult } from "@/repositories/interfaces";
import { SCHEMA_VERSION } from "@/lib/seed/demo-seed";

export const STORAGE_KEY = "edilcontrol:db";

/**
 * Validazione strutturale minima del documento salvato: verifica che tutte le
 * collezioni esistano e siano array. (La validazione di dettaglio avviene nei servizi.)
 */
const collection = z.array(z.object({ id: z.string() }).loose());
const warehouseKind = z.enum(["principale", "deposito", "furgone", "squadra", "cantiere"]);
const storedSchema = z
  .object({
    schemaVersion: z.number().int(),
    seededAt: z.string(),
    organization: z.object({ id: z.string(), name: z.string() }).loose(),
    users: collection,
    employees: collection,
    siteAssignments: collection,
    sites: collection,
    issues: collection,
    activities: collection,
    dailyReports: collection,
    workEntries: collection,
    photos: collection,
    warehouses: z.array(z.object({ id: z.string(), kind: warehouseKind, active: z.boolean() }).loose()),
    warehouseRenames: collection,
    locations: collection,
    productLocations: z.array(z.object({ productId: z.string(), warehouseId: z.string(), locationId: z.string() }).loose()),
    products: collection,
    productCategories: collection,
    movements: collection,
    stockOperations: collection,
    stockCounts: collection,
    materialRequests: collection,
    suppliers: collection,
    purchaseOrders: collection,
    equipment: collection,
    equipmentAssignments: collection,
    documents: collection,
    expenses: collection,
    notifications: collection,
    auditLogs: collection,
    counters: z.record(z.string(), z.number()),
  })
  .loose();

const arrayOr = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * Migrazioni dello schema demo: chiave = versione di partenza.
 * v1 → v2: aggiunta la collezione dei lavori registrati dagli operai (dati esistenti conservati).
 * v2 → v3 (magazzino): ogni magazzino riceve il tipo («principale» se `isMain`, altrimenti «deposito»), è attivo e
 *   senza responsabile, targa, cantiere o mezzo; nuove collezioni vuote (ubicazioni, ubicazioni degli articoli,
 *   operazioni). Movimenti e tutti gli altri dati restano INVARIATI: la giacenza non cambia.
 * v3 → v4: collezione delle categorie degli articoli; ogni articolo riceve categoria e sottocategoria vuote.
 * v5 → v6: storico dei nomi dei magazzini (collezione vuota).
 */
const MIGRATIONS: Record<number, (db: Record<string, unknown>) => Record<string, unknown>> = {
  1: (db) => ({ ...db, schemaVersion: 2, workEntries: Array.isArray(db.workEntries) ? db.workEntries : [] }),
  2: (db) => ({
    ...db,
    schemaVersion: 3,
    warehouses: arrayOr(db.warehouses).map((raw) => {
      const w = raw as Record<string, unknown>;
      return {
        ...w,
        kind: w.isMain === true ? "principale" : "deposito",
        active: true,
        closedAt: null,
        createdAt: typeof w.createdAt === "string" ? w.createdAt : db.seededAt,
        responsibleEmployeeId: null,
        plate: null,
        siteId: null,
        equipmentId: null,
      };
    }),
    locations: arrayOr(db.locations),
    productLocations: arrayOr(db.productLocations),
    stockOperations: arrayOr(db.stockOperations),
  }),
  // v3 → v4: categorie a due livelli; gli articoli esistenti restano senza categoria (nessun altro dato cambia).
  3: (db) => ({
    ...db,
    schemaVersion: 4,
    productCategories: arrayOr(db.productCategories),
    products: arrayOr(db.products).map((raw) => {
      const pr = raw as Record<string, unknown>;
      return { ...pr, categoryId: pr.categoryId ?? null, subcategoryId: pr.subcategoryId ?? null };
    }),
  }),
  // v4 → v5: conte di fine giornata; le operazioni esistenti non nascono da una conta.
  4: (db) => ({
    ...db,
    schemaVersion: 5,
    stockCounts: arrayOr(db.stockCounts),
    stockOperations: arrayOr(db.stockOperations).map((raw) => {
      const o = raw as Record<string, unknown>;
      return { ...o, countId: o.countId ?? null, adjustmentReason: o.adjustmentReason ?? null };
    }),
  }),
  // v5 → v6: storico dei nomi dei magazzini (vuoto: i nomi attuali restano quelli di sempre).
  5: (db) => ({ ...db, schemaVersion: 6, warehouseRenames: arrayOr(db.warehouseRenames) }),
};

/**
 * Porta un documento salvato alla versione corrente e ne verifica la struttura. Funzione pura (usata da `load`
 * e dai test). Errore se il documento è di una versione più recente o non è valido dopo la migrazione.
 */
export function migrateStoredDatabase(raw: Record<string, unknown>): { db: DemoDatabase; migratedFrom?: number } {
  if (Number(raw.schemaVersion) > SCHEMA_VERSION) throw new Error("i dati sono stati salvati da una versione più recente dell'app");
  const { db, from } = migrate(raw);
  if (!storedSchema.safeParse(db).success) throw new Error("i dati salvati sono danneggiati");
  return { db: db as unknown as DemoDatabase, migratedFrom: from };
}

function migrate(raw: Record<string, unknown>): { db: Record<string, unknown>; from?: number } {
  let version = Number(raw.schemaVersion);
  const from = version;
  let db = raw;
  while (version < SCHEMA_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) throw new Error(`Nessuna migrazione disponibile dalla versione ${version}`);
    db = step(db);
    version = Number(db.schemaVersion);
  }
  return { db, from: from !== SCHEMA_VERSION ? from : undefined };
}

export class LocalStorageRepository implements DataRepository {
  readonly kind = "local" as const;

  async load(): Promise<LoadResult> {
    if (typeof window === "undefined") return { status: "empty" };
    const text = window.localStorage.getItem(STORAGE_KEY);
    if (!text) return { status: "empty" };
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (Number(parsed.schemaVersion) > SCHEMA_VERSION) {
        return { status: "invalid", reason: "i dati sono stati salvati da una versione più recente dell'app" };
      }
      const { db, from } = migrate(parsed);
      const check = storedSchema.safeParse(db);
      if (!check.success) return { status: "invalid", reason: "i dati salvati sono danneggiati" };
      return { status: "ok", db: db as unknown as DemoDatabase, migratedFrom: from };
    } catch {
      return { status: "invalid", reason: "i dati salvati sono danneggiati" };
    }
  }

  async save(db: DemoDatabase): Promise<void> {
    this.saveSync(db);
  }

  /** Salvataggio sincrono: lo store lo usa per garantire l'atomicità stato ↔ storage. */
  saveSync(db: DemoDatabase): void {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
  }

  async clear(): Promise<void> {
    window.localStorage.removeItem(STORAGE_KEY);
  }

  usageBytes(): number | null {
    if (typeof window === "undefined") return null;
    const text = window.localStorage.getItem(STORAGE_KEY);
    return text ? new Blob([text]).size : 0;
  }
}
