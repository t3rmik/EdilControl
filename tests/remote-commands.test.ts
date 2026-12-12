import { describe, expect, it } from "vitest";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { defaultWarehouse } from "@/lib/domain/inventory";
import { QUEUED_COMMANDS } from "@/store/outbox/commands";
import { REMOTE_COMMANDS, dailyReportPayload, manualMovementCall, productRow, remoteCommandFor, stockOperationPayload } from "@/store/remote-commands";
import { createProduct, registerConsumption, registerManualMovement, updateProduct } from "@/features/inventory/service";
import { saveReportDraft, submitReport } from "@/features/reports/service";
import { approveRequest } from "@/features/procurement/requests";
import { parseServerError } from "@/repositories/supabase/server-errors";
import type { ManualMovementInput } from "@/lib/validation/schemas";
import type { Action } from "@/lib/domain/core";
import { importInitialInventory } from "@/features/inventory/import-csv";
import { createProductCategory } from "@/features/inventory/categories";
import { registerStockCount } from "@/features/inventory/temporary";
import { closeWarehouse, createWarehouse, setWarehouseResponsible } from "@/features/inventory/warehouses";
import { assignConsumePayload, stockCountPayload, warehousePayload } from "@/store/remote-commands";
import { entrustToSite } from "./helpers/entrust";

const db = createDemoDatabase(new Date("2026-12-10T08:00:00Z"));
const product = db.products.find((p) => p.active)!;
const mainWh = defaultWarehouse(db)!;
const otherWh = db.warehouses.find((w) => w.id !== mainWh.id && w.active && (w.kind === "deposito" || w.kind === "principale"))!;
const site = db.sites.find((s) => !s.deletedAt)!;
const supplier = db.suppliers[0];
const KEY = "0b7c4a3e-5d2f-4c1a-9e8b-1f2d3c4b5a69";

const manual = (patch: Partial<ManualMovementInput>): ManualMovementInput => ({
  type: "carico_iniziale", productId: product.id, quantity: 4, fromWarehouseId: null, toWarehouseId: mainWh.id,
  siteId: null, supplierId: null, adjustment: "aumento", reason: "", documentRef: "DDT 12", ...patch,
});

/** Nessun costo, autore o data nei payload dei movimenti; la chiave è solo l'UUID. */
function assertCleanMovementPayload(p: Record<string, unknown>) {
  const json = JSON.stringify(p);
  for (const key of ["unit_cost", "user_id", "occurred_at", "unitCost"]) expect(json).not.toContain(`"${key}"`);
  expect(p.operation_key).toBe(KEY);
}

