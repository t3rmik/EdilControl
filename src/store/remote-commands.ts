/**
 * Scritture verso Supabase (pacchetto 4a): lista bianca dei comandi e payload delle RPC.
 *
 * Ogni comando collega un'azione di dominio (usata in locale SOLO per validare, con gli stessi messaggi della
 * demo) alla scrittura sul server. Regole dei payload:
 * - chiavi di idempotenza: si invia solo l'UUID di `useOperationKey`; il prefisso (`op:`, `manual:`, `consumo:`,
 *   `request:…`, `order:…`) lo aggiunge il server;
 * - i movimenti non inviano mai costi, autore o data: li decide il server. Il costo unitario si invia solo
 *   dalla scheda articolo del titolare (`products.unit_cost`, il costo anagrafico);
 * - gli id nuovi (articolo, rapportino, righe) sono generati dal client: un reinvio non crea doppioni.
 *
 * Pacchetto 7c: lavori degli operai (register/update/review_work_entry, solo online) e rapportino con
 * `save_daily_report_with_work` (in coda, ripiego su `save_daily_report` se la funzione manca).
 *
 * Tutto ciò che non è qui resta «Disponibile a breve» in modalità Supabase: nessun salvataggio locale silenzioso.
 */
import type { DemoDatabase, DemoUser, ID } from "@/types/domain";
import type { StockOperationResult as StockOperationResultT } from "@/features/inventory/operations";
import type { Action } from "@/lib/domain/core";
import type { ReadTable } from "@/repositories/supabase/mappers";
import type { ManualMovementInput, StockCountInput, StockOperationInput, WarehouseInput } from "@/lib/validation/schemas";
import { createProduct, updateProduct, registerConsumption, registerManualMovement } from "@/features/inventory/service";
import {
  closeWarehouse,
  createLocation,
  createWarehouse,
  renameLocation,
  renameWarehouse,
  setLocationActive,
  setProductLocation,
  setWarehouseResponsible,
} from "@/features/inventory/warehouses";
import { registerStockCount, type StockCountResult } from "@/features/inventory/temporary";
import { registerStockOperation } from "@/features/inventory/operations";
import { createProductCategory, renameProductCategory, setProductCategoryActive } from "@/features/inventory/categories";
import { importInitialInventory, importPayload, type InitialInventoryResult } from "@/features/inventory/import-csv";
import { receiveOrder } from "@/features/procurement/orders";
import { deliverRequest } from "@/features/procurement/requests";
import { assignAndConsume, type AssignConsumeResult } from "@/features/inventory/operations";
import { regularizeReportReturn } from "@/features/reports/service";
import type { AssignConsumeInput } from "@/lib/validation/schemas";
import { saveReportDraft, submitReport } from "@/features/reports/service";
import { confirmWorkEntry, registerWork, requestWorkEntryCorrection, updateWorkEntry } from "@/features/worker/service";
import { MOVEMENT_TYPE, STOCK_OPERATION_KIND } from "@/config/labels";
import { formatDate, formatQty } from "@/lib/utils/format";
import { QUEUED_COMMANDS, type QueuedCommandName, type QueuedSendResult } from "@/store/outbox/commands";
import type { OutboxArea } from "@/store/outbox/types";
import { uuid } from "@/lib/utils/id";

/** Tabelle scritte direttamente (insert/update consentiti dalle policy RLS); tutto il resto passa dalle RPC. */
export type WritableTable = "products";

/** Scritture sul server. Ogni errore è una `RemoteWriteError` (rete o server). */
export interface RemoteWriter {
  rpc(name: string, args: Record<string, unknown>): Promise<unknown>;
  insert(table: WritableTable, row: Record<string, unknown>): Promise<void>;
  update(table: WritableTable, id: string, patch: Record<string, unknown>): Promise<void>;
}

export interface RemoteSendContext<I, T> {
  input: I;
  /** Esito dell'azione locale (solo validazione): stato simulato e valore, con gli id generati dal client. */
  local: { db: DemoDatabase; value: T };
  /** Stato prima dell'azione (quello letto dal server). */
  before: DemoDatabase;
  user: DemoUser;
}

export interface RemoteSendResult<T> {
  value: T;
  /** Il server ha riconosciuto un reinvio (stessa chiave, stesso contenuto): nulla di nuovo registrato. */
  duplicate?: boolean;
}

/** Operazione pronta per la coda offline: comando del registro, payload e testo per le liste. */
export interface QueuedCall {
  command: QueuedCommandName;
  payload: Record<string, unknown>;
  summary: string;
  area: OutboxArea;
  /** Voci collegate (id del rapportino). */
  group: string | null;
}

