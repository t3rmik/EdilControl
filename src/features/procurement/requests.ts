import type { DemoDatabase, ID, MaterialRequest, MaterialRequestItem, PurchaseOrder, RequestStatus } from "@/types/domain";
import { requestSchema, type RequestInput } from "@/lib/validation/schemas";
import {
  type Action,
  DomainError,
  addAudit,
  addNotification,
  assertCan,
  assertSiteAccess,
  findOrThrow,
  guard,
  iso,
  nextNumber,
  ok,
  replaceById,
  roundQty,
  userName,
} from "@/lib/domain/core";
import { REQUEST_AWAITING_DELIVERY, REQUEST_CLOSABLE, applyMovements, requestItemResidual } from "@/lib/domain/inventory";
import { assertQuantity } from "@/lib/domain/quantity";
import { ensureSiteWarehouse } from "@/features/inventory/temporary";
import { parseInput } from "@/lib/domain/parse";
import { can } from "@/lib/permissions";
import { toISODate } from "@/lib/utils/dates";
import { PRIORITY } from "@/config/labels";

const event = (ctx: { now: Date; user: { id: ID } }, label: string) => ({ at: iso(ctx.now), userId: ctx.user.id, label });

/** Controlla esistenza e precisione delle quantità richieste, articolo per articolo. */
function assertRequestedItems(db: DemoDatabase, items: { productId: ID; quantityRequested: number }[]): void {
  for (const it of items) assertQuantity(it.quantityRequested, findOrThrow(db.products, it.productId, "Prodotto"), { what: "La quantità richiesta" });
}

/**
 * Stato a residuo esaurito: «Consegnata» se tutto l'approvato è stato consegnato, «Chiusa» se una parte
 * è stata chiusa senza consegna. `null` finché resta qualcosa da consegnare.
 */
function requestSettledStatus(items: MaterialRequestItem[]): RequestStatus | null {
  if (items.some((it) => requestItemResidual(it) > 0)) return null;
  return items.some((it) => (it.quantityClosed ?? 0) > 0) ? "chiusa" : "consegnata";
}

export const createRequest: Action<RequestInput, ID> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "requests.create");
    const v = parseInput(requestSchema, input);
    assertSiteAccess(db, ctx.user, v.siteId);
    const site = findOrThrow(db.sites, v.siteId, "Cantiere");
    if (site.status === "archiviato" || site.status === "completato") throw new DomainError("Il cantiere è completato o archiviato: non puoi richiedere materiali.");
    assertRequestedItems(db, v.items);
    const [numbered, number] = nextNumber(db, "req", "RIC", ctx.now);
    let next = numbered;
    const request: MaterialRequest = {
      id: ctx.newId(),
      number,
      siteId: v.siteId,
      requesterId: ctx.user.id,
      requestDate: toISODate(ctx.now),
      neededBy: v.neededBy,
      priority: v.priority,
      status: "in_attesa",
      items: v.items.map((it) => ({ id: ctx.newId(), productId: it.productId, quantityRequested: it.quantityRequested, quantityApproved: null, quantityDelivered: 0, note: it.note })),
      notes: v.notes,
      rejectionReason: "",
      purchaseOrderId: null,
      deliveries: [],
      history: [event(ctx, "Richiesta creata")],
      createdAt: iso(ctx.now),
      updatedAt: iso(ctx.now),
    };
    next = { ...next, materialRequests: [...next.materialRequests, request] };
    next = addNotification(next, ctx, {
      type: "richiesta_materiali",
      title: `Nuova richiesta ${number}`,
      message: `${site.name} · priorità ${PRIORITY[v.priority].label.toLowerCase()} · da ${userName(db, ctx.user.id)}`,
      href: `/richieste/${request.id}`,
      audience: ["admin"],
      siteId: v.siteId,
    });
    next = addAudit(next, ctx, { action: "richiesta.creata", entityType: "material_request", entityId: request.id, summary: `Creata la richiesta ${number}` });
    return ok(next, request.id);
  });

/**
 * Modifica una richiesta ancora in attesa (richiedente o titolare). Il cantiere non cambia;
 * le righe mantengono il proprio id quando il prodotto resta lo stesso. Nessun movimento.
 */
