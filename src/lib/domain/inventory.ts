import type {
  DemoDatabase,
  DemoUser,
  ID,
  MaterialRequest,
  MaterialRequestItem,
  MovementSourceType,
  MovementType,
  OrderStatus,
  Product,
  PurchaseOrder,
  PurchaseOrderItem,
  RequestStatus,
  StockMovement,
  Warehouse,
} from "@/types/domain";
import { MOVEMENT_TYPE } from "@/config/labels";
import { formatQty } from "@/lib/utils/format";
import { can, visibleSiteIds } from "@/lib/permissions";
import {
  type ActionContext,
  type ActionResult,
  DomainError,
  addNotification,
  iso,
  ok,
  roundQty,
} from "./core";
import { assertQuantity } from "./quantity";

// ---------------------------------------------------------------------------
// Tipi di magazzino
// ---------------------------------------------------------------------------

/** Magazzino fisso dell'impresa (principale o deposito): riceve carichi, acquisti, trasferimenti e rientri. */
export function isPermanentWarehouse(w: Pick<Warehouse, "kind">): boolean {
  return w.kind === "principale" || w.kind === "deposito";
}

/**
 * Ordine dell'elenco Movimenti: data/ora decrescente (il più recente in alto); a parità di istante (ad esempio
 * «Affida e consuma», due operazioni registrate insieme) il numero dell'operazione CRESCENTE, così l'affidamento
 * (numero più basso) sta sempre sopra il consumo. I movimenti senza operazione, a parità, vengono dopo le
 * operazioni. Solo ordinamento in lista: nessun dato cambia.
 */
export function compareMovementGroups(
  a: { occurredAt: string; operation: { number: string } | null },
  b: { occurredAt: string; operation: { number: string } | null },
): number {
  if (a.occurredAt !== b.occurredAt) return b.occurredAt.localeCompare(a.occurredAt);
  if (a.operation && b.operation) return a.operation.number.localeCompare(b.operation.number, "it", { numeric: true });
  if (a.operation) return -1;
  if (b.operation) return 1;
  return 0;
}

/**
 * Nome che il magazzino aveva al momento `at` (operazioni e fogli già registrati): il nome precedente alla prima
 * rinomina successiva, altrimenti quello attuale. Lo storico (`warehouse_renames`) esiste dalla migrazione 0019:
 * per le rinomine precedenti non c'è traccia e si mostra il nome attuale.
 */
export function warehouseNameAt(db: Pick<DemoDatabase, "warehouses" | "warehouseRenames">, warehouseId: ID, at: string): string | undefined {
  const w = db.warehouses.find((x) => x.id === warehouseId);
  if (!w) return undefined;
  const t = Date.parse(at);
  let first: { changedAt: string; oldName: string } | undefined;
  for (const r of db.warehouseRenames) {
    if (r.warehouseId !== warehouseId || !(Date.parse(r.changedAt) > t)) continue;
    if (!first || Date.parse(r.changedAt) < Date.parse(first.changedAt)) first = r;
  }
  return first ? first.oldName : w.name;
}

/** Magazzino temporaneo (furgone, squadra, cantiere): riceve materiale solo per affidamento. */
export function isTemporaryWarehouse(w: Pick<Warehouse, "kind">): boolean {
  return !isPermanentWarehouse(w);
}

/**
 * Magazzini proponibili nei menu di scelta esistenti (consegne, ricevimenti, consumi, rapportini, movimenti):
 * solo i permanenti attivi, finché non ci sono le schermate per i magazzini temporanei.
 */
export function selectableWarehouses(db: Pick<DemoDatabase, "warehouses">): Warehouse[] {
  return db.warehouses.filter((w) => w.active && isPermanentWarehouse(w));
}

/** Magazzino principale attivo (o il primo selezionabile), usato come scelta predefinita nei menu. */
export function defaultWarehouse(db: Pick<DemoDatabase, "warehouses">): Warehouse | undefined {
  const list = selectableWarehouses(db);
  return list.find((w) => w.isMain) ?? list[0];
}

/**
 * REGOLA CONTABILE: la giacenza è sempre derivata dai movimenti.
 * giacenza(prodotto, magazzino) = Σ quantità in entrata − Σ quantità in uscita.
 */
