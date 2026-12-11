import { describe, expect, it } from "vitest";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { COLUMNS, fromRows, READ_TABLES } from "@/repositories/supabase/mappers";
import type { DemoDatabase } from "@/types/domain";
import { seedToReadRows } from "./helpers/supabase-rows";
import { availabilityFromStatus } from "@/lib/domain/people";

const NOW = new Date("2026-12-10T09:00:00.000Z");
const LOADED_AT = "2026-12-10T10:00:00.000Z";

const byId = <T extends { id: string }>(list: T[]) => [...list].sort((a, b) => a.id.localeCompare(b.id));

/** Normalizza le sole differenze documentate tra dominio locale e lettura dal database. */
function normalize(db: DemoDatabase): DemoDatabase {
  return {
    ...db,
    seededAt: LOADED_AT,
    // `document_counters` non è leggibile da `authenticated`: la numerazione la assegna il server.
    counters: {},
    // Gli id dell'audit sono assegnati dal database (bigint) nell'ordine di inserimento.
    auditLogs: db.auditLogs.map((a, i) => ({ ...a, id: String(i + 1) })),
    movements: byId(db.movements),
    productCategories: byId(db.productCategories),
    // 0011: la disponibilità è una colonna generata dal server (attivo / assente / non_attivo).
    employees: db.employees.map((e) => ({ ...e, availability: availabilityFromStatus(e.status!) })),
    // 0017: chi ha usato il materiale della riga; le righe del seed non lo indicano (null dal database).
    dailyReports: db.dailyReports.map((r) => ({ ...r, materials: r.materials.map((l) => ({ ...l, employeeId: l.employeeId ?? null })) })),
  };
}

describe("Mapper Supabase: righe SQL ↔ dominio", () => {
  it("andata e ritorno: seed → righe SQL → dominio restituisce lo stesso DemoDatabase (titolare con i costi)", () => {
    const seed = createDemoDatabase(NOW);
    const { rows, costs } = seedToReadRows(seed);
    const back = fromRows(rows, { loadedAt: LOADED_AT, costs });
    expect({ ...back, movements: byId(back.movements), productCategories: byId(back.productCategories) }).toEqual(normalize(seed));
  });

  it("nessuna lettura usa * né le colonne dei costi", () => {
    for (const t of READ_TABLES) {
      const cols = COLUMNS[t].split(",").map((c) => c.trim());
      expect(cols, t).not.toContain("*");
      expect(cols.every((c) => /^[a-z_]+$/.test(c)), t).toBe(true);
    }
    expect(COLUMNS.products).not.toMatch(/unit_cost/);
    expect(COLUMNS.stock_movements).not.toMatch(/unit_cost/);
    expect(COLUMNS.employees).not.toMatch(/hourly_cost/);
    // Migrazione 0009: dati economici di cantieri e mezzi
    expect(COLUMNS.sites).not.toMatch(/budget|contract_value/);
    // Migrazione 0011: stato, data di assunzione e note dei dipendenti
    expect(COLUMNS.employees).not.toMatch(/\bstatus\b|\bnotes\b|hire_date/);
    expect(COLUMNS.employees).toMatch(/availability/);
    expect(COLUMNS.equipment).not.toMatch(/daily_cost/);
  });

  it("senza le funzioni dei costi (capocantiere, operaio) i costi sono assenti (null), non zero", () => {
    const { rows } = seedToReadRows(createDemoDatabase(NOW));
    const db = fromRows(rows, { loadedAt: LOADED_AT, costs: null });
    expect(db.products.length).toBeGreaterThan(0);
    expect(db.products.every((p) => p.unitCost === null)).toBe(true);
    expect(db.movements.every((m) => m.unitCost === null)).toBe(true);
    expect(db.employees.every((e) => e.hourlyCost === null)).toBe(true);
    expect(db.sites.length).toBeGreaterThan(0);
    expect(db.sites.every((s) => s.budget === null && s.contractValue === null)).toBe(true);
    expect(db.equipment.length).toBeGreaterThan(0);
    expect(db.equipment.every((e) => e.dailyCost === null)).toBe(true);
    // 0011: niente stato, data di assunzione né note; solo la disponibilità
    expect(db.employees.every((e) => e.status === null && e.notes === null && e.hireDate === "" && e.availability !== undefined)).toBe(true);
  });

  it("titolare: budget, importo contrattuale (null = non indicato) e costo giornaliero da site_financials ed equipment_costs", () => {
    const seed = createDemoDatabase(NOW);
    const { rows, costs } = seedToReadRows(seed);
    const db = fromRows(rows, { loadedAt: LOADED_AT, costs });
    expect(db.sites.map((s) => [s.id, s.budget, s.contractValue])).toEqual(seed.sites.map((s) => [s.id, s.budget, s.contractValue]));
    expect(seed.sites.some((s) => s.contractValue === null)).toBe(true);
    expect(db.equipment.map((e) => [e.id, e.dailyCost])).toEqual(seed.equipment.map((e) => [e.id, e.dailyCost]));
    // Cantiere o mezzo non ancora presente fra i valori letti: valore assente, non zero.
    const partial = fromRows(rows, { loadedAt: LOADED_AT, costs: { ...costs, sites: costs.sites.slice(1), equipment: costs.equipment.slice(1) } });
    expect(partial.sites.find((s) => s.id === costs.sites[0].site_id)).toMatchObject({ budget: null, contractValue: null });
    expect(partial.equipment.find((e) => e.id === costs.equipment[0].equipment_id)?.dailyCost).toBeNull();
  });

  it("le collezioni senza tabella restano vuote e le giacenze arrivano da stock_levels()", () => {
    const { rows } = seedToReadRows(createDemoDatabase(NOW));
    const stockLevels = [{ productId: "p", warehouseId: "w", quantity: 3 }];
    const db = fromRows(rows, { loadedAt: LOADED_AT, stockLevels });
    expect(db.workEntries).toEqual([]);
    expect(db.stockLevels).toEqual(stockLevels);
  });
});
