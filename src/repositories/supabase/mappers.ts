/**
 * Conversione tra il modello di dominio (`DemoDatabase`) e le righe delle tabelle SQL.
 *
 * Un solo modulo per i due sensi, usato da:
 * - `scripts/generate-seed-sql.ts` (dominio → righe, per `supabase/seed.sql`);
 * - `SupabaseDataRepository` (righe → dominio, lettura dal database).
 *
 * Regole:
 * - ogni lettura usa l'elenco esplicito di colonne di `COLUMNS`, mai `*`: le colonne dei costi
 *   (`products.unit_cost`, `stock_movements.unit_cost`, `employees.hourly_cost`, migrazione 0006) e i dati
 *   economici di cantieri e mezzi (`sites.budget`, `sites.contract_value`, `equipment.daily_cost`, migrazione
 *   0009) non sono leggibili da `authenticated`; il titolare li legge con `product_costs()`, `movement_costs()`,
 *   `employee_costs()`, `site_financials()` ed `equipment_costs()`;
 * - un costo non leggibile diventa `null` nel dominio (valore assente), non 0;
 * - dei dipendenti `status`, `hire_date` e `notes` li legge solo il titolare (`employee_private()`, migrazione 0011):
 *   gli altri vedono `availability` (attivo / assente / non_attivo);
 * - chi non è titolare legge solo il proprio profilo (migrazione 0010): i nomi degli altri arrivano da
 *   `people_directory()` in `DemoDatabase.people`;
 * - collezioni senza tabella (`workEntries`, chiusure dei residui) restano vuote o assenti.
 */
import type { Database } from "@/types/database";
import type {
  AppNotification,
  AppRole,
  AuditLog,
  DailyReport,
  DemoDatabase,
  DemoUser,
  Employee,
  MaterialRequest,
  Organization,
  PersonRef,
  PhotoRecord,
  Product,
  PurchaseOrder,
  SiteIssue,
  StockCount,
  StockLevel,
  StockMovement,
  WorkEntry,
  WorkEntryReview,
  WorkEntryReviewAction,
} from "@/types/domain";
import { SCHEMA_VERSION } from "@/lib/seed/demo-seed";

type PublicTables = Database["public"]["Tables"];
export type TableName = keyof PublicTables;
type DbRow<T extends TableName> = PublicTables[T]["Row"];

/** Colonne non leggibili dalle tabelle (grant per colonna, migrazioni 0006, 0009 e 0011). */
type CostColumns = {
  products: "unit_cost";
  stock_movements: "unit_cost";
  employees: "hourly_cost" | "status" | "notes" | "hire_date";
  sites: "budget" | "contract_value";
  equipment: "daily_cost";
};
/** Riga come arriva da una lettura: le colonne di costo possono mancare. */
export type ReadRow<T extends TableName> = T extends keyof CostColumns
  ? Omit<DbRow<T>, CostColumns[T]> & Partial<DbRow<T>>
  : DbRow<T>;

type Row = Record<string, unknown>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Autore/riferimento: solo un UUID valido finisce nel database (gli id simbolici della demo diventano NULL). */
export const actor = (id: string | null | undefined) => (id && UUID.test(id) ? id : null);
export const isUuid = (id: string) => UUID.test(id);

// ---------------------------------------------------------------------------
// Colonne lette dall'app (mai `*`)
// ---------------------------------------------------------------------------

/** Tabelle lette dall'app; `document_counters` non è leggibile da `authenticated` (numerazione sul server). */
export const READ_TABLES = [
  "organizations",
  "profiles",
  "employees",
  "sites",
  "site_assignments",
  "equipment",
  "equipment_assignments",
  "warehouses",
  "warehouse_renames",
  "warehouse_locations",
  "suppliers",
  "product_categories",
  "products",
  "product_locations",
  "stock_operations",
  "stock_counts",
  "stock_movements",
  "activities",
  "daily_reports",
  "daily_report_incidents",
  "daily_report_workers",
  "daily_report_works",
  "daily_report_materials",
  "work_entries",
  "work_entry_events",
  "site_issues",
  "photos",
  "purchase_orders",
  "purchase_order_items",
  "purchase_order_deliveries",
  "purchase_order_delivery_lines",
  "material_requests",
  "material_request_items",
  "material_request_deliveries",
  "material_request_delivery_lines",
  "procurement_events",
  "documents",
  "expenses",
  "notifications",
  "notification_reads",
  "audit_logs",
] as const satisfies readonly TableName[];
export type ReadTable = (typeof READ_TABLES)[number];