export type StockIndex = Map<ID, Map<ID, number>>;

export function buildStockIndex(movements: StockMovement[]): StockIndex {
  const index: StockIndex = new Map();
  const bump = (productId: ID, warehouseId: ID, delta: number) => {
    let byWh = index.get(productId);
    if (!byWh) {
      byWh = new Map();
      index.set(productId, byWh);
    }
    byWh.set(warehouseId, roundQty((byWh.get(warehouseId) ?? 0) + delta));
  };
  for (const m of movements) {
    if (m.toWarehouseId) bump(m.productId, m.toWarehouseId, m.quantity);
    if (m.fromWarehouseId) bump(m.productId, m.fromWarehouseId, -m.quantity);
  }
  return index;
}

/**
 * Indice delle giacenze del database corrente. Con `stockLevels` (modalità Supabase) usa le giacenze calcolate
 * dal server per i magazzini visibili; altrimenti le ricalcola da tutti i movimenti (demo locale).
 */
export function stockIndexOf(db: Pick<DemoDatabase, "movements" | "stockLevels">): StockIndex {
  if (!db.stockLevels) return buildStockIndex(db.movements);
  const index: StockIndex = new Map();
  for (const l of db.stockLevels) {
    let byWh = index.get(l.productId);
    if (!byWh) {
      byWh = new Map();
      index.set(l.productId, byWh);
    }
    byWh.set(l.warehouseId, roundQty((byWh.get(l.warehouseId) ?? 0) + l.quantity));
  }
  return index;
}

export function stockFromIndex(index: StockIndex, productId: ID, warehouseId?: ID | null): number {
  const byWh = index.get(productId);
  if (!byWh) return 0;
  if (warehouseId) return byWh.get(warehouseId) ?? 0;
  let total = 0;
  for (const q of byWh.values()) total += q;
  return roundQty(total);
}

export function getStock(db: DemoDatabase, productId: ID, warehouseId?: ID | null): number {
  return stockFromIndex(stockIndexOf(db), productId, warehouseId);
}

export function inventoryValue(db: DemoDatabase, index = stockIndexOf(db)): number {
  return db.products.reduce((sum, p) => sum + stockFromIndex(index, p.id) * (p.unitCost ?? 0), 0);
}

/**
 * Giacenza nei soli magazzini fissi (principale e deposito) visibili: è quella che si confronta con la scorta minima.
 * Il materiale affidato a furgoni, squadre e magazzini di cantiere non è più disponibile in magazzino.
 */
export function permanentStock(db: Pick<DemoDatabase, "warehouses">, index: StockIndex, productId: ID): number {
  const byWh = index.get(productId);
  if (!byWh) return 0;
  let total = 0;
  for (const w of db.warehouses) if (isPermanentWarehouse(w)) total += byWh.get(w.id) ?? 0;
  return roundQty(total);
}

/** Giacenza nei magazzini temporanei visibili («In affidamento»). */
export function entrustedStock(db: Pick<DemoDatabase, "warehouses">, index: StockIndex, productId: ID): number {
  const byWh = index.get(productId);
  if (!byWh) return 0;
  let total = 0;
  for (const w of db.warehouses) if (!isPermanentWarehouse(w)) total += byWh.get(w.id) ?? 0;
  return roundQty(total);
}

/** Articoli attivi sotto la scorta minima, calcolata sui soli magazzini fissi (come l'avviso del server, 0013). */
export function lowStockProducts(db: DemoDatabase, index = stockIndexOf(db)) {
  return db.products
    .filter((p) => p.active)
    .map((p) => ({ product: p, stock: permanentStock(db, index, p.id) }))
    .filter((x) => x.stock < x.product.minStock)
    .sort((a, b) => a.stock / (a.product.minStock || 1) - b.stock / (b.product.minStock || 1));
}

/** Direzione del movimento rispetto al magazzino: +1 entrata, −1 uscita, 0 neutro (trasferimento sul totale). */
export function movementSign(m: Pick<StockMovement, "fromWarehouseId" | "toWarehouseId">): -1 | 0 | 1 {
  if (m.fromWarehouseId && m.toWarehouseId) return 0;
  if (m.toWarehouseId) return 1;
  return -1;
}