/**
 * Comando che passa dalla coda offline (pacchetto 4b). Il payload si costruisce alla registrazione, dal
 * risultato dell'azione locale: dopo una chiusura della pagina lo stato simulato non esiste più.
 */
export interface QueueSpec<I, T> {
  /** Chiave di idempotenza dell'input (moduli con `useOperationKey`); assente = generata dalla coda. */
  key(input: I): string | undefined;
  build(ctx: RemoteSendContext<I, T> & { operationKey: string; clientRecordedAt: string }): QueuedCall;
  /** Valore per il modulo: dalla risposta del server, o (`null`) dall'azione locale se l'invio è rimasto in coda. */
  value(ctx: RemoteSendContext<I, T>, result: QueuedSendResult | null): T;
}

export interface RemoteCommand<I, T> {
  /** Nome per i log, per la chiave di «una scrittura alla volta» e per le voci della coda. */
  name: string;
  send(writer: RemoteWriter, ctx: RemoteSendContext<I, T>): Promise<RemoteSendResult<T>>;
  /**
   * Tabelle da rileggere dopo la conferma. Movimenti nuovi, giacenze, audit e notifiche si rileggono sempre
   * (aggiornamento rapido): qui solo le altre.
   */
  reload: readonly ReadTable[];
  /** Presente se il comando passa dalla coda offline. */
  queue?: QueueSpec<I, T>;
}

// ---------------------------------------------------------------------------
// Payload (funzioni pure, testate in tests/remote-commands.test.ts)
// ---------------------------------------------------------------------------

const orNull = (v: string | null | undefined) => (v ? v : null);

/** Articolo per insert/update su `products`. `unit_cost` solo se noto (il titolare lo vede e lo modifica). */
export function productRow(db: DemoDatabase, id: ID): Record<string, unknown> {
  const p = db.products.find((x) => x.id === id);
  if (!p) throw new Error("Articolo non trovato dopo la validazione");
  const row: Record<string, unknown> = {
    sku: p.sku,
    name: p.name,
    category: p.category,
    category_id: orNull(p.categoryId),
    subcategory_id: orNull(p.subcategoryId),
    description: p.description,
    unit: p.unit,
    min_stock: p.minStock,
    supplier_id: orNull(p.supplierId),
    location: p.location,
    active: p.active,
  };
  if (typeof p.unitCost === "number" && Number.isFinite(p.unitCost)) row.unit_cost = p.unitCost;
  return row;
}

/** `register_stock_operation`: testata e righe dal modulo, chiave = solo UUID. */
export function stockOperationPayload(values: StockOperationInput, operationKey: string): Record<string, unknown> {
  return {
    kind: values.kind,
    operation_key: operationKey,
    from_warehouse_id: orNull(values.fromWarehouseId),
    to_warehouse_id: orNull(values.toWarehouseId),
    site_id: orNull(values.siteId),
    supplier_id: orNull(values.supplierId),
    employee_id: orNull(values.employeeId),
    adjustment: values.kind === "rettifica" ? values.adjustment : null,
    reason: values.reason,
    note: values.note,
    document_ref: values.documentRef,
    lines: values.lines.map((l) => ({ product_id: l.productId, quantity: l.quantity })),
  };
}

const MANUAL_TO_OPERATION = {
  carico_iniziale: "carico",
  acquisto: "acquisto",
  trasferimento: "trasferimento",
  rettifica: "rettifica",
  reso_fornitore: "reso_fornitore",
  reso_cantiere: "reso_cantiere",
} as const satisfies Record<Exclude<ManualMovementInput["type"], "scarico_cantiere">, StockOperationInput["kind"]>;

export type ManualMovementCall =
  | { rpc: "register_stock_movement"; args: { p_movement: Record<string, unknown> } }
  | { rpc: "register_stock_operation"; args: { p_operation: Record<string, unknown> } };

/**
 * Movimento manuale del titolare. Lo scarico da un magazzino fisso verso un cantiere è un movimento singolo
 * (`register_stock_movement`, modalità `manuale`); tutti gli altri tipi sono operazioni di una riga.
 */