describe("Payload delle scritture verso Supabase", () => {
  it("movimento manuale: lo scarico a cantiere usa register_stock_movement (modalità manuale)", () => {
    const call = manualMovementCall(manual({ type: "scarico_cantiere", fromWarehouseId: mainWh.id, toWarehouseId: null, siteId: site.id }), KEY);
    expect(call.rpc).toBe("register_stock_movement");
    const p = (call.args as { p_movement: Record<string, unknown> }).p_movement;
    expect(p).toMatchObject({ mode: "manuale", type: "scarico_cantiere", product_id: product.id, quantity: 4, from_warehouse_id: mainWh.id, site_id: site.id });
    assertCleanMovementPayload(p);
  });

  it.each([
    ["carico_iniziale", "carico", { toWarehouseId: mainWh.id }, { from_warehouse_id: null, to_warehouse_id: mainWh.id }],
    ["acquisto", "acquisto", { toWarehouseId: mainWh.id, supplierId: supplier.id }, { to_warehouse_id: mainWh.id, supplier_id: supplier.id }],
    ["trasferimento", "trasferimento", { fromWarehouseId: mainWh.id, toWarehouseId: otherWh.id }, { from_warehouse_id: mainWh.id, to_warehouse_id: otherWh.id }],
    ["rettifica", "rettifica", { fromWarehouseId: mainWh.id, toWarehouseId: null, adjustment: "diminuzione", reason: "Sacchi rotti" }, { from_warehouse_id: mainWh.id, to_warehouse_id: null, adjustment: "diminuzione" }],
    ["reso_fornitore", "reso_fornitore", { fromWarehouseId: mainWh.id, toWarehouseId: null, supplierId: supplier.id }, { from_warehouse_id: mainWh.id, supplier_id: supplier.id, to_warehouse_id: null }],
    ["reso_cantiere", "reso_cantiere", { toWarehouseId: mainWh.id, siteId: site.id }, { to_warehouse_id: mainWh.id, site_id: site.id, from_warehouse_id: null }],
  ] as const)("movimento manuale «%s» → register_stock_operation (%s)", (type, kind, patch, expected) => {
    const call = manualMovementCall(manual({ type, ...patch } as Partial<ManualMovementInput>), KEY);
    expect(call.rpc).toBe("register_stock_operation");
    const p = (call.args as { p_operation: Record<string, unknown> }).p_operation;
    expect(p).toMatchObject({ kind, ...expected, lines: [{ product_id: product.id, quantity: 4 }] });
    if (kind !== "rettifica") expect(p.adjustment).toBeNull();
    if (kind !== "acquisto" && kind !== "reso_fornitore") expect(p.supplier_id).toBeNull();
    assertCleanMovementPayload(p);
  });

  it("operazione di magazzino: chiave senza prefisso (op: lo aggiunge il server)", () => {
    const p = stockOperationPayload(
      { kind: "trasferimento", fromWarehouseId: mainWh.id, toWarehouseId: otherWh.id, siteId: null, supplierId: null, employeeId: null, adjustment: "aumento", note: "", reason: "", documentRef: "", lines: [{ productId: product.id, quantity: 2 }] },
      KEY,
    );
    expect(p.operation_key).toBe(KEY);
    expect(p.adjustment).toBeNull();
    assertCleanMovementPayload(p);
  });

  it("articolo: il costo anagrafico si invia solo se noto (scheda del titolare)", () => {
    expect(productRow(db, product.id)).toMatchObject({ sku: product.sku, unit_cost: product.unitCost });
    const hidden = { ...db, products: db.products.map((p) => (p.id === product.id ? { ...p, unitCost: null } : p)) };
    expect(productRow(hidden, product.id)).not.toHaveProperty("unit_cost");
  });

  it("articolo: categoria e sottocategoria come id (anagrafica a due livelli)", () => {
    const sub = db.productCategories.find((c) => c.parentId)!;
    const classified = { ...db, products: db.products.map((p) => (p.id === product.id ? { ...p, categoryId: sub.parentId, subcategoryId: sub.id } : p)) };
    expect(productRow(classified, product.id)).toMatchObject({ category_id: sub.parentId, subcategory_id: sub.id });
  });

  it("inventario iniziale e categorie: solo online, RPC dedicate con la chiave import:inventario:{magazzino}", async () => {
    const imp = remoteCommandFor(importInitialInventory)!;
    expect(imp.name).toBe("inventory.import");
    expect(imp.queue).toBeUndefined();
    const calls: [string, Record<string, unknown>][] = [];
    const writer = {
      rpc: async (name: string, args: Record<string, unknown>) => {
        calls.push([name, args]);
        return { id: "op-1", number: "MOV-2026-0001", duplicate: false, created_products: 1 };
      },
      insert: async () => {},
      update: async () => {},
    };
    const input = {
      warehouseId: mainWh.id, operationKey: `import:inventario:${mainWh.id}`,
      articles: [{ sku: "ZZX-100", name: "Prova", unit: "pz" as const, minStock: 0, unitCost: 0, supplierId: null, category: "", subcategory: "", location: "", sublocation: "" }],
      lines: [{ sku: "ZZX-100", quantity: 2.5 }],
    };
    const res = await imp.send(writer, { input, before: db, user: db.users[0], local: { db, value: { operationId: null, number: null, duplicate: false, createdProducts: 0 } } });
    expect(calls[0][0]).toBe("import_initial_inventory");
    const payload = calls[0][1].p_payload as Record<string, unknown>;
    expect(payload.operation_key).toBe(`import:inventario:${mainWh.id}`);
    expect(payload.warehouse_id).toBe(mainWh.id);
    expect(payload.lines).toEqual([{ sku: "ZZX-100", quantity: "2.5" }]);
    expect(res.value).toEqual({ operationId: "op-1", number: "MOV-2026-0001", duplicate: false, createdProducts: 1 });
    const cat = remoteCommandFor(createProductCategory)!;
    expect(cat.name).toBe("categories.create");
    expect(cat.queue).toBeUndefined();
  });

  it("rapportino: testata e righe con gli id del client, nessuna foto né stato", () => {
    const report = db.dailyReports.find((r) => r.materials.length > 0 && r.works.length > 0)!;
    const p = dailyReportPayload(db, report.id);
    expect(p).toMatchObject({ id: report.id, site_id: report.siteId, date: report.date, weather: report.weather });
    expect(p).not.toHaveProperty("status");
    expect(p).not.toHaveProperty("number");
    expect(p).not.toHaveProperty("author_id");
    expect(p).not.toHaveProperty("photo_ids");
    const materials = p.materials as { id: string; source: string; warehouse_id: string | null }[];
    expect(materials.map((m) => m.id)).toEqual(report.materials.map((m) => m.id));
    for (const m of materials) if (m.source === "cantiere") expect(m.warehouse_id).toBeNull();
    expect((p.works as { id: string }[]).map((w) => w.id)).toEqual(report.works.map((w) => w.id));
  });

  it("lista bianca: solo magazzino, ubicazioni e rapportino", () => {
    // 0017: + «Affida e consuma» (in coda) e «Regolarizza reso» (solo online).
    // 0019: + rinomina magazzino, rinomina/disattiva ubicazioni e categorie (solo online).
    expect(REMOTE_COMMANDS.size).toBe(28);
    for (const a of [createProduct, updateProduct, registerManualMovement, registerConsumption, saveReportDraft, submitReport] as Action<never, unknown>[]) {
      expect(remoteCommandFor(a)).not.toBeNull();
    }
    expect(remoteCommandFor(approveRequest)).toBeNull();
  });

  it("«Affida e consuma» multi-riga: una sola chiave, tutte le righe in un'unica chiamata", () => {
    const p = assignConsumePayload({ fromWarehouseId: mainWh.id, toWarehouseId: null, siteId: site.id, employeeId: "e1", reason: "Prova", note: "", documentRef: "", lines: [{ productId: "a", quantity: 2 }, { productId: "b", quantity: 1.5 }] }, KEY);
    expect(p).toMatchObject({ operation_key: KEY, to_warehouse_id: null, employee_id: "e1", lines: [{ product_id: "a", quantity: 2 }, { product_id: "b", quantity: 1.5 }] });
    expect(p).not.toHaveProperty("user_id");
  });

  it("errori di permesso e duplicati senza codice EC_*: messaggi comprensibili", () => {
    expect(parseServerError({ message: "new row violates row-level security policy", code: "42501" })?.message).toBe("Non hai i permessi per questa operazione.");
    expect(parseServerError({ message: "duplicate key value", code: "23505" })?.message).toContain("Esiste già");
  });
});