export interface MovementDraft {
  productId: ID;
  quantity: number;
  type: MovementType;
  fromWarehouseId?: ID | null;
  toWarehouseId?: ID | null;
  siteId?: ID | null;
  supplierId?: ID | null;
  reason: string;
  documentRef?: string;
  unitCost?: number;
  sourceType: MovementSourceType;
  sourceId?: ID | null;
  operationKey: string;
  occurredAt?: string;
  /** Operazione di magazzino di cui il movimento è una riga. */
  operationId?: ID | null;
  /** Dipendente a cui il materiale è affidato o che lo ha usato. */
  employeeId?: ID | null;
}

/** Verifica la coerenza strutturale del movimento in base al tipo. */
export function validateDraftStructure(db: DemoDatabase, d: MovementDraft): void {
  const product = db.products.find((p) => p.id === d.productId);
  if (!product) throw new DomainError("Prodotto non trovato.");
  if (!product.active) throw new DomainError(`Il prodotto ${product.name} non è attivo.`);
  if (!Number.isFinite(d.quantity) || d.quantity <= 0) {
    throw new DomainError("La quantità deve essere un numero maggiore di zero.");
  }
  // Regola unica per unità: interi per pz, sacchi e confezioni; per le altre, al massimo i decimali dichiarati.
  // Un valore con più decimali viene rifiutato, non arrotondato.
  assertQuantity(d.quantity, product);
  if (!d.operationKey) throw new DomainError("Errore interno: operazione non registrata. Riprova.");

  const from = d.fromWarehouseId ?? null;
  const to = d.toWarehouseId ?? null;
  const fromWh = from ? db.warehouses.find((w) => w.id === from) : undefined;
  const toWh = to ? db.warehouses.find((w) => w.id === to) : undefined;
  if ((from && !fromWh) || (to && !toWh)) throw new DomainError("Magazzino non valido: scegline uno dall'elenco.");
  for (const w of [fromWh, toWh]) {
    if (w && !w.active) throw new DomainError(`${w.name} è chiuso: non puoi registrare movimenti. Scegli un altro magazzino.`);
  }

  const needSite = d.type === "scarico_cantiere" || d.type === "reso_cantiere";
  if (needSite) {
    const site = db.sites.find((s) => s.id === d.siteId && !s.deletedAt);
    if (!site) throw new DomainError("Seleziona un cantiere valido.");
    if (site.status === "archiviato") throw new DomainError("Il cantiere è archiviato: non puoi registrare movimenti di magazzino.");
  }

  const label = MOVEMENT_TYPE[d.type].label;
  switch (d.type) {
    case "carico_iniziale":
    case "acquisto":
    case "reso_cantiere":
      if (!to || from) throw new DomainError(`${label}: indica solo il magazzino di destinazione.`);
      break;
    case "scarico_cantiere":
    case "reso_fornitore":
      if (!from || to) throw new DomainError(`${label}: indica solo il magazzino di origine.`);
      break;
    case "trasferimento":
      if (!from || !to) throw new DomainError("Trasferimento: indica il magazzino di origine e quello di destinazione.");
      if (from === to) throw new DomainError("Trasferimento: origine e destinazione devono essere diverse.");
      break;
    case "rettifica":
      if ((from && to) || (!from && !to)) {
        throw new DomainError("Rettifica: indica il magazzino e se la quantità aumenta o diminuisce.");
      }
      if (!d.reason.trim()) throw new DomainError("Rettifica: scrivi la causale.");
      break;
    case "affidamento":
    case "rientro":
      if (!from || !to) throw new DomainError(`${label}: indica il magazzino di origine e quello di destinazione.`);
      break;
  }

  // Tipi di magazzino ammessi per ogni movimento (la rettifica vale per qualunque magazzino).
  const permanent = (w: Warehouse | undefined, role: string) => {
    if (w && !isPermanentWarehouse(w)) throw new DomainError(`${label}: ${role} deve essere un magazzino fisso (principale o deposito), non ${w.name}.`);
  };
  const temporary = (w: Warehouse | undefined, role: string) => {
    if (w && !isTemporaryWarehouse(w)) throw new DomainError(`${label}: ${role} deve essere un furgone, una squadra o un magazzino di cantiere, non ${w.name}.`);
  };
  switch (d.type) {
    case "carico_iniziale":
    case "acquisto":
      permanent(toWh, "la destinazione");
      break;
    case "reso_cantiere":
      // Il reso di una rettifica del rapportino torna al magazzino d'origine dello scarico, anche temporaneo
      // (come `_post_movement` della migrazione 0017); un magazzino di cantiere solo dal suo cantiere.
      if (d.sourceType === "rapportino" && toWh && isTemporaryWarehouse(toWh)) {
        if (toWh.kind === "cantiere" && toWh.siteId !== d.siteId) {
          throw new DomainError(`${label}: il materiale torna in ${toWh.name} solo dal suo cantiere.`);
        }
        break;
      }
      permanent(toWh, "la destinazione");
      break;
    case "reso_fornitore":
      permanent(fromWh, "l'origine");
      break;
    case "trasferimento":
      permanent(fromWh, "l'origine");
      permanent(toWh, "la destinazione");
      break;
    case "affidamento":
      permanent(fromWh, "l'origine");
      temporary(toWh, "la destinazione");
      break;
    case "rientro":
      temporary(fromWh, "l'origine");
      permanent(toWh, "la destinazione");
      break;
    case "scarico_cantiere":
      // Il magazzino di un cantiere si consuma solo su quel cantiere.
      if (fromWh?.kind === "cantiere" && fromWh.siteId !== d.siteId) {
        throw new DomainError(`${label}: il materiale di ${fromWh.name} si usa solo nel suo cantiere.`);
      }
      break;
  }
}