export function manualMovementCall(v: ManualMovementInput, operationKey: string): ManualMovementCall {
  if (v.type === "scarico_cantiere") {
    return {
      rpc: "register_stock_movement",
      args: {
        p_movement: {
          mode: "manuale",
          type: "scarico_cantiere",
          product_id: v.productId,
          quantity: v.quantity,
          from_warehouse_id: orNull(v.fromWarehouseId),
          site_id: orNull(v.siteId),
          reason: v.reason,
          document_ref: v.documentRef,
          operation_key: operationKey,
        },
      },
    };
  }
  const kind = MANUAL_TO_OPERATION[v.type];
  const single = v.fromWarehouseId ?? v.toWarehouseId;
  const from = kind === "trasferimento" || kind === "reso_fornitore" ? v.fromWarehouseId : null;
  const to = kind === "carico" || kind === "acquisto" || kind === "trasferimento" || kind === "reso_cantiere" ? v.toWarehouseId : null;
  return {
    rpc: "register_stock_operation",
    args: {
      p_operation: stockOperationPayload(
        {
          kind,
          // La rettifica si registra su un solo magazzino: il verso lo dice `adjustment`.
          fromWarehouseId: kind === "rettifica" ? single : from,
          toWarehouseId: kind === "rettifica" ? null : to,
          siteId: kind === "reso_cantiere" ? v.siteId : null,
          supplierId: kind === "acquisto" || kind === "reso_fornitore" ? v.supplierId : null,
          employeeId: null,
          adjustment: kind === "rettifica" ? v.adjustment : null,
          reason: v.reason,
          note: "",
          documentRef: v.documentRef,
          lines: [{ productId: v.productId, quantity: v.quantity }],
        },
        operationKey,
      ),
    },
  };
}

/** Rapportino in bozza per `save_daily_report`: testata e righe dallo stato validato. Foto e lavori collegati esclusi. */
export function dailyReportPayload(db: DemoDatabase, id: ID): Record<string, unknown> {
  const r = db.dailyReports.find((x) => x.id === id);
  if (!r) throw new Error("Rapportino non trovato dopo la validazione");
  return {
    id: r.id,
    site_id: r.siteId,
    date: r.date,
    weather: r.weather,
    temperature: r.temperature,
    problems: r.problems,
    delays: r.delays,
    notes: r.notes,
    incident: { occurred: r.incident.occurred, description: r.incident.description },
    workers: r.workers.map((w) => ({ employee_id: w.employeeId, hours: w.hours })),
    works: r.works.map((w) => ({ id: w.id, description: w.description, activity_id: orNull(w.activityId), quantity: w.quantity, unit: w.unit })),
    materials: r.materials.map((m) => ({
      id: m.id,
      product_id: m.productId,
      quantity: m.quantity,
      source: m.source,
      warehouse_id: m.source === "magazzino" || m.source === "affidato" ? orNull(m.warehouseId) : null,
      employee_id: m.source === "affidato" ? orNull(m.employeeId) : null,
    })),
  };
}

const positiveLines = (lines: { itemId: ID; quantity: number }[]) =>
  lines.filter((l) => l.quantity > 0).map((l) => ({ item_id: l.itemId, quantity: l.quantity }));

// ---------------------------------------------------------------------------
// Comandi
// ---------------------------------------------------------------------------

const REPORT_TABLES = ["daily_reports", "daily_report_incidents", "daily_report_workers", "daily_report_works", "daily_report_materials", "work_entries", "work_entry_events"] as const;
const WORK_TABLES = ["work_entries", "work_entry_events", "activities"] as const;
const ORDER_TABLES = ["purchase_orders", "purchase_order_items", "purchase_order_deliveries", "purchase_order_delivery_lines", "procurement_events"] as const;
const REQUEST_TABLES = ["material_requests", "material_request_items", "material_request_deliveries", "material_request_delivery_lines", "procurement_events"] as const;

type CommandFor<A> = A extends Action<infer I, infer T> ? RemoteCommand<I, T> : never;

const productCreate: CommandFor<typeof createProduct> = {
  name: "products.create",
  reload: ["products"],
  async send(w, { local }) {
    await w.insert("products", { id: local.value, organization_id: local.db.organization.id, ...productRow(local.db, local.value) });
    return { value: local.value };
  },
};

const productUpdate: CommandFor<typeof updateProduct> = {
  name: "products.update",
  reload: ["products"],
  async send(w, { input, local }) {
    // Disattivazione compresa: `active = false` dalla stessa scheda (gli articoli non si cancellano).
    await w.update("products", input.id, productRow(local.db, input.id));
    return { value: undefined };
  },
};

const locationCreate: CommandFor<typeof createLocation> = {
  name: "locations.create",
  reload: ["warehouse_locations"],
  async send(w, { input, local }) {
    const id = await w.rpc("create_location", { p_warehouse: input.warehouseId, p_parent: orNull(input.parentId), p_name: input.name.trim() });
    return { value: typeof id === "string" ? id : local.value };
  },
};

/** Payload di `create_warehouse`: codice in maiuscolo, targa normalizzata dal server (come plateSchema). */
export function warehousePayload(v: WarehouseInput): Record<string, unknown> {
  return {
    name: v.name.trim(),
    code: v.code.trim().toUpperCase(),
    address: v.address.trim(),
    kind: v.kind,
    responsible_employee_id: orNull(v.responsibleEmployeeId),
    plate: v.kind === "furgone" ? orNull(v.plate) : null,
    site_id: v.kind === "principale" || v.kind === "deposito" ? null : orNull(v.siteId),
    equipment_id: v.kind === "furgone" ? orNull(v.equipmentId) : null,
  };
}