describe("saveReportDraft con id generato dal modulo", () => {
  const user = db.users.find((u) => u.role === "capocantiere")!;
  const ctx = { user, now: new Date("2026-12-10T08:00:00Z"), newId: () => "non-usato" };
  const siteId = db.sites.find((s) => !s.deletedAt && s.foremanId === user.employeeId)!.id;
  const values = {
    siteId, date: "2026-12-10", weather: "sereno" as const, temperature: null, workers: [], works: [], materials: [],
    problems: "", delays: "", incident: { occurred: false, description: "" }, notes: "", photoIds: [],
  };
  const draftId = "6b1f9d0e-7a2c-4e3b-8c5d-0e1f2a3b4c5d";

  it("crea il rapportino con l'id del modulo; un reinvio dopo il salvataggio è un aggiornamento", () => {
    const first = saveReportDraft(db, { values, photos: [], newId: draftId }, ctx);
    expect(first.ok && first.value.id).toBe(draftId);
    if (!first.ok) return;
    const again = saveReportDraft(first.db, { values: { ...values, notes: "Seconda volta" }, photos: [], newId: draftId }, ctx);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.db.dailyReports.filter((r) => r.id === draftId)).toHaveLength(1);
    expect(again.db.dailyReports.find((r) => r.id === draftId)?.notes).toBe("Seconda volta");
  });
});