export const updateRequest: Action<{ id: ID; values: RequestInput }> = (db, { id, values }, ctx) =>
  guard(() => {
    const req = findOrThrow(db.materialRequests, id, "Richiesta");
    if (ctx.user.role !== "admin" && req.requesterId !== ctx.user.id) throw new DomainError("Solo il richiedente o il titolare possono modificare la richiesta.");
    if (req.status !== "in_attesa") throw new DomainError("Si possono modificare solo le richieste in attesa di approvazione.");
    const v = parseInput(requestSchema, values);
    if (v.siteId !== req.siteId) throw new DomainError("Il cantiere di una richiesta non può essere cambiato: annullala e creane una nuova.");
    assertSiteAccess(db, ctx.user, v.siteId);
    assertRequestedItems(db, v.items);
    const reused = new Set<ID>();
    const items = v.items.map((it) => {
      const prev = req.items.find((x) => x.productId === it.productId && !reused.has(x.id));
      if (prev) reused.add(prev.id);
      return { id: prev?.id ?? ctx.newId(), productId: it.productId, quantityRequested: roundQty(it.quantityRequested), quantityApproved: null, quantityDelivered: 0, note: it.note };
    });
    const updated: MaterialRequest = {
      ...req,
      neededBy: v.neededBy,
      priority: v.priority,
      notes: v.notes,
      items,
      updatedAt: iso(ctx.now),
      history: [...req.history, event(ctx, "Richiesta modificata")],
    };
    let next = { ...db, materialRequests: replaceById(db.materialRequests, updated) };
    next = addAudit(next, ctx, { action: "richiesta.modificata", entityType: "material_request", entityId: id, summary: `Modificata la richiesta ${req.number}` });
    return ok(next, undefined);
  });

/**
 * Approva la richiesta, eventualmente con quantità ridotte.
 * NON genera alcun movimento di magazzino: lo scarico avviene solo alla consegna.
 */
export const approveRequest: Action<{ id: ID; quantities: Record<ID, number> }> = (db, { id, quantities }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "requests.approve");
    const req = findOrThrow(db.materialRequests, id, "Richiesta");
    if (req.status !== "in_attesa") throw new DomainError("Solo le richieste in attesa possono essere approvate.");
    const items = req.items.map((it) => {
      const q = quantities[it.id] ?? it.quantityRequested;
      // Zero ammesso: la riga non viene approvata. Stessa precisione dell'unità usata per richiedere e consegnare.
      assertQuantity(q, findOrThrow(db.products, it.productId, "Prodotto"), { allowZero: true, what: "La quantità approvata" });
      if (roundQty(q) > it.quantityRequested) throw new DomainError("La quantità approvata non può superare quella richiesta.");
      return { ...it, quantityApproved: roundQty(q) };
    });
    if (items.every((it) => (it.quantityApproved ?? 0) === 0)) throw new DomainError("Nessuna quantità approvata: rifiuta la richiesta invece di approvarla.");
    const partial = items.some((it) => (it.quantityApproved ?? 0) < it.quantityRequested);
    const updated: MaterialRequest = {
      ...req,
      items,
      status: "approvata",
      updatedAt: iso(ctx.now),
      history: [...req.history, event(ctx, partial ? "Richiesta approvata con quantità ridotte" : "Richiesta approvata")],
    };
    let next = { ...db, materialRequests: replaceById(db.materialRequests, updated) };
    next = addNotification(next, ctx, {
      type: "richiesta_approvata",
      title: `Richiesta ${req.number} approvata`,
      message: partial ? "Approvata con quantità ridotte. In attesa di consegna." : "In attesa di consegna dal magazzino.",
      href: `/richieste/${req.id}`,
      audience: ["capocantiere"],
      siteId: req.siteId,
    });
    next = addAudit(next, ctx, { action: "richiesta.approvata", entityType: "material_request", entityId: id, summary: `Approvata la richiesta ${req.number}` });
    return ok(next, undefined);
  });

export const rejectRequest: Action<{ id: ID; reason: string }> = (db, { id, reason }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "requests.approve");
    if (reason.trim().length < 5) throw new DomainError("Indica una motivazione (almeno 5 caratteri).");
    const req = findOrThrow(db.materialRequests, id, "Richiesta");
    if (req.status !== "in_attesa") throw new DomainError("Solo le richieste in attesa possono essere rifiutate.");
    let next = {
      ...db,
      materialRequests: replaceById(db.materialRequests, {
        ...req,
        status: "rifiutata" as const,
        rejectionReason: reason.trim(),
        updatedAt: iso(ctx.now),
        history: [...req.history, event(ctx, "Richiesta rifiutata")],
      }),
    };
    next = addNotification(next, ctx, {
      type: "richiesta_rifiutata",
      title: `Richiesta ${req.number} rifiutata`,
      message: reason.trim(),
      href: `/richieste/${req.id}`,
      audience: ["capocantiere"],
      siteId: req.siteId,
    });
    next = addAudit(next, ctx, { action: "richiesta.rifiutata", entityType: "material_request", entityId: id, summary: `Rifiutata la richiesta ${req.number}` });
    return ok(next, undefined);
  });