/** Anagrafica dei magazzini: online (operazioni del titolare, non in coda), come le ubicazioni. */
const warehouseCreate: CommandFor<typeof createWarehouse> = {
  name: "warehouses.create",
  reload: ["warehouses"],
  async send(w, { input, local }) {
    const id = await w.rpc("create_warehouse", { p_warehouse: warehousePayload(input) });
    return { value: typeof id === "string" ? id : local.value };
  },
};

const warehouseClose: CommandFor<typeof closeWarehouse> = {
  name: "warehouses.close",
  reload: ["warehouses"],
  async send(w, { input }) {
    const already = await w.rpc("close_warehouse", { p_warehouse: input.id });
    return { value: { duplicate: already === true }, duplicate: already === true };
  },
};

const warehouseResponsible: CommandFor<typeof setWarehouseResponsible> = {
  name: "warehouses.responsible",
  reload: ["warehouses", "audit_logs"],
  async send(w, { input }) {
    await w.rpc("set_warehouse_responsible", { p_warehouse: input.id, p_employee: orNull(input.employeeId) });
    return { value: undefined };
  },
};

const productLocationSet: CommandFor<typeof setProductLocation> = {
  name: "locations.product",
  reload: ["product_locations"],
  async send(w, { input }) {
    await w.rpc("set_product_location", { p_product: input.productId, p_warehouse: input.warehouseId, p_location: orNull(input.locationId) });
    return { value: undefined };
  },
};

const categoryCreate: CommandFor<typeof createProductCategory> = {
  name: "categories.create",
  reload: ["product_categories"],
  async send(w, { input, local }) {
    const id = await w.rpc("create_product_category", { p_parent: orNull(input.parentId), p_name: input.name.trim() });
    return { value: typeof id === "string" ? id : local.value };
  },
};

// 0019 — Impostazioni › Magazzino: rinomina e disattivazione. Solo online (non in coda): sono decisioni del
// titolare da ufficio, il server ricontrolla ruolo, nomi tra fratelli e stato del padre.

/** Payload di `rename_warehouse`: solo nome e indirizzo (tipo, codice, targa e responsabile non cambiano). */
export function renameWarehousePayload(v: { id: string; name: string; address: string }): Record<string, unknown> {
  return { p_warehouse: v.id, p_name: v.name.trim(), p_address: v.address.trim() };
}

const warehouseRename: CommandFor<typeof renameWarehouse> = {
  name: "warehouses.rename",
  reload: ["warehouses", "warehouse_renames"],
  async send(w, { input }) {
    const changed = await w.rpc("rename_warehouse", renameWarehousePayload(input));
    return { value: { changed: changed === true } };
  },
};

const locationRename: CommandFor<typeof renameLocation> = {
  name: "locations.rename",
  reload: ["warehouse_locations"],
  async send(w, { input }) {
    const changed = await w.rpc("rename_location", { p_location: input.id, p_name: input.name.trim() });
    return { value: { changed: changed === true } };
  },
};

const locationActive: CommandFor<typeof setLocationActive> = {
  name: "locations.active",
  reload: ["warehouse_locations"],
  async send(w, { input, local }) {
    const changed = await w.rpc("set_location_active", { p_location: input.id, p_active: input.active });
    return { value: { changed: changed === true, children: local.value.children } };
  },
};

const categoryRename: CommandFor<typeof renameProductCategory> = {
  name: "categories.rename",
  reload: ["product_categories"],
  async send(w, { input }) {
    const changed = await w.rpc("rename_product_category", { p_category: input.id, p_name: input.name.trim() });
    return { value: { changed: changed === true } };
  },
};

const categoryActive: CommandFor<typeof setProductCategoryActive> = {
  name: "categories.active",
  reload: ["product_categories"],
  async send(w, { input, local }) {
    const changed = await w.rpc("set_product_category_active", { p_category: input.id, p_active: input.active });
    return { value: { changed: changed === true, children: local.value.children } };
  },
};

/** Inventario iniziale: online (operazione del titolare da ufficio), tutto o niente sul server. */
const inventoryImport: CommandFor<typeof importInitialInventory> = {
  name: "inventory.import",
  reload: ["products", "product_categories", "warehouse_locations", "product_locations", "stock_operations"],
  async send(w, { input }) {
    const res = (await w.rpc("import_initial_inventory", { p_payload: importPayload(input) })) as
      | { id: string | null; number: string | null; duplicate: boolean; created_products: number }
      | null;
    const value: InitialInventoryResult = {
      operationId: res?.id ?? null,
      number: res?.number ?? null,
      duplicate: Boolean(res?.duplicate),
      createdProducts: Number(res?.created_products) || 0,
    };
    return { value, duplicate: value.duplicate };
  },
};