export const COLUMNS: Record<ReadTable, string> = {
  organizations: "id, name, vat_number, address, city, phone, email",
  profiles: "id, organization_id, full_name, email, role, employee_id, title, active",
  employees: "id, first_name, last_name, job_title, phone, email, site_id, availability, skills, created_at, updated_at",
  sites:
    "id, code, name, client, address, city, description, start_date, expected_end_date, foreman_id, status, progress, notes, created_at, updated_at, deleted_at",
  site_assignments: "id, employee_id, site_id, start_date, end_date, note, created_by",
  equipment:
    "id, code, name, category, status, site_id, responsible_id, purchase_date, next_maintenance, notes, created_at, updated_at",
  equipment_assignments: "id, equipment_id, site_id, responsible_id, start_date, end_date, note, created_by",
  warehouses:
    "id, name, code, address, is_main, kind, active, closed_at, created_at, responsible_employee_id, plate, site_id, equipment_id",
  warehouse_renames: "id, warehouse_id, old_name, old_address, new_name, new_address, changed_at",
  warehouse_locations: "id, warehouse_id, parent_id, name, active, created_at",
  suppliers: "id, name, contact_name, phone, email, address, city, vat_number, categories, notes, active, created_at, updated_at",
  product_categories: "id, parent_id, name, active, created_at",
  products: "id, sku, name, category, category_id, subcategory_id, description, unit, min_stock, supplier_id, location, active, created_at, updated_at",
  product_locations: "id, product_id, warehouse_id, location_id",
  stock_operations:
    "id, number, kind, from_warehouse_id, to_warehouse_id, site_id, supplier_id, employee_id, plate_snapshot, note, reason, document_ref, user_id, operation_key, occurred_at, created_at, count_id, adjustment_reason",
  stock_counts: "id, number, warehouse_id, employee_id, user_id, count_key, lines, occurred_at, created_at",
  stock_movements:
    "id, seq, product_id, quantity, type, occurred_at, user_id, from_warehouse_id, to_warehouse_id, site_id, supplier_id, reason, document_ref, source_type, source_id, operation_key, operation_id, employee_id, created_at",
  activities:
    "id, site_id, title, category, description, assignee_id, start_date, due_date, status, priority, progress, planned_hours, actual_hours, notes, created_at, updated_at",
  daily_reports:
    "id, number, site_id, date, author_id, weather, temperature, problems, delays, notes, status, rejection_reason, submitted_at, reviewed_at, reviewed_by, created_at, updated_at",
  daily_report_incidents: "report_id, occurred, description",
  daily_report_workers: "report_id, employee_id, hours",
  daily_report_works: "id, report_id, position, description, activity_id, quantity, unit",
  daily_report_materials: "id, report_id, product_id, quantity, source, warehouse_id, movement_id, employee_id",
  // 0018: solo le colonne concesse ad `authenticated` (né chiave né hash). Righe filtrate dalla RLS.
  work_entries:
    "id, number, site_id, activity_id, employee_id, author_id, date, description, hours, progress_before, progress_after, warehouse_id, materials, photo_ids, notes, status, correction_reason, reviewed_at, reviewed_by, report_id, event_seq, created_at, updated_at",
  work_entry_events: "id, work_entry_id, seq, at, profile_id, action, note, before, after, report_id",
  site_issues:
    "id, site_id, title, description, severity, status, reported_by, report_id, created_at, resolved_at, resolved_by, resolution_note",
  photos: "id, site_id, report_id, issue_id, caption, file_name, size_bytes, width, height, uploaded_by, taken_at, created_at",
  purchase_orders:
    "id, number, supplier_id, site_id, request_id, order_date, expected_date, status, notes, created_by, created_at, updated_at",
  purchase_order_items: "id, order_id, product_id, quantity, unit_price, quantity_received",
  purchase_order_deliveries: "id, order_id, delivered_at, ddt_number, warehouse_id, user_id, note",
  purchase_order_delivery_lines: "delivery_id, item_id, quantity, movement_id",
  material_requests:
    "id, number, site_id, requester_id, request_date, needed_by, priority, status, notes, rejection_reason, purchase_order_id, created_at, updated_at",
  material_request_items: "id, request_id, product_id, quantity_requested, quantity_approved, quantity_delivered, note",
  material_request_deliveries: "id, request_id, delivered_at, warehouse_id, user_id, note",
  material_request_delivery_lines: "delivery_id, item_id, quantity, movement_id",
  procurement_events: "id, request_id, order_id, at, user_id, label",
  documents:
    "id, name, category, site_id, date, author_id, status, expiry_date, file_name, mime_type, size_bytes, notes, created_at, updated_at, deleted_at",
  expenses: "id, site_id, category, nature, description, amount, date, supplier_id, document_ref, created_by, created_at",
  notifications: "id, type, title, message, href, audience, site_id, dedupe_key, created_at",
  notification_reads: "notification_id, profile_id",
  audit_logs: "id, at, profile_id, action, entity_type, entity_id, summary",
};

/**
 * Ordine stabile per la paginazione (`range`). Le tabelle senza `id` usano le colonne della chiave.
 * Movimenti per `seq` (ordine di registrazione), audit per `id` (bigint crescente).
 */
export const ORDER_BY: Record<ReadTable, string[]> = Object.fromEntries(
  READ_TABLES.map((t) => [t, ["id"]]),
) as Record<ReadTable, string[]>;
ORDER_BY.stock_movements = ["seq"];
ORDER_BY.daily_report_incidents = ["report_id"];
ORDER_BY.daily_report_workers = ["report_id", "employee_id"];
ORDER_BY.purchase_order_delivery_lines = ["delivery_id", "item_id"];
ORDER_BY.material_request_delivery_lines = ["delivery_id", "item_id"];
ORDER_BY.notification_reads = ["notification_id", "profile_id"];
ORDER_BY.notifications = ["created_at", "id"];

// ---------------------------------------------------------------------------
// Dominio → righe (seed)
// ---------------------------------------------------------------------------

/** Righe di tutte le tabelle, nell'ordine in cui il seed le inserisce. */
export interface SeedRows {
  organizations: Row[];
  employees: Row[];
  profiles: Row[];
  sites: Row[];
  /** `employees.site_id` impostato dopo i cantieri (riferimento circolare). */
  employeeSites: { id: string; site_id: string }[];
  site_assignments: Row[];
  equipment: Row[];
  warehouses: Row[];
  warehouse_locations: Row[];
  suppliers: Row[];
  product_categories: Row[];
  products: Row[];
  product_locations: Row[];
  stock_operations: Row[];
  stock_counts: Row[];
  activities: Row[];
  stock_movements: Row[];
  daily_reports: Row[];
  daily_report_incidents: Row[];
  daily_report_workers: Row[];
  daily_report_works: Row[];
  daily_report_materials: Row[];
  site_issues: Row[];
  photos: Row[];
  purchase_orders: Row[];
  purchase_order_items: Row[];
  purchase_order_deliveries: Row[];
  purchase_order_delivery_lines: Row[];
  material_requests: Row[];
  /** `purchase_orders.request_id` impostato dopo le richieste (riferimento circolare). */
  orderRequests: { id: string; request_id: string }[];
  material_request_items: Row[];
  material_request_deliveries: Row[];
  material_request_delivery_lines: Row[];
  procurement_events: Row[];
  equipment_assignments: Row[];
  documents: Row[];
  expenses: Row[];
  notifications: Row[];
  notification_reads: Row[];
  audit_logs: Row[];
  document_counters: Row[];
}