export const cancelRequest: Action<{ id: ID }> = (db, { id }, ctx) =>
  guard(() => {
    const req = findOrThrow(db.materialRequests, id, "Richiesta");
    if (ctx.user.role !== "admin" && req.requesterId !== ctx.user.id) throw new DomainError("Solo il richiedente o il titolare possono annullare la richiesta.");
    if (req.deliveries.length > 0) throw new DomainError("Impossibile annullare: la richiesta ha già consegne registrate.");
    if (!["in_attesa", "approvata"].includes(req.status)) throw new DomainError("La richiesta non può più essere annullata.");
    let next = {
      ...db,
      materialRequests: replaceById(db.materialRequests, { ...req, status: "annullata" as const, updatedAt: iso(ctx.now), history: [...req.history, event(ctx, "Richiesta annullata")] }),
    };
    next = addAudit(next, ctx, { action: "richiesta.annullata", entityType: "material_request", entityId: id, summary: `Annullata la richiesta ${req.number}` });
    return ok(next, undefined);
  });

/**
 * Registra la consegna (o il prelievo) effettivo del materiale al cantiere.
 * Genera un movimento "Scarico per cantiere" per ogni riga consegnata.
 * Idempotente: `operationKey` identifica la consegna; un secondo invio non crea nuovi movimenti.
 */
export const deliverRequest: Action<
  { id: ID; warehouseId: ID; lines: { itemId: ID; quantity: number }[]; note: string; operationKey: string },
  { movements: number; duplicate: boolean }
> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "requests.deliver");
    const req = findOrThrow(db.materialRequests, input.id, "Richiesta");
    if (req.deliveries.some((d) => d.id === input.operationKey)) {
      return ok(db, { movements: 0, duplicate: true as boolean }, { duplicate: true });
    }
    if (!REQUEST_AWAITING_DELIVERY.includes(req.status)) {
      throw new DomainError(
        req.status === "chiusa" || req.status === "consegnata"
          ? "La richiesta è già chiusa: non ci sono quantità da consegnare."
          : "La richiesta deve essere approvata prima della consegna.",
      );
    }
    const lines = input.lines.filter((l) => l.quantity > 0);
    if (lines.length === 0) throw new DomainError("Indica almeno una quantità da consegnare.");
    // Ogni riga una volta sola: due righe uguali supererebbero il controllo del residuo una per una.
    if (new Set(lines.map((l) => l.itemId)).size !== lines.length) {
      throw new DomainError("La stessa riga della richiesta compare due volte: ricarica la pagina e ripeti la consegna.");
    }
    for (const l of lines) {
      const item = req.items.find((it) => it.id === l.itemId);
      if (!item) throw new DomainError("Riga della richiesta non trovata: ricarica la pagina e riprova.");
      assertQuantity(l.quantity, findOrThrow(db.products, item.productId, "Prodotto"), { what: "La quantità consegnata" });
      // Il residuo esclude le quantità già chiuse: ciò che è stato chiuso non si consegna più.
      if (roundQty(l.quantity) > requestItemResidual(item)) throw new DomainError("La quantità consegnata supera il residuo ancora da consegnare.");
    }
    // 0017: la consegna è un affidamento al magazzino del cantiere (creato se manca, responsabile il
    // capocantiere); il consumo lo registra poi il rapportino da lì. Nessuno scarico diretto dal fisso.
    const siteWh = ensureSiteWarehouse(db, req.siteId, ctx);
    const responsible = siteWh.db.warehouses.find((w) => w.id === siteWh.id)?.responsibleEmployeeId ?? null;
    const res = applyMovements(
      siteWh.db,
      lines.map((l) => {
        const item = req.items.find((it) => it.id === l.itemId)!;
        return {
          productId: item.productId,
          quantity: l.quantity,
          type: "affidamento" as const,
          fromWarehouseId: input.warehouseId,
          toWarehouseId: siteWh.id,
          employeeId: responsible,
          siteId: req.siteId,
          reason: `Consegna richiesta ${req.number}`,
          documentRef: req.number,
          sourceType: "richiesta" as const,
          sourceId: req.id,
          operationKey: `request:${req.id}:delivery:${input.operationKey}:${l.itemId}`,
        };
      }),
      ctx,
    );
    if (!res.ok) return res;
    const movements = [...res.value.created, ...res.value.skipped];
    const items = req.items.map((it) => {
      const l = lines.find((x) => x.itemId === it.id);
      return l ? { ...it, quantityDelivered: roundQty(it.quantityDelivered + l.quantity) } : it;
    });
    const settled = requestSettledStatus(items);
    const complete = settled !== null;
    const updated: MaterialRequest = {
      ...req,
      items,
      status: settled ?? "parzialmente_consegnata",
      updatedAt: iso(ctx.now),
      deliveries: [
        ...req.deliveries,
        {
          id: input.operationKey,
          date: iso(ctx.now),
          warehouseId: input.warehouseId,
          userId: ctx.user.id,
          note: input.note.trim(),
          lines: lines.map((l) => ({
            itemId: l.itemId,
            quantity: l.quantity,
            movementId: movements.find((m) => m.operationKey === `request:${req.id}:delivery:${input.operationKey}:${l.itemId}`)!.id,
          })),
        },
      ],
      history: [
        ...req.history,
        event(ctx, settled === "chiusa" ? "Consegna registrata: residuo esaurito, richiesta chiusa" : complete ? "Consegna completata" : "Consegna parziale registrata"),
      ],
    };
    let next: DemoDatabase = { ...res.db, materialRequests: replaceById(res.db.materialRequests, updated) };
    next = addAudit(next, ctx, {
      action: "richiesta.consegna",
      entityType: "material_request",
      entityId: req.id,
      summary: `Registrata consegna per ${req.number} (${res.value.created.length} ${res.value.created.length === 1 ? "movimento" : "movimenti"})`,
    });
    return ok(next, { movements: res.value.created.length, duplicate: false });
  });