/**
 * Comando dalla coda offline: `send` (usato solo se l'archivio della coda non è disponibile) passa dallo stesso
 * registro `QUEUED_COMMANDS` con lo stesso payload.
 */
function queued<I, T>(name: string, reload: readonly ReadTable[], spec: QueueSpec<I, T>): RemoteCommand<I, T> {
  return {
    name,
    reload,
    queue: spec,
    async send(w, ctx) {
      const operationKey = spec.key(ctx.input) ?? uuid();
      const call = spec.build({ ...ctx, operationKey, clientRecordedAt: new Date().toISOString() });
      const result = await QUEUED_COMMANDS[call.command](w, call.payload);
      return { value: spec.value(ctx, result), duplicate: result.duplicate };
    },
  };
}

const productName = (db: DemoDatabase, id: ID) => db.products.find((p) => p.id === id)?.name ?? "Articolo";
const qtyOf = (db: DemoDatabase, id: ID, q: number) => {
  const p = db.products.find((x) => x.id === id);
  return p ? formatQty(q, p.unit) : String(q);
};
const siteName = (db: DemoDatabase, id: ID | null | undefined) => (id ? (db.sites.find((s) => s.id === id)?.name ?? "Cantiere") : "");
const withRecordedAt = (payload: Record<string, unknown>, at: string) => ({ ...payload, client_recorded_at: at });

const stockOperation = queued<{ values: StockOperationInput; operationKey: string }, StockOperationResultT>("stock.operation", ["stock_operations"], {
  key: (input) => input.operationKey,
  build: ({ input, before, clientRecordedAt }) => {
    const v = input.values;
    const lines = v.lines.length === 1 ? `${qtyOf(before, v.lines[0].productId, v.lines[0].quantity)} ${productName(before, v.lines[0].productId)}` : `${v.lines.length} articoli`;
    return {
      command: "register_stock_operation",
      payload: withRecordedAt(stockOperationPayload(v, input.operationKey), clientRecordedAt),
      summary: `${STOCK_OPERATION_KIND[v.kind].label} · ${lines}${v.siteId ? ` → ${siteName(before, v.siteId)}` : ""}`,
      area: "magazzino",
      group: null,
    };
  },
  value: ({ local }, res) => {
    const data = (res?.data ?? null) as { id?: string; number?: string; duplicate?: boolean } | null;
    return data?.id ? { operationId: data.id, number: data.number ?? local.value.number, duplicate: data.duplicate === true } : { ...local.value, duplicate: false };
  },
});

/** Conta di fine giornata: payload di `register_stock_count` (chiave conta:{uuid} aggiunta dal server). */
export function stockCountPayload(v: StockCountInput, countKey: string): Record<string, unknown> {
  return {
    count_key: countKey,
    warehouse_id: v.warehouseId,
    lines: v.lines.map((l) => ({ product_id: l.productId, expected: l.expected, counted: l.counted, reason: l.counted !== l.expected ? l.reason : null })),
  };
}

const stockCount = queued<{ values: StockCountInput; countKey: string }, StockCountResult>("stock.count", ["stock_operations", "stock_counts"], {
  key: (input) => input.countKey,
  build: ({ input, before, clientRecordedAt }) => {
    const v = input.values;
    const wh = before.warehouses.find((x) => x.id === v.warehouseId)?.name ?? "Magazzino";
    const diffs = v.lines.filter((l) => l.counted !== l.expected).length;
    return {
      command: "register_stock_count",
      payload: withRecordedAt(stockCountPayload(v, input.countKey), clientRecordedAt),
      summary: `Conta di fine giornata · ${wh} · ${v.lines.length} articoli, ${diffs === 0 ? "nessuna differenza" : `${diffs} ${diffs === 1 ? "differenza" : "differenze"}`}`,
      area: "magazzino",
      group: null,
    };
  },
  value: ({ local }, res) => {
    const data = (res?.data ?? null) as { id?: string; number?: string; duplicate?: boolean; differences?: number; operations?: { id: string; number: string; reason: string }[] } | null;
    if (!data?.id) return { ...local.value, duplicate: false };
    return {
      countId: data.id,
      number: data.number ?? local.value.number,
      duplicate: data.duplicate === true,
      differences: Number(data.differences ?? local.value.differences) || 0,
      operations: (data.operations ?? []).map((o) => ({ id: o.id, number: o.number, reason: o.reason as StockCountResult["operations"][number]["reason"] })),
    };
  },
});