/** Vero se un movimento già registrato ha lo stesso contenuto della bozza (stessa chiave inviata di nuovo). */
function sameMovementContent(m: StockMovement, d: MovementDraft): boolean {
  return (
    m.productId === d.productId &&
    m.quantity === roundQty(d.quantity) &&
    m.type === d.type &&
    m.fromWarehouseId === (d.fromWarehouseId ?? null) &&
    m.toWarehouseId === (d.toWarehouseId ?? null)
  );
}

/**
 * Applica uno o più movimenti in modo ATOMICO e IDEMPOTENTE:
 * - i draft con `operationKey` già registrata vengono ignorati (nessun doppio scarico), ma solo se il contenuto
 *   coincide (prodotto, quantità, tipo, magazzini): la stessa chiave con dati diversi è un errore, mai una sostituzione;
 * - se un qualunque movimento porterebbe una giacenza sotto zero, nessun movimento viene applicato;
 * - le giacenze sono verificate in sequenza, quindi più righe sullo stesso prodotto si sommano.
 */
export function applyMovements(
  db: DemoDatabase,
  drafts: MovementDraft[],
  ctx: ActionContext,
): ActionResult<{ created: StockMovement[]; skipped: StockMovement[] }> {
  const existingByKey = new Map(db.movements.map((m) => [m.operationKey, m]));
  const seenKeys = new Set<string>();
  const index = stockIndexOf(db);
  const created: StockMovement[] = [];
  const skipped: StockMovement[] = [];
  const totalsBefore = new Map<ID, number>();

  for (const d of drafts) {
    const existing = existingByKey.get(d.operationKey);
    if (existing) {
      if (!sameMovementContent(existing, d)) {
        throw new DomainError("Questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti prima di ripetere.");
      }
      skipped.push(existing);
      continue;
    }
    if (seenKeys.has(d.operationKey)) throw new DomainError("Errore interno: operazione non registrata. Ricarica la pagina e ripeti l'operazione.");
    seenKeys.add(d.operationKey);

    validateDraftStructure(db, d);
    const product = db.products.find((p) => p.id === d.productId) as Product;
    if (!totalsBefore.has(product.id)) totalsBefore.set(product.id, stockFromIndex(index, product.id));

    const qty = roundQty(d.quantity);
    const from = d.fromWarehouseId ?? null;
    const to = d.toWarehouseId ?? null;

    if (from) {
      const available = stockFromIndex(index, product.id, from);
      if (roundQty(available - qty) < 0) {
        const wh = db.warehouses.find((w) => w.id === from)?.name ?? "magazzino";
        throw new DomainError(
          `Giacenza insufficiente per «${product.name}» in ${wh}: disponibili ${formatQty(available, product.unit)}, richiesti ${formatQty(qty, product.unit)}. Riduci la quantità o scegli un altro magazzino.`,
        );
      }
    }

    // Aggiorna l'indice per le righe successive
    let byWh = index.get(product.id);
    if (!byWh) {
      byWh = new Map();
      index.set(product.id, byWh);
    }
    if (from) byWh.set(from, roundQty((byWh.get(from) ?? 0) - qty));
    if (to) byWh.set(to, roundQty((byWh.get(to) ?? 0) + qty));

    created.push({
      id: ctx.newId(),
      productId: product.id,
      quantity: qty,
      type: d.type,
      occurredAt: d.occurredAt ?? iso(ctx.now),
      userId: ctx.user.id,
      fromWarehouseId: from,
      toWarehouseId: to,
      siteId: d.siteId ?? null,
      supplierId: d.supplierId ?? null,
      reason: d.reason.trim(),
      documentRef: d.documentRef?.trim() ?? "",
      unitCost: d.unitCost ?? product.unitCost,
      sourceType: d.sourceType,
      sourceId: d.sourceId ?? null,
      operationKey: d.operationKey,
      operationId: d.operationId ?? null,
      employeeId: d.employeeId ?? null,
      createdAt: iso(ctx.now),
    });
  }

  if (created.length === 0) {
    return ok(db, { created, skipped }, { duplicate: skipped.length > 0 });
  }

  let next: DemoDatabase = { ...db, movements: [...db.movements, ...created] };

  // Avviso scorta bassa quando la giacenza totale scende sotto la soglia minima
  for (const [productId, before] of totalsBefore) {
    const product = db.products.find((p) => p.id === productId);
    if (!product) continue;
    const after = stockFromIndex(index, productId);
    if (after < product.minStock && before >= product.minStock) {
      const trigger = created.find((m) => m.productId === productId);
      next = addNotification(next, ctx, {
        type: "scorta_bassa",
        title: `Sotto scorta: ${product.name}`,
        message: `Giacenza ${formatQty(after, product.unit)}, scorta minima ${formatQty(product.minStock, product.unit)}.`,
        href: `/magazzino/${product.id}`,
        audience: ["admin"],
        siteId: null,
        dedupeKey: `scorta_bassa:${productId}:${trigger?.id ?? ""}`,
      });
    }
  }

  return ok(next, { created, skipped });
}