/** Crea un ordine al fornitore (bozza) per il residuo approvato della richiesta. */
export const createOrderFromRequest: Action<{ id: ID; supplierId: ID; expectedDate: string }, ID> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "orders.manage");
    const req = findOrThrow(db.materialRequests, input.id, "Richiesta");
    if (req.purchaseOrderId) throw new DomainError("Per questa richiesta esiste già un ordine.");
    if (!["approvata", "parzialmente_consegnata"].includes(req.status)) throw new DomainError("Per creare un ordine, la richiesta deve essere approvata.");
    findOrThrow(db.suppliers, input.supplierId, "Fornitore");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.expectedDate)) throw new DomainError("Data di consegna prevista: inserisci una data valida.");
    if (input.expectedDate < toISODate(ctx.now)) throw new DomainError("La consegna prevista non può essere precedente a oggi.");
    const items = req.items.map((it) => ({ it, residual: requestItemResidual(it) })).filter((x) => x.residual > 0);
    if (items.length === 0) throw new DomainError("Non ci sono quantità residue da ordinare.");
    const [numbered, number] = nextNumber(db, "ord", "ORD", ctx.now);
    let next = numbered;
    const order: PurchaseOrder = {
      id: ctx.newId(),
      number,
      supplierId: input.supplierId,
      siteId: req.siteId,
      requestId: req.id,
      orderDate: toISODate(ctx.now),
      expectedDate: input.expectedDate,
      status: "bozza",
      items: items.map(({ it, residual }) => ({
        id: ctx.newId(),
        productId: it.productId,
        quantity: residual,
        unitPrice: db.products.find((p) => p.id === it.productId)?.unitCost ?? 0,
        quantityReceived: 0,
      })),
      notes: `Generato da richiesta ${req.number}.`,
      deliveries: [],
      history: [event(ctx, `Ordine creato dalla richiesta ${req.number}`)],
      createdBy: ctx.user.id,
      createdAt: iso(ctx.now),
      updatedAt: iso(ctx.now),
    };
    next = {
      ...next,
      purchaseOrders: [...next.purchaseOrders, order],
      materialRequests: replaceById(next.materialRequests, {
        ...req,
        status: req.status === "approvata" ? "in_ordine" : req.status,
        purchaseOrderId: order.id,
        updatedAt: iso(ctx.now),
        history: [...req.history, event(ctx, `Creato ordine al fornitore ${number}`)],
      }),
    };
    next = addAudit(next, ctx, { action: "ordine.creato", entityType: "purchase_order", entityId: order.id, summary: `Creato l'ordine ${number} dalla richiesta ${req.number}` });
    return ok(next, order.id);
  });