const manualMovement = queued<{ values: ManualMovementInput; operationKey: string }, { duplicate: boolean }>("stock.manual", ["stock_operations"], {
  key: (input) => input.operationKey,
  build: ({ input, before, clientRecordedAt }) => {
    const v = input.values;
    const call = manualMovementCall(v, input.operationKey);
    const payload = call.rpc === "register_stock_movement" ? call.args.p_movement : call.args.p_operation;
    return {
      command: call.rpc,
      payload: withRecordedAt(payload, clientRecordedAt),
      summary: `${MOVEMENT_TYPE[v.type].label} · ${qtyOf(before, v.productId, v.quantity)} ${productName(before, v.productId)}${v.siteId ? ` → ${siteName(before, v.siteId)}` : ""}`,
      area: "magazzino",
      group: null,
    };
  },
  value: (_ctx, res) => ({ duplicate: res?.duplicate ?? false }),
});

/** Consumo in cantiere: payload di `register_stock_movement` (modalità `consumo`). */
export function consumptionPayload(v: { productId: ID; quantity: number; warehouseId: ID; siteId: ID; note: string; employeeId?: ID | null }, operationKey: string): Record<string, unknown> {
  return {
    ...(v.employeeId ? { employee_id: v.employeeId } : {}),
    mode: "consumo",
    type: "scarico_cantiere",
    product_id: v.productId,
    quantity: v.quantity,
    from_warehouse_id: v.warehouseId,
    site_id: v.siteId,
    reason: v.note.trim() || "Materiale utilizzato in cantiere",
    operation_key: operationKey,
  };
}

const consumption = queued<{ values: Parameters<typeof consumptionPayload>[0]; operationKey: string }, { duplicate: boolean }>("stock.consumption", [], {
  key: (input) => input.operationKey,
  build: ({ input, before, clientRecordedAt }) => {
    const v = input.values;
    return {
      command: "register_stock_movement",
      payload: withRecordedAt(consumptionPayload(v, input.operationKey), clientRecordedAt),
      summary: `Consumo · ${qtyOf(before, v.productId, v.quantity)} ${productName(before, v.productId)} → ${siteName(before, v.siteId)}`,
      area: "magazzino",
      group: null,
    };
  },
  value: (_ctx, res) => ({ duplicate: res?.duplicate ?? false }),
});

const orderReceive: CommandFor<typeof receiveOrder> = {
  name: "orders.receive",
  reload: ORDER_TABLES,
  async send(w, { input }) {
    const n = await w.rpc("receive_purchase_order", {
      p_order: input.id,
      p_warehouse: input.warehouseId,
      p_ddt: input.ddtNumber.trim(),
      p_lines: positiveLines(input.lines),
      p_note: input.note,
      p_operation_key: input.operationKey,
    });
    return { value: { movements: Number(n) || 0, duplicate: false } };
  },
};

const requestDeliver: CommandFor<typeof deliverRequest> = {
  name: "requests.deliver",
  reload: REQUEST_TABLES,
  async send(w, { input }) {
    const n = await w.rpc("deliver_material_request", {
      p_request: input.id,
      p_warehouse: input.warehouseId,
      p_lines: positiveLines(input.lines),
      p_note: input.note,
      p_operation_key: input.operationKey,
    });
    return { value: { movements: Number(n) || 0, duplicate: false } };
  },
};

type SaveInput = Parameters<typeof saveReportDraft>[1];
type SubmitInput = Parameters<typeof submitReport>[1];

const reportLabel = (db: DemoDatabase, id: ID) => {
  const r = db.dailyReports.find((x) => x.id === id);
  return r ? `${siteName(db, r.siteId)} del ${formatDate(r.date)}` : "";
};

/**
 * Payload di `save_daily_report_with_work` (0018): il rapportino, gli id dei lavori da collegare (ordinati, senza
 * doppioni) e la chiave del salvataggio. Si costruisce UNA volta, all'accodamento: il reinvio dalla coda manda gli
 * stessi byte con la stessa chiave, così il server risponde «duplicato» invece di salvare due volte.
 */
export function reportSavePayload(db: DemoDatabase, id: ID, operationKey: string): Record<string, unknown> {
  const r = db.dailyReports.find((x) => x.id === id);
  const ids = [...new Set(r?.workEntryIds ?? [])].sort();
  return { p: dailyReportPayload(db, id), work_entry_ids: ids, operation_key: operationKey };
}

export type ReportSaveResult = { id: ID; removedPhotoIds: ID[]; workNotLinked?: boolean };