export function toRows(db: DemoDatabase): SeedRows {
  const org = db.organization.id;
  return {
    organizations: [{ id: org, name: db.organization.name, vat_number: db.organization.vatNumber, address: db.organization.address, city: db.organization.city, phone: db.organization.phone, email: db.organization.email }],
    employees: db.employees.map((e) => ({
      id: e.id, organization_id: org, first_name: e.firstName, last_name: e.lastName, job_title: e.jobTitle, phone: e.phone, email: e.email,
      site_id: null, status: e.status ?? "attivo", hire_date: e.hireDate, skills: e.skills, hourly_cost: e.hourlyCost ?? 0, notes: e.notes ?? "",
      created_at: e.createdAt, updated_at: e.updatedAt,
    })),
    profiles: db.users.map((u) => ({
      id: u.id, user_id: null, organization_id: org, full_name: u.fullName, email: u.email, role: u.role, employee_id: u.employeeId, title: u.title, active: true,
    })),
    sites: db.sites.map((s) => ({
      id: s.id, organization_id: org, code: s.code, name: s.name, client: s.client, address: s.address, city: s.city, description: s.description,
      start_date: s.startDate, expected_end_date: s.expectedEndDate, budget: s.budget ?? 0, contract_value: s.contractValue, foreman_id: s.foremanId,
      status: s.status, progress: s.progress, notes: s.notes, created_at: s.createdAt, updated_at: s.updatedAt, deleted_at: s.deletedAt,
    })),
    employeeSites: db.employees.filter((e) => e.siteId).map((e) => ({ id: e.id, site_id: e.siteId as string })),
    site_assignments: db.siteAssignments.map((a) => ({
      id: a.id, organization_id: org, employee_id: a.employeeId, site_id: a.siteId, start_date: a.startDate, end_date: a.endDate, note: a.note, created_by: actor(a.createdBy),
    })),
    equipment: db.equipment.map((e) => ({
      id: e.id, organization_id: org, code: e.code, name: e.name, category: e.category, status: e.status, site_id: e.siteId, responsible_id: e.responsibleId,
      purchase_date: e.purchaseDate, next_maintenance: e.nextMaintenance, daily_cost: e.dailyCost ?? 0, notes: e.notes, created_at: e.createdAt, updated_at: e.updatedAt,
    })),
    warehouses: db.warehouses.map((w) => ({
      id: w.id, organization_id: org, name: w.name, code: w.code, address: w.address, is_main: w.isMain, kind: w.kind, active: w.active,
      closed_at: w.closedAt, created_at: w.createdAt, responsible_employee_id: w.responsibleEmployeeId, plate: w.plate, site_id: w.siteId,
      equipment_id: w.equipmentId,
    })),
    // Ubicazioni: prima quelle di primo livello, poi le figlie.
    warehouse_locations: [...db.locations].sort((a, b) => Number(a.parentId !== null) - Number(b.parentId !== null)).map((l) => ({
      id: l.id, organization_id: org, warehouse_id: l.warehouseId, parent_id: l.parentId, name: l.name, active: l.active, created_at: l.createdAt,
    })),
    suppliers: db.suppliers.map((s) => ({
      id: s.id, organization_id: org, name: s.name, contact_name: s.contactName, phone: s.phone, email: s.email, address: s.address, city: s.city,
      vat_number: s.vatNumber, categories: s.categories, notes: s.notes, active: s.active, created_at: s.createdAt, updated_at: s.updatedAt,
    })),
    // Categorie: prima le principali, poi le sottocategorie.
    product_categories: [...db.productCategories].sort((a, b) => Number(a.parentId !== null) - Number(b.parentId !== null)).map((c) => ({
      id: c.id, organization_id: org, parent_id: c.parentId, name: c.name, active: c.active, created_at: c.createdAt,
    })),
    products: db.products.map((p) => ({
      id: p.id, organization_id: org, sku: p.sku, name: p.name, category: p.category, category_id: p.categoryId, subcategory_id: p.subcategoryId, description: p.description, unit: p.unit, min_stock: p.minStock,
      unit_cost: p.unitCost ?? 0, supplier_id: p.supplierId, location: p.location, active: p.active, created_at: p.createdAt, updated_at: p.updatedAt,
    })),
    product_locations: db.productLocations.map((pl) => ({
      organization_id: org, product_id: pl.productId, warehouse_id: pl.warehouseId, location_id: pl.locationId,
    })),
    stock_operations: db.stockOperations.map((o) => ({
      id: o.id, organization_id: org, number: o.number, kind: o.kind, from_warehouse_id: o.fromWarehouseId, to_warehouse_id: o.toWarehouseId,
      site_id: o.siteId, supplier_id: o.supplierId, employee_id: o.employeeId, plate_snapshot: o.plateSnapshot, note: o.note, reason: o.reason,
      document_ref: o.documentRef, user_id: actor(o.userId), operation_key: o.operationKey, occurred_at: o.occurredAt, created_at: o.createdAt,
      count_id: o.countId, adjustment_reason: o.adjustmentReason,
    })),
    stock_counts: db.stockCounts.map((c) => ({
      id: c.id, organization_id: org, number: c.number, warehouse_id: c.warehouseId, employee_id: c.employeeId, user_id: actor(c.userId), count_key: c.countKey,
      lines: c.lines.map((l) => ({ product_id: l.productId, expected: l.expected, counted: l.counted, reason: l.reason })), occurred_at: c.occurredAt, created_at: c.createdAt,
    })),
    activities: db.activities.map((a) => ({
      id: a.id, organization_id: org, site_id: a.siteId, title: a.title, category: a.category, description: a.description, assignee_id: a.assigneeId,
      start_date: a.startDate, due_date: a.dueDate, status: a.status, priority: a.priority, progress: a.progress, planned_hours: a.plannedHours,
      actual_hours: a.actualHours, notes: a.notes, created_at: a.createdAt, updated_at: a.updatedAt,
    })),
    stock_movements: [...db.movements].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)).map((m) => ({
      id: m.id, organization_id: org, product_id: m.productId, quantity: m.quantity, type: m.type, occurred_at: m.occurredAt, user_id: actor(m.userId),
      from_warehouse_id: m.fromWarehouseId, to_warehouse_id: m.toWarehouseId, site_id: m.siteId, supplier_id: m.supplierId, reason: m.reason,
      document_ref: m.documentRef, unit_cost: m.unitCost ?? 0, source_type: m.sourceType, source_id: actor(m.sourceId), operation_key: m.operationKey, created_at: m.createdAt,
      operation_id: m.operationId ?? null, employee_id: m.employeeId ?? null,
    })),
    daily_reports: db.dailyReports.map((r) => ({
      id: r.id, organization_id: org, number: r.number, site_id: r.siteId, date: r.date, author_id: actor(r.authorId), weather: r.weather, temperature: r.temperature,
      problems: r.problems, delays: r.delays, notes: r.notes, status: r.status, rejection_reason: r.rejectionReason, submitted_at: r.submittedAt,
      reviewed_at: r.reviewedAt, reviewed_by: actor(r.reviewedBy), created_at: r.createdAt, updated_at: r.updatedAt,
    })),
    daily_report_incidents: db.dailyReports.filter((r) => r.incident.occurred || r.incident.description).map((r) => ({
      report_id: r.id, organization_id: org, occurred: r.incident.occurred, description: r.incident.description,
    })),
    daily_report_workers: db.dailyReports.flatMap((r) => r.workers.map((w) => ({ report_id: r.id, employee_id: w.employeeId, organization_id: org, hours: w.hours }))),
    daily_report_works: db.dailyReports.flatMap((r) => r.works.map((w, i) => ({
      id: w.id, report_id: r.id, organization_id: org, position: i, description: w.description, activity_id: w.activityId, quantity: w.quantity, unit: w.unit,
    }))),
    daily_report_materials: db.dailyReports.flatMap((r) => r.materials.map((m) => ({
      id: m.id, report_id: r.id, organization_id: org, product_id: m.productId, quantity: m.quantity, source: m.source, warehouse_id: m.warehouseId, movement_id: m.movementId,
    }))),
    site_issues: db.issues.map((i) => ({
      id: i.id, organization_id: org, site_id: i.siteId, title: i.title, description: i.description, severity: i.severity, status: i.status,
      reported_by: actor(i.reportedBy), report_id: i.reportId, created_at: i.createdAt, resolved_at: i.resolvedAt, resolved_by: actor(i.resolvedBy), resolution_note: i.resolutionNote,
    })),
    photos: db.photos.map((p) => ({
      id: p.id, organization_id: org, site_id: p.siteId, report_id: p.reportId, issue_id: p.issueId, caption: p.caption, file_name: p.fileName,
      storage_path: "", size_bytes: p.sizeBytes, width: p.width, height: p.height, uploaded_by: actor(p.uploadedBy), taken_at: p.takenAt, created_at: p.createdAt,
    })),
    purchase_orders: db.purchaseOrders.map((o) => ({
      id: o.id, organization_id: org, number: o.number, supplier_id: o.supplierId, site_id: o.siteId, request_id: null, order_date: o.orderDate,
      expected_date: o.expectedDate, status: o.status, notes: o.notes, created_by: actor(o.createdBy), created_at: o.createdAt, updated_at: o.updatedAt,
    })),
    purchase_order_items: db.purchaseOrders.flatMap((o) => o.items.map((it) => ({
      id: it.id, order_id: o.id, organization_id: org, product_id: it.productId, quantity: it.quantity, unit_price: it.unitPrice, quantity_received: it.quantityReceived,
    }))),
    purchase_order_deliveries: db.purchaseOrders.flatMap((o) => o.deliveries.map((d) => ({
      id: d.id, order_id: o.id, organization_id: org, delivered_at: d.date, ddt_number: d.ddtNumber, warehouse_id: d.warehouseId, user_id: actor(d.userId), note: d.note,
    }))),
    purchase_order_delivery_lines: db.purchaseOrders.flatMap((o) => o.deliveries.flatMap((d) => d.lines.map((l) => ({
      delivery_id: d.id, item_id: l.itemId, organization_id: org, quantity: l.quantity, movement_id: l.movementId,
    })))),
    material_requests: db.materialRequests.map((r) => ({
      id: r.id, organization_id: org, number: r.number, site_id: r.siteId, requester_id: actor(r.requesterId), request_date: r.requestDate, needed_by: r.neededBy,
      priority: r.priority, status: r.status, notes: r.notes, rejection_reason: r.rejectionReason, purchase_order_id: r.purchaseOrderId,
      created_at: r.createdAt, updated_at: r.updatedAt,
    })),
    orderRequests: db.purchaseOrders.filter((o) => o.requestId).map((o) => ({ id: o.id, request_id: o.requestId as string })),
    material_request_items: db.materialRequests.flatMap((r) => r.items.map((it) => ({
      id: it.id, request_id: r.id, organization_id: org, product_id: it.productId, quantity_requested: it.quantityRequested,
      quantity_approved: it.quantityApproved, quantity_delivered: it.quantityDelivered, note: it.note,
    }))),
    material_request_deliveries: db.materialRequests.flatMap((r) => r.deliveries.map((d) => ({
      id: d.id, request_id: r.id, organization_id: org, delivered_at: d.date, warehouse_id: d.warehouseId, user_id: actor(d.userId), note: d.note,
    }))),
    material_request_delivery_lines: db.materialRequests.flatMap((r) => r.deliveries.flatMap((d) => d.lines.map((l) => ({
      delivery_id: d.id, item_id: l.itemId, organization_id: org, quantity: l.quantity, movement_id: l.movementId,
    })))),
    procurement_events: [
      ...db.materialRequests.flatMap((r) => r.history.map((h) => ({ organization_id: org, request_id: r.id, order_id: null, at: h.at, user_id: actor(h.userId), label: h.label }))),
      ...db.purchaseOrders.flatMap((o) => o.history.map((h) => ({ organization_id: org, request_id: null, order_id: o.id, at: h.at, user_id: actor(h.userId), label: h.label }))),
    ],
    equipment_assignments: db.equipmentAssignments.map((a) => ({
      id: a.id, organization_id: org, equipment_id: a.equipmentId, site_id: a.siteId, responsible_id: a.responsibleId, start_date: a.startDate, end_date: a.endDate,
      note: a.note, created_by: actor(a.createdBy),
    })),
    documents: db.documents.map((d) => ({
      id: d.id, organization_id: org, name: d.name, category: d.category, site_id: d.siteId, date: d.date, author_id: actor(d.authorId), status: d.status,
      expiry_date: d.expiryDate, file_name: d.fileName, mime_type: d.mimeType, size_bytes: d.sizeBytes, storage_path: "", notes: d.notes,
      created_at: d.createdAt, updated_at: d.updatedAt, deleted_at: d.deletedAt,
    })),
    expenses: db.expenses.map((e) => ({
      id: e.id, organization_id: org, site_id: e.siteId, category: e.category, nature: e.nature, description: e.description, amount: e.amount, date: e.date,
      supplier_id: e.supplierId, document_ref: e.documentRef, created_by: actor(e.createdBy), created_at: e.createdAt,
    })),
    notifications: db.notifications.map((n) => ({
      id: n.id, organization_id: org, type: n.type, title: n.title, message: n.message, href: n.href, audience: n.audience, site_id: n.siteId,
      dedupe_key: n.dedupeKey, created_at: n.createdAt,
    })),
    notification_reads: db.notifications.flatMap((n) => n.readBy.filter((u) => UUID.test(u)).map((u) => ({ notification_id: n.id, profile_id: u }))),
    audit_logs: db.auditLogs.map((l) => ({
      organization_id: org, at: l.at, profile_id: actor(l.userId), action: l.action, entity_type: l.entityType, entity_id: actor(l.entityId), summary: l.summary,
    })),
    document_counters: Object.entries(db.counters).flatMap(([k, value]) => {
      const [key, year] = k.split(":");
      return year && /^\d{4}$/.test(year) ? [{ organization_id: org, key, year: Number(year), value }] : [];
    }),
  };
}