/**
 * Chiude il residuo di righe di una richiesta consegnata in parte: quel materiale non è più atteso dal cantiere.
 * Non crea movimenti e non modifica le quantità richieste, approvate o consegnate: registra per riga la quantità
 * chiusa, con autore, data e motivo, nello storico. Quando nessuna riga ha più un residuo la richiesta diventa
 * «Chiusa». Idempotente tramite `operationKey`. Solo modello demo locale: lo schema SQL non ha ancora questi dati.
 */
export const closeRequestResidual: Action<{ id: ID; itemIds: ID[]; reason: string; operationKey: string }, { duplicate: boolean }> = (db, input, ctx) =>
  guard(() => {
    const req = findOrThrow(db.materialRequests, input.id, "Richiesta");
    if (req.requesterId !== ctx.user.id && !can(ctx.user.role, "requests.approve")) {
      throw new DomainError("Solo il richiedente o il titolare possono chiudere il residuo della richiesta.");
    }
    assertSiteAccess(db, ctx.user, req.siteId);
    if (!input.operationKey) throw new DomainError("Errore interno: operazione non registrata. Riprova.");
    if ((req.closures ?? []).some((c) => c.id === input.operationKey)) return ok(db, { duplicate: true as boolean }, { duplicate: true });
    if (!REQUEST_CLOSABLE.includes(req.status)) {
      throw new DomainError(
        req.deliveries.length === 0
          ? "Non è stato consegnato nulla: invece di chiudere il residuo, annulla la richiesta."
          : "La richiesta non ha più residui da chiudere.",
      );
    }
    const reason = input.reason.trim();
    if (reason.length < 5) throw new DomainError("Indica il motivo della chiusura (almeno 5 caratteri).");
    if (reason.length > 300) throw new DomainError("Motivo della chiusura: massimo 300 caratteri.");
    if (input.itemIds.length === 0) throw new DomainError("Seleziona almeno una riga con un residuo da chiudere.");
    if (new Set(input.itemIds).size !== input.itemIds.length) throw new DomainError("La stessa riga compare due volte: ricarica la pagina e riprova.");
    const lines = input.itemIds.map((itemId) => {
      const item = req.items.find((it) => it.id === itemId);
      if (!item) throw new DomainError("Riga della richiesta non trovata: ricarica la pagina e riprova.");
      const quantity = requestItemResidual(item);
      if (quantity <= 0) throw new DomainError("Una riga selezionata non ha più un residuo da chiudere: ricarica la pagina e riprova.");
      return { itemId, quantity };
    });
    const items = req.items.map((it) => {
      const l = lines.find((x) => x.itemId === it.id);
      return l ? { ...it, quantityClosed: roundQty((it.quantityClosed ?? 0) + l.quantity) } : it;
    });
    const settled = requestSettledStatus(items);
    const rows = `${lines.length} ${lines.length === 1 ? "riga" : "righe"}`;
    const updated: MaterialRequest = {
      ...req,
      items,
      status: settled ?? req.status,
      closures: [...(req.closures ?? []), { id: input.operationKey, date: iso(ctx.now), userId: ctx.user.id, reason, lines }],
      updatedAt: iso(ctx.now),
      history: [...req.history, event(ctx, `Residuo chiuso su ${rows}${settled ? " · richiesta chiusa" : ""}. Motivo: ${reason}`)],
    };
    let next: DemoDatabase = { ...db, materialRequests: replaceById(db.materialRequests, updated) };
    const site = db.sites.find((x) => x.id === req.siteId);
    next = addNotification(next, ctx, {
      type: "richiesta_materiali",
      title: `Residuo chiuso: richiesta ${req.number}`,
      message: `${site?.name ?? "Cantiere"} · ${rows} non più da consegnare · da ${userName(db, ctx.user.id)}`,
      href: `/richieste/${req.id}`,
      // Avvisa l'altra parte: il titolare se chiude il capocantiere, il capocantiere se chiude il titolare.
      audience: ctx.user.role === "admin" ? ["capocantiere"] : ["admin"],
      siteId: req.siteId,
    });
    next = addAudit(next, ctx, { action: "richiesta.residuo_chiuso", entityType: "material_request", entityId: req.id, summary: `Chiuso il residuo di ${req.number} (${rows})` });
    return ok(next, { duplicate: false as boolean });
  });