/** Quantità netta di un prodotto assegnata a un cantiere (scarichi − resi). */
export function siteMaterialSummary(db: DemoDatabase, siteId: ID) {
  const map = new Map<ID, { productId: ID; issued: number; returned: number; value: number }>();
  for (const m of db.movements) {
    if (m.siteId !== siteId) continue;
    if (m.type !== "scarico_cantiere" && m.type !== "reso_cantiere") continue;
    const row = map.get(m.productId) ?? { productId: m.productId, issued: 0, returned: 0, value: 0 };
    if (m.type === "scarico_cantiere") {
      row.issued = roundQty(row.issued + m.quantity);
      row.value += m.quantity * (m.unitCost ?? 0);
    } else {
      row.returned = roundQty(row.returned + m.quantity);
      row.value -= m.quantity * (m.unitCost ?? 0);
    }
    map.set(m.productId, row);
  }
  return [...map.values()].map((r) => ({ ...r, net: roundQty(r.issued - r.returned) }));
}

/**
 * Regola del reso da cantiere: non può rientrare più materiale di quello uscito verso il cantiere
 * (scarichi − resi già registrati). Restituisce il messaggio d'errore, oppure `null` se il reso è ammesso.
 */
export function siteReturnError(db: DemoDatabase, siteId: ID, productId: ID, quantity: number): string | null {
  const net = siteMaterialSummary(db, siteId).find((r) => r.productId === productId)?.net ?? 0;
  if (roundQty(quantity) <= net) return null;
  const product = db.products.find((p) => p.id === productId);
  if (net > 0 && product) {
    return `Reso da cantiere: al cantiere risultano consegnati al netto ${formatQty(net, product.unit)} di ${product.name}; non puoi farne rientrare di più.`;
  }
  return `Reso da cantiere: a questo cantiere non risulta consegnato ${product ? `«${product.name}»` : "questo materiale"}.`;
}