const reportSave = queued<SaveInput, ReportSaveResult>("reports.save", REPORT_TABLES, {
  key: () => undefined,
  build: ({ local, operationKey }) => ({
    command: "save_daily_report_with_work",
    payload: reportSavePayload(local.db, local.value.id, operationKey),
    summary: `Rapportino ${reportLabel(local.db, local.value.id)} · bozza`,
    area: "rapportini",
    group: local.value.id,
  }),
  // Le foto non passano da qui (archivio non ancora disponibile con il database): nulla da rimuovere.
  value: ({ local }, res) => {
    const data = (res?.data ?? null) as { fallback?: boolean } | null;
    const wanted = local.db.dailyReports.find((r) => r.id === local.value.id)?.workEntryIds?.length ?? 0;
    // Ripiego: rapportino salvato, lavori non collegati. Lo si dichiara solo se c'erano lavori da collegare.
    return { id: local.value.id, removedPhotoIds: [], ...(data?.fallback && wanted > 0 ? { workNotLinked: true } : {}) };
  },
});

// ---------------------------------------------------------------------------
// Lavori degli operai (0018): solo online, con la chiave del modulo (stessa chiave = nessun doppione)
// ---------------------------------------------------------------------------

type WorkContent = { hours: number; progress: number; description: string; notes?: string; warehouseId: ID | null; materials: { productId: ID; quantity: number }[] };

/** Contenuto di un lavoro per `register_work_entry` / `update_work_entry`. Le foto restano fuori (archivio non collegato). */
export function workContentPayload(v: WorkContent): Record<string, unknown> {
  const materials = v.materials.filter((m) => m.productId).map((m) => ({ product_id: m.productId, quantity: m.quantity }));
  return {
    hours: v.hours,
    progress: v.progress,
    description: v.description.trim(),
    notes: (v.notes ?? "").trim(),
    warehouse_id: materials.length ? orNull(v.warehouseId) : null,
    materials,
    photo_ids: [],
  };
}

const workRegister: CommandFor<typeof registerWork> = {
  name: "work.register",
  reload: WORK_TABLES,
  async send(w, { input }) {
    const res = (await w.rpc("register_work_entry", { p: { ...workContentPayload(input), activity_id: input.activityId, operation_key: input.operationKey } })) as
      | { id: string; number: string; duplicate: boolean }
      | null;
    return { value: { id: res?.id ?? "", number: res?.number ?? "", duplicate: Boolean(res?.duplicate), photos: 0 }, duplicate: Boolean(res?.duplicate) };
  },
};

const workUpdate: CommandFor<typeof updateWorkEntry> = {
  name: "work.update",
  reload: WORK_TABLES,
  async send(w, { input }) {
    if (!input.operationKey) throw new Error("Chiave della correzione mancante");
    const res = (await w.rpc("update_work_entry", { p: { ...workContentPayload(input), id: input.id, operation_key: input.operationKey } })) as { duplicate?: boolean } | null;
    return { value: { removedPhotoIds: [] }, duplicate: Boolean(res?.duplicate) };
  },
};

/** Payload di `review_work_entry`: conferma o richiesta di correzione. */
export function reviewPayload(id: ID, action: "conferma" | "correzione", note: string, operationKey: string): Record<string, unknown> {
  return { id, action, note: note.trim(), operation_key: operationKey };
}

const workConfirm: CommandFor<typeof confirmWorkEntry> = {
  name: "work.confirm",
  reload: WORK_TABLES,
  async send(w, { input }) {
    if (!input.operationKey) throw new Error("Chiave della conferma mancante");
    const res = (await w.rpc("review_work_entry", { p: reviewPayload(input.id, "conferma", input.note ?? "", input.operationKey) })) as { duplicate?: boolean } | null;
    return { value: undefined, duplicate: Boolean(res?.duplicate) };
  },
};

const workCorrection: CommandFor<typeof requestWorkEntryCorrection> = {
  name: "work.correction",
  reload: WORK_TABLES,
  async send(w, { input }) {
    if (!input.operationKey) throw new Error("Chiave della richiesta mancante");
    const res = (await w.rpc("review_work_entry", { p: reviewPayload(input.id, "correzione", input.reason, input.operationKey) })) as { duplicate?: boolean } | null;
    return { value: undefined, duplicate: Boolean(res?.duplicate) };
  },
};

const reportSubmit = queued<SubmitInput, { movements: number; corrections: number }>("reports.submit", REPORT_TABLES, {
  key: () => undefined,
  // Il server scarica le righe «magazzino» non ancora movimentate; le righe già scaricate non cambiano
  // (save_daily_report le blocca), quindi non esistono rettifiche dei consumi.
  build: ({ input, local, operationKey }) => ({
    command: "submit_daily_report",
    payload: { report_id: input.id, operation_key: operationKey },
    summary: `Invio rapportino ${reportLabel(local.db, input.id)}`,
    area: "rapportini",
    group: input.id,
  }),
  value: ({ local }, res) => {
    const data = (res?.data ?? null) as { movements?: number } | null;
    return { movements: res ? Number(data?.movements) || 0 : local.value.movements, corrections: 0 };
  },
});