// ---------------------------------------------------------------------------
// Righe → dominio (lettura)
// ---------------------------------------------------------------------------

/** Righe lette dal database, una collezione per tabella (le tabelle non visibili arrivano vuote). */
export type ReadRows = { [T in ReadTable]: ReadRow<T>[] };

/** Costi letti con le funzioni riservate al titolare. Assenti per gli altri ruoli. */
export interface CostRows {
  products: { product_id: string; unit_cost: number }[];
  movements: { movement_id: string; seq?: number; unit_cost: number }[];
  employees: { employee_id: string; hourly_cost: number }[];
  /** Budget e importo contrattuale dei cantieri (`site_financials()`); `contract_value` null = non indicato. */
  sites: { site_id: string; budget: number; contract_value: number | null }[];
  equipment: { equipment_id: string; daily_cost: number }[];
  /** Stato, data di assunzione e note dei dipendenti (`employee_private()`, migrazione 0011). */
  employeePrivate: { employee_id: string; status: string; hire_date: string | null; notes: string }[];
}

export interface FromRowsContext {
  /** Momento della lettura: diventa `seededAt`. */
  loadedAt: string;
  costs?: CostRows | null;
  stockLevels?: StockLevel[];
  /** Righe di `people_directory()`; assente se la funzione non è disponibile. */
  people?: PeopleRow[] | null;
}