/** Valore economico di un movimento ai fini dei consumi di cantiere (positivo = costo). */
export function consumptionValue(m: StockMovement): number {
  // Costo non visibile per il ruolo (`null`): vale 0. I costi li vede solo il titolare.
  if (m.type === "scarico_cantiere") return m.quantity * (m.unitCost ?? 0);
  if (m.type === "reso_cantiere") return -m.quantity * (m.unitCost ?? 0);
  return 0;
}

// ---------------------------------------------------------------------------
// Letture per le viste del magazzino. Funzioni pure: usano solo i dati esistenti
// (movimenti, richieste, ordini) e non creano una seconda fonte della giacenza.
// ---------------------------------------------------------------------------

/** Stato della scorta di un articolo. Nelle viste va sempre mostrato con testo e icona, mai solo con il colore. */
export type StockLevel = "non_attivo" | "esaurito" | "sotto_scorta" | "disponibile";

export function stockLevel(product: Pick<Product, "active" | "minStock">, total: number): StockLevel {
  if (!product.active) return "non_attivo";
  if (total <= 0) return "esaurito";
  if (total < product.minStock) return "sotto_scorta";
  return "disponibile";
}

/** Giacenza dell'articolo in ogni magazzino, nell'ordine dei magazzini: la somma coincide con la giacenza totale. */
export function stockByWarehouse(index: StockIndex, productId: ID, warehouses: { id: ID }[]): { warehouseId: ID; quantity: number }[] {
  return warehouses.map((w) => ({ warehouseId: w.id, quantity: stockFromIndex(index, productId, w.id) }));
}

/** Richieste approvate che attendono ancora, in tutto o in parte, la consegna al cantiere. */
export const REQUEST_AWAITING_DELIVERY: readonly RequestStatus[] = ["approvata", "in_ordine", "parzialmente_consegnata"];

/** Ordini inviati al fornitore e non ancora ricevuti del tutto (come `orderOpenValue`). */
export const ORDER_AWAITING_RECEIPT: readonly OrderStatus[] = ["inviato", "confermato", "parzialmente_consegnato"];

/**
 * Quantità approvata e ancora da consegnare di una riga di richiesta: approvato − consegnato − chiuso.
 * È l'unica regola del residuo: la usano consegna, chiusura, ordine dalla richiesta e tutte le viste.
 */
export function requestItemResidual(item: Pick<MaterialRequestItem, "quantityApproved" | "quantityDelivered" | "quantityClosed">): number {
  return Math.max(0, roundQty((item.quantityApproved ?? 0) - item.quantityDelivered - (item.quantityClosed ?? 0)));
}

/** Quantità ordinata e ancora da ricevere di una riga d'ordine: ordinato − ricevuto − chiuso (stessa regola del ricevimento). */
export function orderItemResidual(item: Pick<PurchaseOrderItem, "quantity" | "quantityReceived" | "quantityClosed">): number {
  return Math.max(0, roundQty(item.quantity - item.quantityReceived - (item.quantityClosed ?? 0)));
}

/** Stati in cui si può chiudere il residuo: solo dopo almeno una consegna parziale (prima si annulla). */
export const REQUEST_CLOSABLE: readonly RequestStatus[] = ["parzialmente_consegnata"];
export const ORDER_CLOSABLE: readonly OrderStatus[] = ["parzialmente_consegnato"];

export interface OpenRequestLine {
  request: MaterialRequest;
  item: MaterialRequestItem;
  /** Quantità ancora da consegnare (richieste approvate) oppure richiesta (in attesa di approvazione). */
  quantity: number;
  stage: "da_approvare" | "da_consegnare";
}

