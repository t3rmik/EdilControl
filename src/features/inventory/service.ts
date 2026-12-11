import type { ID, Product } from "@/types/domain";
import {
  consumptionSchema,
  manualMovementSchema,
  productSchema,
  type ConsumptionInput,
  type ManualMovementInput,
  type ProductInput,
} from "@/lib/validation/schemas";
import {
  type Action,
  DomainError,
  addAudit,
  assertCan,
  assertSiteAccess,
  findOrThrow,
  guard,
  iso,
  ok,
  replaceById,
} from "@/lib/domain/core";
import { applyMovements, isPermanentWarehouse, siteReturnError, type MovementDraft } from "@/lib/domain/inventory";
import { canConsumeFrom, consumptionScope, materialUser } from "@/lib/domain/allowed-sources";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import { parseInput } from "@/lib/domain/parse";
import { MOVEMENT_TYPE } from "@/config/labels";
import { assertClassification } from "./categories";
import { formatQty } from "@/lib/utils/format";

export const createProduct: Action<ProductInput, ID> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const v = parseInput(productSchema, input);
    if (db.products.some((p) => p.sku.toUpperCase() === v.sku.toUpperCase())) throw new DomainError(`Il codice articolo ${v.sku} è già in catalogo.`);
    assertClassification(db, v.categoryId, v.subcategoryId);
    const product: Product = { id: ctx.newId(), ...v, sku: v.sku.toUpperCase(), createdAt: iso(ctx.now), updatedAt: iso(ctx.now) };
    let next = { ...db, products: [...db.products, product] };
    next = addAudit(next, ctx, { action: "prodotto.creato", entityType: "product", entityId: product.id, summary: `Creato il prodotto ${product.sku} – ${product.name}` });
    return ok(next, product.id);
  });

export const updateProduct: Action<{ id: ID; values: ProductInput }> = (db, { id, values }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const v = parseInput(productSchema, values);
    const current = findOrThrow(db.products, id, "Prodotto");
    if (db.products.some((p) => p.id !== id && p.sku.toUpperCase() === v.sku.toUpperCase())) throw new DomainError(`Il codice articolo ${v.sku} è già in catalogo.`);
    if (v.unit !== current.unit && db.movements.some((m) => m.productId === id)) {
      throw new DomainError("L'unità di misura non può cambiare: esistono movimenti registrati.");
    }
    assertClassification(db, v.categoryId, v.subcategoryId);
    let next = { ...db, products: replaceById(db.products, { ...current, ...v, sku: v.sku.toUpperCase(), updatedAt: iso(ctx.now) }) };
    next = addAudit(next, ctx, { action: "prodotto.modificato", entityType: "product", entityId: id, summary: `Aggiornato il prodotto ${v.sku}` });
    return ok(next, undefined);
  });

/**
 * Idempotenza su tutto il contenuto (come `register_stock_movement`, migrazione 0017): con la stessa chiave
 * prodotto, quantità, tipo e magazzini li confronta `applyMovements`; qui cantiere, fornitore, causale, documento
 * e chi ha usato il materiale. I movimenti precedenti alla 0017 non registravano chi ha usato (`null`).
 */
function assertSameRegistered(db: DemoDatabase, user: DemoUser, d: MovementDraft, requestedEmployee: ID | null | undefined): void {
  const existing = db.movements.find((m) => m.operationKey === d.operationKey);
  if (!existing) return;
  const expectedEmployee = d.type === "scarico_cantiere" ? (requestedEmployee ?? user.employeeId) : (requestedEmployee ?? null);
  const employeeDiffers = existing.employeeId == null ? requestedEmployee != null : existing.employeeId !== expectedEmployee;
  if (
    existing.siteId !== (d.siteId ?? null) ||
    existing.supplierId !== (d.supplierId ?? null) ||
    existing.reason !== d.reason.trim() ||
    existing.documentRef !== (d.documentRef?.trim() ?? "") ||
    employeeDiffers
  ) {
    throw new DomainError("Questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti prima di ripetere.");
  }
}

/**
 * Scarico verso un cantiere (0017): solo da un magazzino temporaneo ammesso nel contesto «consumo», mai da un
 * magazzino fisso; restituisce chi ha usato il materiale (`materialUser`). Magazzino non leggibile in modalità
 * Supabase: decide il server.
 */
function assertConsumption(db: DemoDatabase, user: DemoUser, warehouseId: ID | null | undefined, siteId: ID | null | undefined, requested: ID | null | undefined): ID | null {
  const wh = db.warehouses.find((w) => w.id === warehouseId);
  if (!wh) {
    if (db.stockLevels !== undefined && warehouseId) return requested ?? user.employeeId;
    throw new DomainError("Magazzino di origine non valido.");
  }
  if (isPermanentWarehouse(wh)) {
    throw new DomainError(`Lo scarico verso un cantiere si fa solo da un furgone, una squadra o il magazzino del cantiere, non da ${wh.name}: prima affida il materiale${user.role === "admin" ? " (oppure usa «Affida e consuma»)" : ""}.`);
  }
  if (!siteId) throw new DomainError("Indica il cantiere.");
  if (!canConsumeFrom(db, wh.id, consumptionScope(user, siteId))) throw new DomainError(`Non puoi consumare da ${wh.name} per questo cantiere.`);
  return materialUser(db, user, requested);
}