/** Riga di `people_directory()` (migrazione 0010). */
export interface PeopleRow {
  profile_id: string | null;
  employee_id: string | null;
  display_name: string;
  role: string | null;
}

export function personFromRow(r: PeopleRow): PersonRef {
  return { profileId: r.profile_id, employeeId: r.employee_id, displayName: r.display_name, role: (r.role as AppRole | null) ?? null };
}

export const emptyReadRows = (): ReadRows =>
  Object.fromEntries(READ_TABLES.map((t) => [t, []])) as unknown as ReadRows;

/** Riferimenti facoltativi nel database ma obbligatori nel dominio (autore sconosciuto → stringa vuota). */
const ref = (id: string | null) => id ?? "";

const groupBy = <T, K>(rows: T[], key: (r: T) => K): Map<K, T[]> => {
  const map = new Map<K, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return map;
};

export function organizationFromRow(r: ReadRow<"organizations">): Organization {
  return { id: r.id, name: r.name, vatNumber: r.vat_number, address: r.address, city: r.city, phone: r.phone, email: r.email };
}

export function userFromRow(r: ReadRow<"profiles">): DemoUser {
  return { id: r.id, fullName: r.full_name, email: r.email, role: r.role as AppRole, employeeId: r.employee_id, title: r.title };
}

/**
 * Dipendente. `status`, `hire_date` e `notes` non sono leggibili dalla tabella (0011): arrivano da
 * `employee_private()` per il titolare; per gli altri restano assenti e vale la sola `availability`.
 */