/**
 * Righe di richiesta ancora aperte per un articolo: in attesa di approvazione oppure approvate e da consegnare.
 * `siteIds` limita ai cantieri visibili all'utente (`null` = tutti).
 */
export function openRequestLines(db: DemoDatabase, productId: ID, siteIds: ReadonlySet<ID> | null = null): OpenRequestLine[] {
  const lines: OpenRequestLine[] = [];
  for (const request of db.materialRequests) {
    if (siteIds && !siteIds.has(request.siteId)) continue;
    const pending = request.status === "in_attesa";
    if (!pending && !REQUEST_AWAITING_DELIVERY.includes(request.status)) continue;
    for (const item of request.items) {
      if (item.productId !== productId) continue;
      const quantity = pending ? roundQty(item.quantityRequested) : requestItemResidual(item);
      if (quantity > 0) lines.push({ request, item, quantity, stage: pending ? "da_approvare" : "da_consegnare" });
    }
  }
  return lines.sort((a, b) => a.request.neededBy.localeCompare(b.request.neededBy));
}

/**
 * Materiale promesso ai cantieri: residui approvati delle richieste non ancora consegnati, per articolo.
 * Resta fisicamente in magazzino (l'approvazione non muove la merce) ma è già destinato a un cantiere.
 */
export function committedToSites(db: DemoDatabase, siteIds: ReadonlySet<ID> | null = null): Map<ID, number> {
  const out = new Map<ID, number>();
  for (const request of db.materialRequests) {
    if (!REQUEST_AWAITING_DELIVERY.includes(request.status)) continue;
    if (siteIds && !siteIds.has(request.siteId)) continue;
    for (const item of request.items) {
      const residual = requestItemResidual(item);
      if (residual > 0) out.set(item.productId, roundQty((out.get(item.productId) ?? 0) + residual));
    }
  }
  return out;
}

export interface IncomingOrderLine {
  order: PurchaseOrder;
  item: PurchaseOrderItem;
  quantity: number;
}

/** Righe d'ordine ancora da ricevere per un articolo (dato riservato a chi gestisce gli ordini). */
export function incomingOrderLines(db: DemoDatabase, productId: ID): IncomingOrderLine[] {
  const lines: IncomingOrderLine[] = [];
  for (const order of db.purchaseOrders) {
    if (!ORDER_AWAITING_RECEIPT.includes(order.status)) continue;
    for (const item of order.items) {
      if (item.productId !== productId) continue;
      const quantity = orderItemResidual(item);
      if (quantity > 0) lines.push({ order, item, quantity });
    }
  }
  return lines.sort((a, b) => a.order.expectedDate.localeCompare(b.order.expectedDate));
}

/** Quantità in arrivo dagli ordini aperti, per articolo. */
export function incomingFromOrders(db: DemoDatabase): Map<ID, number> {
  const out = new Map<ID, number>();
  for (const order of db.purchaseOrders) {
    if (!ORDER_AWAITING_RECEIPT.includes(order.status)) continue;
    for (const item of order.items) {
      const residual = orderItemResidual(item);
      if (residual > 0) out.set(item.productId, roundQty((out.get(item.productId) ?? 0) + residual));
    }
  }
  return out;
}

export interface StockEffect {
  warehouseId: ID;
  before: number;
  after: number;
}

/**
 * Anteprima dell'effetto di un movimento sulle giacenze dei magazzini coinvolti, prima di registrarlo.
 * Restituisce `null` se la quantità non è ancora valida. `insufficient` è vero quando il magazzino di
 * uscita non ha abbastanza materiale (lo stesso controllo che `applyMovements` farà al salvataggio).
 */
export function movementEffects(
  index: StockIndex,
  productId: ID,
  fromWarehouseId: ID | null | undefined,
  toWarehouseId: ID | null | undefined,
  quantity: number,
): { effects: StockEffect[]; insufficient: boolean } | null {
  if (!productId || !Number.isFinite(quantity) || roundQty(quantity) <= 0) return null;
  const qty = roundQty(quantity);
  const effects: StockEffect[] = [];
  let insufficient = false;
  if (fromWarehouseId) {
    const before = stockFromIndex(index, productId, fromWarehouseId);
    const after = roundQty(before - qty);
    if (after < 0) insufficient = true;
    effects.push({ warehouseId: fromWarehouseId, before, after });
  }
  if (toWarehouseId) {
    const before = stockFromIndex(index, productId, toWarehouseId);
    effects.push({ warehouseId: toWarehouseId, before, after: roundQty(before + qty) });
  }
  return effects.length > 0 ? { effects, insufficient } : null;
}