/** «Affida e consuma» (titolare): payload di `assign_and_consume` (chiave affcons:{uuid} aggiunta dal server). */
export function assignConsumePayload(v: AssignConsumeInput, operationKey: string): Record<string, unknown> {
  return {
    operation_key: operationKey,
    from_warehouse_id: v.fromWarehouseId,
    to_warehouse_id: orNull(v.toWarehouseId),
    site_id: v.siteId,
    employee_id: v.employeeId,
    reason: v.reason,
    note: v.note,
    document_ref: v.documentRef,
    lines: v.lines.map((l) => ({ product_id: l.productId, quantity: l.quantity })),
  };
}

const assignConsume = queued<{ values: AssignConsumeInput; operationKey: string }, AssignConsumeResult>("stock.assign_consume", ["stock_operations"], {
  key: (input) => input.operationKey,
  build: ({ input, before, clientRecordedAt }) => {
    const v = input.values;
    const lines = v.lines.length === 1 ? `${qtyOf(before, v.lines[0].productId, v.lines[0].quantity)} ${productName(before, v.lines[0].productId)}` : `${v.lines.length} articoli`;
    return {
      command: "assign_and_consume",
      payload: withRecordedAt(assignConsumePayload(v, input.operationKey), clientRecordedAt),
      summary: `Affida e consuma · ${lines} → ${siteName(before, v.siteId)}`,
      area: "magazzino",
      group: null,
    };
  },
  value: ({ local }, res) => {
    const d = (res?.data ?? null) as { affidamento?: { id: string; number: string }; consumo?: { id: string; number: string }; duplicate?: boolean } | null;
    return d?.affidamento && d.consumo ? { affidamento: d.affidamento, consumo: d.consumo, duplicate: d.duplicate === true } : { ...local.value, duplicate: false };
  },
});

/** «Regolarizza reso» (titolare): solo online, è una decisione dell'ufficio sul registro. */
const returnRegularize: CommandFor<typeof regularizeReportReturn> = {
  name: "reports.regularize_return",
  reload: [...REPORT_TABLES],
  async send(w, { input }) {
    const r = (await w.rpc("regularize_report_return", {
      p: { operation_key: input.operationKey, report_id: input.reportId, line_id: input.lineId, to_warehouse_id: input.toWarehouseId, quantity: input.quantity, reason: input.reason },
    })) as { movement_id: string; quantity: number; duplicate: boolean } | null;
    const value = { movementId: r?.movement_id ?? "", quantity: Number(r?.quantity) || input.quantity, duplicate: r?.duplicate === true };
    return { value, duplicate: value.duplicate };
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyAction = Action<any, any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyCommand = RemoteCommand<any, any>;

/** Lista bianca: azione di dominio → scrittura sul server. */
export const REMOTE_COMMANDS: ReadonlyMap<AnyAction, AnyCommand> = new Map<AnyAction, AnyCommand>([
  [createProduct, productCreate],
  [updateProduct, productUpdate],
  [createLocation, locationCreate],
  [createWarehouse, warehouseCreate],
  [closeWarehouse, warehouseClose],
  [setWarehouseResponsible, warehouseResponsible],
  [registerStockCount, stockCount],
  [setProductLocation, productLocationSet],
  [createProductCategory, categoryCreate],
  [renameWarehouse, warehouseRename],
  [renameLocation, locationRename],
  [setLocationActive, locationActive],
  [renameProductCategory, categoryRename],
  [setProductCategoryActive, categoryActive],
  [importInitialInventory, inventoryImport],
  [registerStockOperation, stockOperation],
  [registerManualMovement, manualMovement],
  [registerConsumption, consumption],
  [receiveOrder, orderReceive],
  [deliverRequest, requestDeliver],
  [saveReportDraft, reportSave],
  [registerWork, workRegister],
  [updateWorkEntry, workUpdate],
  [confirmWorkEntry, workConfirm],
  [requestWorkEntryCorrection, workCorrection],
  [submitReport, reportSubmit],
  [assignAndConsume, assignConsume],
  [regularizeReportReturn, returnRegularize],
]);

export function remoteCommandFor<I, T>(action: Action<I, T>): RemoteCommand<I, T> | null {
  return (REMOTE_COMMANDS.get(action as AnyAction) as RemoteCommand<I, T> | undefined) ?? null;
}

/** Comando di dominio dal nome (voci della coda): azione per la validazione delle voci successive e comando. */
export function remoteCommandByName(name: string): { action: AnyAction; command: AnyCommand } | null {
  for (const [action, command] of REMOTE_COMMANDS) if (command.name === name) return { action, command };
  return null;
}