export function employeeFromRow(
  r: ReadRow<"employees">,
  hourlyCost: number | null,
  priv?: CostRows["employeePrivate"][number] | null,
): Employee {
  return {
    id: r.id, firstName: r.first_name, lastName: r.last_name, jobTitle: r.job_title, phone: r.phone, email: r.email, siteId: r.site_id,
    status: (priv?.status as Employee["status"] | undefined) ?? null, availability: r.availability as Employee["availability"],
    hireDate: priv?.hire_date ?? "", skills: r.skills, hourlyCost, notes: priv ? priv.notes : null,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export function productFromRow(r: ReadRow<"products">, unitCost: number | null): Product {
  return {
    id: r.id, sku: r.sku, name: r.name, category: r.category as Product["category"], categoryId: r.category_id, subcategoryId: r.subcategory_id, description: r.description, unit: r.unit as Product["unit"],
    minStock: Number(r.min_stock), unitCost, supplierId: r.supplier_id, location: r.location, active: r.active, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

/** Conta di fine giornata: righe da `lines` (jsonb), quantità come numeri. */
export function stockCountFromRow(r: ReadRow<"stock_counts">): StockCount {
  const raw = Array.isArray(r.lines) ? (r.lines as Record<string, unknown>[]) : [];
  return {
    id: r.id, number: r.number, warehouseId: r.warehouse_id, employeeId: r.employee_id, userId: ref(r.user_id), countKey: r.count_key,
    lines: raw.map((l) => ({
      productId: String(l.product_id), expected: Number(l.expected), counted: Number(l.counted),
      reason: (typeof l.reason === "string" ? l.reason : null) as StockCount["lines"][number]["reason"],
    })),
    occurredAt: r.occurred_at, createdAt: r.created_at,
  };
}

export function movementFromRow(r: ReadRow<"stock_movements">, unitCost: number | null): StockMovement {
  return {
    id: r.id, productId: r.product_id, quantity: Number(r.quantity), type: r.type as StockMovement["type"], occurredAt: r.occurred_at, userId: ref(r.user_id),
    fromWarehouseId: r.from_warehouse_id, toWarehouseId: r.to_warehouse_id, siteId: r.site_id, supplierId: r.supplier_id, reason: r.reason,
    documentRef: r.document_ref, unitCost, sourceType: r.source_type as StockMovement["sourceType"], sourceId: r.source_id, operationKey: r.operation_key,
    operationId: r.operation_id, employeeId: r.employee_id, createdAt: r.created_at,
  };
}

export function auditFromRow(r: ReadRow<"audit_logs">): AuditLog {
  return { id: String(r.id), at: r.at, userId: ref(r.profile_id), action: r.action, entityType: r.entity_type, entityId: ref(r.entity_id), summary: r.summary };
}

export function notificationFromRow(r: ReadRow<"notifications">, readBy: string[]): AppNotification {
  return {
    id: r.id, type: r.type as AppNotification["type"], title: r.title, message: r.message, href: r.href, createdAt: r.created_at, readBy,
    audience: r.audience as AppRole[], siteId: r.site_id, dedupeKey: r.dedupe_key,
  };
}

/** Mappa id → costo, oppure `null` se i costi non sono leggibili per il ruolo. */
const costMap = <T>(rows: T[] | undefined, id: (r: T) => string, value: (r: T) => number) =>
  rows ? new Map(rows.map((r) => [id(r), Number(value(r))])) : null;

export const costLookup = (map: Map<string, number> | null, id: string): number | null => (map ? (map.get(id) ?? null) : null);

export function costMaps(costs: CostRows | null | undefined) {
  return {
    products: costMap(costs?.products, (r) => r.product_id, (r) => r.unit_cost),
    movements: costMap(costs?.movements, (r) => r.movement_id, (r) => r.unit_cost),
    employees: costMap(costs?.employees, (r) => r.employee_id, (r) => r.hourly_cost),
    equipment: costMap(costs?.equipment, (r) => r.equipment_id, (r) => r.daily_cost),
    sites: costs?.sites ? new Map(costs.sites.map((r) => [r.site_id, r])) : null,
    employeePrivate: costs?.employeePrivate ? new Map(costs.employeePrivate.map((r) => [r.employee_id, r])) : null,
  };
}

/**
 * Budget e importo contrattuale del cantiere: `null` se non leggibili (capocantiere, operaio) o se il cantiere non
 * compare ancora fra quelli letti con `site_financials()`. Per il titolare `contractValue` null = non indicato.
 */
export function siteFinancialsLookup(
  map: Map<string, CostRows["sites"][number]> | null,
  id: string,
): { budget: number | null; contractValue: number | null } {
  const r = map?.get(id);
  if (!r) return { budget: null, contractValue: null };
  return { budget: Number(r.budget), contractValue: r.contract_value === null ? null : Number(r.contract_value) };
}

export function fromRows(rows: ReadRows, ctx: FromRowsContext): DemoDatabase {
  const org = rows.organizations[0];
  if (!org) throw new Error("organizzazione non leggibile: il profilo non è collegato a un'azienda");
  const cost = costMaps(ctx.costs);

  const photosByReport = groupBy(rows.photos.filter((p) => p.report_id), (p) => p.report_id as string);
  const photosByIssue = groupBy(rows.photos.filter((p) => p.issue_id), (p) => p.issue_id as string);
  const incidents = new Map(rows.daily_report_incidents.map((i) => [i.report_id, i]));
  const workers = groupBy(rows.daily_report_workers, (w) => w.report_id);
  const works = groupBy([...rows.daily_report_works].sort((a, b) => a.position - b.position), (w) => w.report_id);
  const materials = groupBy(rows.daily_report_materials, (m) => m.report_id);

  const orderItems = groupBy(rows.purchase_order_items, (i) => i.order_id);
  const orderDeliveries = groupBy(rows.purchase_order_deliveries, (d) => d.order_id);
  const orderLines = groupBy(rows.purchase_order_delivery_lines, (l) => l.delivery_id);
  const requestItems = groupBy(rows.material_request_items, (i) => i.request_id);
  const requestDeliveries = groupBy(rows.material_request_deliveries, (d) => d.request_id);
  const requestLines = groupBy(rows.material_request_delivery_lines, (l) => l.delivery_id);
  const events = [...rows.procurement_events].sort((a, b) => a.at.localeCompare(b.at));
  const requestEvents = groupBy(events.filter((e) => e.request_id), (e) => e.request_id as string);
  const orderEvents = groupBy(events.filter((e) => e.order_id), (e) => e.order_id as string);
  const reads = groupBy(rows.notification_reads, (r) => r.notification_id);
  // `purchase_orders.request_id` è la fonte; `material_requests.purchase_order_id` resta com'è nel database.

  // Lavori collegati a ogni rapportino (work_entries.report_id, 0018).
  const workByReport = new Map<string, string[]>();
  for (const w of rows.work_entries ?? []) {
    if (!w.report_id) continue;
    workByReport.set(w.report_id, [...(workByReport.get(w.report_id) ?? []), w.id]);
  }
  const reports: DailyReport[] = rows.daily_reports.map((r) => {
    const inc = incidents.get(r.id);
    return {
      id: r.id, number: r.number, siteId: r.site_id, date: r.date, authorId: ref(r.author_id), weather: r.weather as DailyReport["weather"],
      temperature: r.temperature === null ? null : Number(r.temperature),
      workers: (workers.get(r.id) ?? []).map((w) => ({ employeeId: w.employee_id, hours: Number(w.hours) })),
      works: (works.get(r.id) ?? []).map((w) => ({ id: w.id, description: w.description, activityId: w.activity_id, quantity: w.quantity === null ? null : Number(w.quantity), unit: w.unit })),
      materials: (materials.get(r.id) ?? []).map((m) => ({
        id: m.id, productId: m.product_id, quantity: Number(m.quantity), source: m.source as DailyReport["materials"][number]["source"], warehouseId: m.warehouse_id, movementId: m.movement_id, employeeId: (m as { employee_id?: string | null }).employee_id ?? null,
      })),
      problems: r.problems, delays: r.delays, incident: { occurred: inc?.occurred ?? false, description: inc?.description ?? "" }, notes: r.notes,
      photoIds: (photosByReport.get(r.id) ?? []).map((p) => p.id),
      status: r.status as DailyReport["status"], rejectionReason: r.rejection_reason, submittedAt: r.submitted_at, reviewedAt: r.reviewed_at,
      reviewedBy: r.reviewed_by, createdAt: r.created_at, updatedAt: r.updated_at,
      ...(workByReport.has(r.id) ? { workEntryIds: [...workByReport.get(r.id)!].sort() } : {}),
    };
  });

  const issues: SiteIssue[] = rows.site_issues.map((i) => ({
    id: i.id, siteId: i.site_id, title: i.title, description: i.description, severity: i.severity as SiteIssue["severity"], status: i.status as SiteIssue["status"],
    reportedBy: ref(i.reported_by), reportId: i.report_id, photoIds: (photosByIssue.get(i.id) ?? []).map((p) => p.id), createdAt: i.created_at,
    resolvedAt: i.resolved_at, resolvedBy: i.resolved_by, resolutionNote: i.resolution_note,
  }));

  const photos: PhotoRecord[] = rows.photos.map((p) => ({
    id: p.id, siteId: p.site_id, reportId: p.report_id, issueId: p.issue_id, caption: p.caption, fileName: p.file_name, sizeBytes: Number(p.size_bytes),
    width: p.width, height: p.height,
    // I file su Storage non sono ancora collegati: nessuna anteprima.
    storage: "placeholder",
    uploadedBy: ref(p.uploaded_by), takenAt: p.taken_at, createdAt: p.created_at,
  }));

  const purchaseOrders: PurchaseOrder[] = rows.purchase_orders.map((o) => ({
    id: o.id, number: o.number, supplierId: o.supplier_id, siteId: o.site_id, requestId: o.request_id, orderDate: o.order_date, expectedDate: o.expected_date,
    status: o.status as PurchaseOrder["status"],
    items: (orderItems.get(o.id) ?? []).map((it) => ({ id: it.id, productId: it.product_id, quantity: Number(it.quantity), unitPrice: Number(it.unit_price), quantityReceived: Number(it.quantity_received) })),
    notes: o.notes,
    deliveries: (orderDeliveries.get(o.id) ?? []).map((d) => ({
      id: d.id, date: d.delivered_at, ddtNumber: d.ddt_number, warehouseId: d.warehouse_id, userId: ref(d.user_id), note: d.note,
      lines: (orderLines.get(d.id) ?? []).map((l) => ({ itemId: l.item_id, quantity: Number(l.quantity), movementId: l.movement_id })),
    })),
    history: (orderEvents.get(o.id) ?? []).map((h) => ({ at: h.at, userId: ref(h.user_id), label: h.label })),
    createdBy: ref(o.created_by), createdAt: o.created_at, updatedAt: o.updated_at,
  }));

  const materialRequests: MaterialRequest[] = rows.material_requests.map((r) => ({
    id: r.id, number: r.number, siteId: r.site_id, requesterId: ref(r.requester_id), requestDate: r.request_date, neededBy: r.needed_by,
    priority: r.priority as MaterialRequest["priority"], status: r.status as MaterialRequest["status"],
    items: (requestItems.get(r.id) ?? []).map((it) => ({
      id: it.id, productId: it.product_id, quantityRequested: Number(it.quantity_requested), quantityApproved: it.quantity_approved === null ? null : Number(it.quantity_approved),
      quantityDelivered: Number(it.quantity_delivered), note: it.note,
    })),
    notes: r.notes, rejectionReason: r.rejection_reason, purchaseOrderId: r.purchase_order_id,
    deliveries: (requestDeliveries.get(r.id) ?? []).map((d) => ({
      id: d.id, date: d.delivered_at, warehouseId: d.warehouse_id, userId: ref(d.user_id), note: d.note,
      lines: (requestLines.get(d.id) ?? []).map((l) => ({ itemId: l.item_id, quantity: Number(l.quantity), movementId: l.movement_id })),
    })),
    history: (requestEvents.get(r.id) ?? []).map((h) => ({ at: h.at, userId: ref(h.user_id), label: h.label })),
    createdAt: r.created_at, updatedAt: r.updated_at,
  }));

  return {
    schemaVersion: SCHEMA_VERSION,
    seededAt: ctx.loadedAt,
    organization: organizationFromRow(org),
    users: rows.profiles.map(userFromRow),
    employees: rows.employees.map((e) => employeeFromRow(e, costLookup(cost.employees, e.id), cost.employeePrivate?.get(e.id) ?? null)),
    siteAssignments: rows.site_assignments.map((a) => ({
      id: a.id, employeeId: a.employee_id, siteId: a.site_id, startDate: a.start_date, endDate: a.end_date, note: a.note, createdBy: ref(a.created_by),
    })),
    sites: rows.sites.map((s) => ({
      id: s.id, code: s.code, name: s.name, client: s.client, address: s.address, city: s.city, description: s.description, startDate: s.start_date,
      expectedEndDate: s.expected_end_date, ...siteFinancialsLookup(cost.sites, s.id), foremanId: s.foreman_id,
      status: s.status as DemoDatabase["sites"][number]["status"], progress: Number(s.progress), notes: s.notes, createdAt: s.created_at, updatedAt: s.updated_at, deletedAt: s.deleted_at,
    })),
    issues,
    activities: rows.activities.map((a) => ({
      id: a.id, siteId: a.site_id, title: a.title, category: a.category, description: a.description, assigneeId: a.assignee_id, startDate: a.start_date,
      dueDate: a.due_date, status: a.status as DemoDatabase["activities"][number]["status"], priority: a.priority as DemoDatabase["activities"][number]["priority"],
      progress: Number(a.progress), plannedHours: Number(a.planned_hours), actualHours: Number(a.actual_hours), notes: a.notes, createdAt: a.created_at, updatedAt: a.updated_at,
    })),
    dailyReports: reports,
    workEntries: workEntriesFromRows(rows.work_entries ?? [], rows.work_entry_events ?? []),
    photos,
    warehouses: rows.warehouses.map((w) => ({
      id: w.id, name: w.name, code: w.code, address: w.address, isMain: w.is_main, kind: w.kind as DemoDatabase["warehouses"][number]["kind"], active: w.active,
      closedAt: w.closed_at, createdAt: w.created_at, responsibleEmployeeId: w.responsible_employee_id, plate: w.plate, siteId: w.site_id, equipmentId: w.equipment_id,
    })),
    warehouseRenames: (rows.warehouse_renames ?? []).map((r) => ({
      id: r.id, warehouseId: r.warehouse_id, oldName: r.old_name, oldAddress: r.old_address, newName: r.new_name, newAddress: r.new_address, changedAt: r.changed_at,
    })),
    locations: rows.warehouse_locations.map((l) => ({ id: l.id, warehouseId: l.warehouse_id, parentId: l.parent_id, name: l.name, active: l.active, createdAt: l.created_at })),
    productLocations: rows.product_locations.map((pl) => ({ productId: pl.product_id, warehouseId: pl.warehouse_id, locationId: pl.location_id })),
    products: rows.products.map((p) => productFromRow(p, costLookup(cost.products, p.id))),
    productCategories: rows.product_categories.map((c) => ({ id: c.id, parentId: c.parent_id, name: c.name, active: c.active, createdAt: c.created_at })),
    movements: rows.stock_movements.map((m) => movementFromRow(m, costLookup(cost.movements, m.id))),
    stockOperations: rows.stock_operations.map((o) => ({
      id: o.id, number: o.number, kind: o.kind as DemoDatabase["stockOperations"][number]["kind"], fromWarehouseId: o.from_warehouse_id, toWarehouseId: o.to_warehouse_id,
      siteId: o.site_id, supplierId: o.supplier_id, employeeId: o.employee_id, plateSnapshot: o.plate_snapshot, note: o.note, reason: o.reason, documentRef: o.document_ref,
      userId: ref(o.user_id), operationKey: o.operation_key, occurredAt: o.occurred_at, createdAt: o.created_at,
      countId: o.count_id ?? null, adjustmentReason: (o.adjustment_reason ?? null) as DemoDatabase["stockOperations"][number]["adjustmentReason"],
    })),
    stockCounts: rows.stock_counts.map(stockCountFromRow),
    materialRequests,
    suppliers: rows.suppliers.map((s) => ({
      id: s.id, name: s.name, contactName: s.contact_name, phone: s.phone, email: s.email, address: s.address, city: s.city, vatNumber: s.vat_number,
      categories: s.categories as DemoDatabase["suppliers"][number]["categories"], notes: s.notes, active: s.active, createdAt: s.created_at, updatedAt: s.updated_at,
    })),
    purchaseOrders,
    equipment: rows.equipment.map((e) => ({
      id: e.id, code: e.code, name: e.name, category: e.category as DemoDatabase["equipment"][number]["category"], status: e.status as DemoDatabase["equipment"][number]["status"],
      siteId: e.site_id, responsibleId: e.responsible_id, purchaseDate: e.purchase_date ?? "", nextMaintenance: e.next_maintenance, dailyCost: costLookup(cost.equipment, e.id),
      notes: e.notes, createdAt: e.created_at, updatedAt: e.updated_at,
    })),
    equipmentAssignments: rows.equipment_assignments.map((a) => ({
      id: a.id, equipmentId: a.equipment_id, siteId: a.site_id, responsibleId: a.responsible_id, startDate: a.start_date, endDate: a.end_date, note: a.note, createdBy: ref(a.created_by),
    })),
    documents: rows.documents.map((d) => ({
      id: d.id, name: d.name, category: d.category as DemoDatabase["documents"][number]["category"], siteId: d.site_id, date: d.date, authorId: ref(d.author_id),
      status: d.status as DemoDatabase["documents"][number]["status"], expiryDate: d.expiry_date, fileName: d.file_name, mimeType: d.mime_type, sizeBytes: Number(d.size_bytes),
      // File su Storage non ancora collegati: nessun download.
      storage: "demo",
      notes: d.notes, createdAt: d.created_at, updatedAt: d.updated_at, deletedAt: d.deleted_at,
    })),
    expenses: rows.expenses.map((e) => ({
      id: e.id, siteId: e.site_id, category: e.category as DemoDatabase["expenses"][number]["category"], nature: e.nature as DemoDatabase["expenses"][number]["nature"],
      description: e.description, amount: Number(e.amount), date: e.date, supplierId: e.supplier_id, documentRef: e.document_ref, createdBy: ref(e.created_by), createdAt: e.created_at,
    })),
    notifications: rows.notifications.map((n) => notificationFromRow(n, (reads.get(n.id) ?? []).map((r) => r.profile_id))),
    auditLogs: rows.audit_logs.map(auditFromRow),
    // `document_counters` non è leggibile: la numerazione la assegna il server.
    counters: {},
    stockLevels: ctx.stockLevels,
    people: ctx.people ? ctx.people.map(personFromRow) : undefined,
  };
}

// ---------------------------------------------------------------------------
// Lavori degli operai (0018)
// ---------------------------------------------------------------------------

/** Azioni degli eventi sul server (work_entry_events.action) → azioni del dominio. */
export const WORK_EVENT_ACTION: Record<string, WorkEntryReviewAction> = {
  inviato: "inviata",
  corretto: "corretta",
  confermato: "confermata",
  correzione_richiesta: "correzione_richiesta",
  collegato: "usata_nel_rapportino",
  scollegato: "scollegata_dal_rapportino",
};

type WorkEntryRow = ReadRow<"work_entries">;
type WorkEventRow = ReadRow<"work_entry_events">;

/**
 * Lavori letti dal database con il loro storico (eventi ordinati per `seq`). Chiave e hash non sono leggibili
 * dal client: restano vuoti. «Vista» non esiste sul server. Un'azione sconosciuta si scarta (con avviso in
 * console) senza bloccare la lettura.
 */
export function workEntriesFromRows(entries: WorkEntryRow[], events: WorkEventRow[]): WorkEntry[] {
  const byEntry = new Map<string, WorkEventRow[]>();
  for (const e of events) byEntry.set(e.work_entry_id, [...(byEntry.get(e.work_entry_id) ?? []), e]);
  return entries.map((w) => {
    const reviews: WorkEntryReview[] = [];
    for (const e of (byEntry.get(w.id) ?? []).sort((a, b) => a.seq - b.seq)) {
      const action = WORK_EVENT_ACTION[e.action];
      if (!action) {
        console.warn(`Evento di lavoro sconosciuto ignorato: ${e.action}`);
        continue;
      }
      reviews.push({ at: e.at, userId: ref(e.profile_id), action, note: e.note ?? "", seq: e.seq, ...(e.before || e.after ? { before: e.before as Record<string, unknown> | null, after: e.after as Record<string, unknown> | null } : {}) });
    }
    const materials = Array.isArray(w.materials) ? (w.materials as { product_id?: string; quantity?: number | string }[]) : [];
    return {
      id: w.id, number: w.number, siteId: w.site_id, activityId: w.activity_id, employeeId: w.employee_id, authorId: ref(w.author_id), date: w.date,
      description: w.description, hours: Number(w.hours), progressBefore: Number(w.progress_before), progressAfter: Number(w.progress_after),
      materials: materials.map((m, i) => ({ id: `${w.id}:m${i}`, productId: String(m.product_id ?? ""), quantity: Number(m.quantity) })),
      warehouseId: w.warehouse_id, photoIds: w.photo_ids ?? [], notes: w.notes, status: w.status as WorkEntry["status"],
      correctionReason: w.correction_reason, viewedAt: null, viewedBy: null, reviewedAt: w.reviewed_at, reviewedBy: w.reviewed_by,
      reportId: w.report_id, reviews, operationKey: "", eventSeq: w.event_seq, createdAt: w.created_at, updatedAt: w.updated_at,
    };
  });
}