/** Movimento manuale dal modulo Magazzino (solo titolare / magazziniere). */
export const registerManualMovement: Action<{ values: ManualMovementInput; operationKey: string }, { duplicate: boolean }> = (
  db,
  { values, operationKey },
  ctx,
) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const v = parseInput(manualMovementSchema, values);
    const draft: MovementDraft = {
      productId: v.productId,
      quantity: v.quantity,
      type: v.type,
      reason: v.reason || MOVEMENT_TYPE[v.type].label,
      documentRef: v.documentRef,
      sourceType: "manuale",
      operationKey: `manual:${operationKey}`,
      siteId: null,
      supplierId: null,
    };
    switch (v.type) {
      case "carico_iniziale":
      case "acquisto":
        draft.toWarehouseId = v.toWarehouseId;
        draft.supplierId = v.type === "acquisto" ? v.supplierId : null;
        break;
      case "reso_cantiere": {
        // Non può rientrare più materiale di quello uscito verso il cantiere (scarichi − resi già registrati).
        const error = v.siteId ? siteReturnError(db, v.siteId, v.productId, v.quantity) : null;
        if (error) throw new DomainError(error);
        draft.toWarehouseId = v.toWarehouseId;
        draft.siteId = v.siteId;
        break;
      }
      case "scarico_cantiere":
        draft.fromWarehouseId = v.fromWarehouseId;
        draft.siteId = v.siteId;
        break;
      case "reso_fornitore":
        // Stessa regola del modulo: un reso senza fornitore non sarebbe tracciabile.
        if (!v.supplierId) throw new DomainError("Reso a fornitore: indica il fornitore a cui restituisci la merce.");
        draft.fromWarehouseId = v.fromWarehouseId;
        draft.supplierId = v.supplierId;
        break;
      case "trasferimento":
        draft.fromWarehouseId = v.fromWarehouseId;
        draft.toWarehouseId = v.toWarehouseId;
        break;
      case "rettifica":
        // Causale di almeno 3 caratteri, come nel modulo: la rettifica deve spiegare la differenza.
        if (v.reason.trim().length < 3) throw new DomainError("Rettifica: scrivi la causale (ad esempio «differenza da inventario fisico»).");
        if (v.adjustment === "aumento") draft.toWarehouseId = v.fromWarehouseId ?? v.toWarehouseId;
        else draft.fromWarehouseId = v.fromWarehouseId ?? v.toWarehouseId;
        draft.reason = v.reason;
        break;
    }
    if (db.movements.some((m) => m.operationKey === draft.operationKey)) {
      assertSameRegistered(db, ctx.user, draft, null);
    } else if (v.type === "scarico_cantiere") {
      draft.employeeId = assertConsumption(db, ctx.user, v.fromWarehouseId, v.siteId, null);
    }
    const res = applyMovements(db, [draft], ctx);
    if (!res.ok) return res;
    if (res.value.created.length === 0) return ok(db, { duplicate: true as boolean }, { duplicate: true });
    const product = findOrThrow(db.products, v.productId, "Prodotto");
    const next = addAudit(res.db, ctx, {
      action: "magazzino.movimento",
      entityType: "warehouse_movement",
      entityId: res.value.created[0].id,
      summary: `${MOVEMENT_TYPE[v.type].label}: ${formatQty(v.quantity, product.unit)} di ${product.name}`,
    });
    return ok(next, { duplicate: false });
  });

/**
 * Scarico diretto di materiale utilizzato in cantiere (titolare e capocantiere).
 * L'operaio non scarica: dichiara i materiali in "Registra lavoro" e il magazzino si aggiorna
 * una volta sola, all'invio del rapportino che usa la registrazione (niente doppio scarico).
 */
export const registerConsumption: Action<{ values: ConsumptionInput; operationKey: string }, { duplicate: boolean }> = (
  db,
  { values, operationKey },
  ctx,
) =>
  guard(() => {
    assertCan(ctx.user, "inventory.unload");
    const v = parseInput(consumptionSchema, values);
    assertSiteAccess(db, ctx.user, v.siteId);
    const draft: MovementDraft = {
      productId: v.productId,
      quantity: v.quantity,
      type: "scarico_cantiere",
      fromWarehouseId: v.warehouseId,
      siteId: v.siteId,
      reason: v.note.trim() || "Materiale utilizzato in cantiere",
      sourceType: "consumo",
      operationKey: `consumo:${operationKey}`,
    };
    // Chi ha usato il materiale: capocantiere sé stesso; il titolare può indicare un'altra persona.
    if (v.employeeId && ctx.user.role !== "admin" && v.employeeId !== ctx.user.employeeId) materialUser(db, ctx.user, v.employeeId);
    if (db.movements.some((m) => m.operationKey === draft.operationKey)) assertSameRegistered(db, ctx.user, draft, v.employeeId);
    else draft.employeeId = assertConsumption(db, ctx.user, v.warehouseId, v.siteId, v.employeeId);
    const res = applyMovements(db, [draft], ctx);
    if (!res.ok) return res;
    if (res.value.created.length === 0) return ok(db, { duplicate: true as boolean }, { duplicate: true });
    const product = findOrThrow(db.products, v.productId, "Prodotto");
    const site = findOrThrow(db.sites, v.siteId, "Cantiere");
    const next = addAudit(res.db, ctx, {
      action: "magazzino.consumo",
      entityType: "warehouse_movement",
      entityId: res.value.created[0].id,
      summary: `Consumo di ${formatQty(v.quantity, product.unit)} di ${product.name} su ${site.name}`,
    });
    return ok(next, { duplicate: false });
  });