describe("Comandi della coda offline", () => {
  const qAdmin = db.users.find((u) => u.role === "admin")!;
  const ctxFor = <I, T>(action: Action<I, T>, input: I) => {
    const local = action(db, input, { user: qAdmin, now: new Date(), newId: () => crypto.randomUUID() });
    if (!local.ok) throw new Error(local.error);
    return { input, local: { db: local.db, value: local.value }, before: db, user: qAdmin };
  };

  it("in coda: consumo, movimento manuale, operazione, conta, salvataggio e invio del rapportino; il resto solo online", () => {
    const queued = [...REMOTE_COMMANDS.values()].filter((c) => c.queue).map((c) => c.name).sort();
    expect(queued).toEqual(["reports.save", "reports.submit", "stock.assign_consume", "stock.consumption", "stock.count", "stock.manual", "stock.operation"]);
    expect(Object.keys(QUEUED_COMMANDS).sort()).toEqual(["assign_and_consume", "register_stock_count", "register_stock_movement", "register_stock_operation", "save_daily_report", "save_daily_report_with_work", "submit_daily_report"]);
  });

  it("consumo: register_stock_movement con la stessa chiave e l'ora di registrazione del telefono, senza costi né autore", () => {
    const key = "3c0f4c1e-2b7a-4b8e-9f00-0a1b2c3d4e5f";
    // 0017: si consuma dal materiale affidato al magazzino del cantiere; il titolare indica chi l'ha usato.
    let cdb = db;
    entrustToSite({ get db() { return cdb; }, run: (a, i, u) => { const r = a(cdb, i, { user: cdb.users.find((x) => x.id === (u ?? qAdmin.id))!, now: new Date(), newId: () => crypto.randomUUID() }); if (r.ok) cdb = r.db; return r; } }, site.id, product.id, 2);
    const siteWh = cdb.warehouses.find((w) => w.kind === "cantiere" && w.siteId === site.id && w.active)!;
    const used = cdb.employees.find((e) => e.status === "attivo")!;
    const input = { values: { siteId: site.id, warehouseId: siteWh.id, productId: product.id, quantity: 1, note: "", employeeId: used.id }, operationKey: key };
    const cmd = remoteCommandFor(registerConsumption)!;
    const local = registerConsumption(cdb, input, { user: qAdmin, now: new Date(), newId: () => crypto.randomUUID() });
    if (!local.ok) throw new Error(local.error);
    const ctx = { input, local: { db: local.db, value: local.value }, before: cdb, user: qAdmin };
    const call = cmd.queue!.build({ ...ctx, operationKey: key, clientRecordedAt: "2026-12-10T06:45:00.000Z" });
    expect(call.command).toBe("register_stock_movement");
    expect(call.payload).toMatchObject({ mode: "consumo", operation_key: key, client_recorded_at: "2026-12-10T06:45:00.000Z", employee_id: used.id, from_warehouse_id: siteWh.id });
    for (const k of ["unit_cost", "user_id", "occurred_at"]) expect(call.payload).not.toHaveProperty(k);
    expect(call.summary).toMatch(new RegExp(`Consumo · .*${product.name}.*${site.name}`));
    expect(call.group).toBeNull();
  });

  it("invio del rapportino: submit_daily_report con chiave propria e gruppo = rapportino", () => {
    const draft = db.dailyReports.find((r) => r.status === "bozza");
    if (!draft) return;
    const cmd = remoteCommandFor(submitReport)!;
    const call = cmd.queue!.build({ input: { id: draft.id }, local: { db: db, value: { movements: 0, corrections: 0 } }, before: db, user: qAdmin, operationKey: "k-1", clientRecordedAt: "2026-12-10T06:45:00.000Z" });
    expect(call).toMatchObject({ command: "submit_daily_report", payload: { report_id: draft.id, operation_key: "k-1" }, group: draft.id, area: "rapportini" });
  });

  it("conta di fine giornata: register_stock_count in coda, con la chiave del modulo e senza autore né costi", () => {
    const key = "8d6a2f1e-1b2c-4d3e-8f4a-5b6c7d8e9f00";
    const furgone = db.warehouses.find((w) => w.kind === "furgone")!;
    const product = db.products[0];
    const input = { values: { warehouseId: furgone.id, lines: [{ productId: product.id, expected: 0, counted: 0, reason: "ammanco" as const }] }, countKey: key };
    const cmd = remoteCommandFor(registerStockCount)!;
    expect(cmd.name).toBe("stock.count");
    expect(cmd.queue!.key(input)).toBe(key);
    const call = cmd.queue!.build({ ...ctxFor(registerStockCount, input), operationKey: key, clientRecordedAt: "2026-12-11T17:30:00.000Z" });
    expect(call.command).toBe("register_stock_count");
    // Nessuna differenza: il motivo non si invia.
    expect(call.payload).toEqual({
      count_key: key, warehouse_id: furgone.id, client_recorded_at: "2026-12-11T17:30:00.000Z",
      lines: [{ product_id: product.id, expected: 0, counted: 0, reason: null }],
    });
    expect(call.summary).toMatch(/Conta di fine giornata · .* · 1 articoli, nessuna differenza/);
    expect(stockCountPayload({ warehouseId: "w", lines: [{ productId: "x", expected: 5, counted: 3, reason: "rotto" }] }, "k").lines).toEqual([{ product_id: "x", expected: 5, counted: 3, reason: "rotto" }]);
  });

  it("anagrafica dei magazzini temporanei: solo online, payload di create_warehouse", () => {
    for (const a of [createWarehouse, closeWarehouse, setWarehouseResponsible] as Action<never, unknown>[]) {
      const cmd = remoteCommandFor(a);
      expect(cmd).not.toBeNull();
      expect(cmd!.queue).toBeUndefined();
    }
    expect(warehousePayload({ name: " Furgone AB123CD ", code: "fur-02", address: "", kind: "furgone", responsibleEmployeeId: "e1", plate: "AB123CD", siteId: "s1", equipmentId: "q1" })).toEqual({
      name: "Furgone AB123CD", code: "FUR-02", address: "", kind: "furgone", responsible_employee_id: "e1", plate: "AB123CD", site_id: "s1", equipment_id: "q1",
    });
    expect(warehousePayload({ name: "Squadra", code: "SQ-01", address: "", kind: "squadra", responsibleEmployeeId: "e1", plate: "X", siteId: null, equipmentId: "q1" })).toMatchObject({ plate: null, equipment_id: null });
  });
});