/**
 * Quali movimenti di magazzino un utente può vedere.
 * - Il titolare (tutti i cantieri) li vede tutti: `all` è vero e può leggere il saldo progressivo.
 * - Chi consulta il magazzino senza seguire tutti i cantieri (capocantiere) vede i movimenti interni, senza cantiere
 *   (carichi, acquisti, trasferimenti, rettifiche, resi al fornitore), e quelli dei cantieri che segue.
 * - I movimenti degli altri cantieri sono ESCLUSI del tutto, non mascherati: articolo, quantità, data e magazzino
 *   basterebbero a ricostruire l'attività di quei cantieri. Restano solo le giacenze aggregate per articolo e magazzino.
 * Per lo stesso motivo, chi non vede tutto non riceve il saldo progressivo («Totale dopo»): due saldi consecutivi
 * rivelerebbero i movimenti esclusi.
 */
export interface MovementScope {
  all: boolean;
  canSee: (m: Pick<StockMovement, "siteId" | "fromWarehouseId" | "toWarehouseId">) => boolean;
}

/**
 * Un utente può usare un magazzino temporaneo se ne è il responsabile oppure se il magazzino serve un cantiere
 * che l'utente vede (capocantiere: i suoi cantieri; operaio: il suo cantiere). Il titolare li usa tutti.
 * Stessa regola di `can_access_warehouse` (SQL).
 */
export function canUseTemporaryWarehouse(db: DemoDatabase, user: DemoUser, w: Warehouse): boolean {
  if (user.role === "admin") return true;
  if (user.employeeId && w.responsibleEmployeeId === user.employeeId) return true;
  if (!w.siteId) return false;
  const visible = visibleSiteIds(db, user);
  return visible === null || visible.has(w.siteId);
}

/**
 * Regola di visibilità di un movimento, identica alla funzione SQL `can_see_movement`:
 * - cantiere nullo oppure tra quelli visibili, E
 * - ogni magazzino indicato è fisso (principale, deposito) oppure un temporaneo che l'utente può usare, E
 * - se non riguarda un cantiere: l'utente consulta il magazzino (`inventory.view`) oppure il movimento tocca un suo
 *   magazzino temporaneo (l'operaio vede l'affidamento al proprio furgone, non i carichi interni).
 */
export function movementScope(db: DemoDatabase, user: DemoUser): MovementScope {
  const visible = visibleSiteIds(db, user);
  const internal = can(user.role, "inventory.view");
  const byId = new Map(db.warehouses.map((w) => [w.id, w]));
  const all = visible === null && internal;
  return {
    all,
    canSee: (m) => {
      if (all) return true;
      if (m.siteId && visible !== null && !visible.has(m.siteId)) return false;
      let touchesTemporary = false;
      for (const id of [m.fromWarehouseId, m.toWarehouseId]) {
        if (!id) continue;
        const w = byId.get(id);
        if (!w || isPermanentWarehouse(w)) continue;
        if (!canUseTemporaryWarehouse(db, user, w)) return false;
        touchesTemporary = true;
      }
      return m.siteId ? true : internal || touchesTemporary;
    },
  };
}

/** Movimenti visibili all'utente (vedi `movementScope`). */
export function visibleMovements(db: DemoDatabase, user: DemoUser): StockMovement[] {
  const scope = movementScope(db, user);
  return scope.all ? db.movements : db.movements.filter(scope.canSee);
}

/**
 * Movimenti di acquisto e reso al fornitore: causale e documento (DDT, ordine, fornitore citato a mano) sono dati
 * degli acquisti e si mostrano solo a chi gestisce i fornitori.
 */
export function isPurchaseMovement(m: Pick<StockMovement, "type">): boolean {
  return m.type === "acquisto" || m.type === "reso_fornitore";
}
