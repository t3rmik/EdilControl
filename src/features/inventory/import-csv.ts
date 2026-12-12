import type { DemoDatabase, ID, Product, ProductCategoryNode, StockOperation, Unit, Warehouse, WarehouseLocation } from "@/types/domain";
import { type Action, DomainError, addAudit, assertCan, guard, iso, nextNumber, ok, roundQty } from "@/lib/domain/core";
import { applyMovements, isPermanentWarehouse, type MovementDraft } from "@/lib/domain/inventory";
import { quantityError } from "@/lib/domain/quantity";
import { INITIAL_INVENTORY_REF, UNIT } from "@/config/labels";
import { findCategory } from "./categories";

/**
 * Inventario iniziale da file CSV (solo titolare). Funzioni pure: lettura del file (UTF-8 con o senza BOM, oppure
 * Windows-1252), separatore «;», virgola decimale, verifica riga per riga e azione di scrittura.
 * Con anche un solo errore non si scrive nulla. Un solo inventario iniziale per magazzino: chiave
 * `import:inventario:{warehouseId}`, la stessa del server (import_initial_inventory, migrazione 0015).
 */

// ---------------------------------------------------------------------------
// Lettura del file
// ---------------------------------------------------------------------------

export type CsvEncoding = "utf-8" | "windows-1252";

/** Testo del file: UTF-8 (il BOM si toglie) se valido, altrimenti Windows-1252 (Excel italiano). */
export function decodeCsvBytes(input: ArrayBuffer | Uint8Array): { text: string; encoding: CsvEncoding } {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: text.replace(/^﻿/, ""), encoding: "utf-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "windows-1252" };
  }
}

/** Righe e celle di un CSV con separatore `sep`, virgolette doppie e a capo CRLF o LF. Le righe vuote si saltano. */
export function parseCsv(text: string, sep = ";"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

/** «1.234» senza virgola: migliaia (1234) o decimali (1,234)? Non si indovina: è un errore di riga. */
export function isAmbiguousDecimal(raw: string): boolean {
  return /^-?\d{1,3}(\.\d{3})+$/.test(raw.trim().replace(/\s/g, ""));
}

/** Messaggio per un numero non leggibile, con l'indicazione per il caso ambiguo. */
function numberMessage(what: string, raw: string): string {
  return isAmbiguousDecimal(raw)
    ? `${what}: il valore «${raw}» è ambiguo, scrivi ${raw.replace(/\./g, "")} senza punto, oppure usa la virgola per i decimali.`
    : `${what} «${raw}» non è un numero.`;
}

/**
 * Numero scritto all'italiana: «1.234,5» → 1234.5, «12,5» → 12.5. Il punto vale come separatore decimale solo se
 * è l'unico separatore e non sembra un separatore delle migliaia («12.5» → 12.5; «1.234» → `NaN`, ambiguo).
 * Cella vuota → `null`; testo non numerico → `NaN`.
 */
export function parseDecimal(raw: string): number | null {
  const s = raw.trim().replace(/\s/g, "");
  if (s === "") return null;
  if (isAmbiguousDecimal(s)) return Number.NaN;
  let normalized: string;
  if (s.includes(",")) normalized = s.replace(/\./g, "").replace(",", ".");
  else normalized = s;
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Unità di misura dell'anagrafica (anche abbreviazioni dell'ERP: PZ → pezzi, MT → metri). */
const UNIT_ALIASES: Record<string, Unit> = {
  pz: "pz", pezzi: "pz", pezzo: "pz", nr: "pz", n: "pz",
  mt: "m", m: "m", metri: "m", metro: "m", ml: "m",
  kg: "kg", chilogrammi: "kg",
  t: "t", ton: "t", tonnellate: "t",
  l: "l", lt: "l", litri: "l",
  m2: "m2", mq: "m2", "m²": "m2",
  m3: "m3", mc: "m3", "m³": "m3",
  sacchi: "sacchi", sacco: "sacchi", sc: "sacchi",
  conf: "conf", cf: "conf", confezioni: "conf", confezione: "conf",
};

export function parseUnit(raw: string): Unit | null {
  return UNIT_ALIASES[raw.trim().toLocaleLowerCase("it-IT").replace(/\.$/, "")] ?? null;
}

const UNIT_HINT = "PZ, MT, KG, T, LT, MQ, MC, SACCHI, CONF";

// ---------------------------------------------------------------------------
// Intestazioni (ordine libero, maiuscole indifferenti)
// ---------------------------------------------------------------------------

const normalizeHeader = (h: string) =>
  h
    .replace(/^﻿/, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.]/g, "")
    .replace(/[-_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

type ArticleField = "sku" | "name" | "category" | "subcategory" | "unit" | "minStock" | "unitCost" | "supplier" | "warehouse" | "location" | "sublocation";
type InventoryField = "sku" | "warehouse" | "quantity";

const ARTICLE_HEADERS: Record<ArticleField, string[]> = {
  sku: ["codice", "codice articolo", "cod articolo"],
  name: ["descrizione", "nome prodotto", "nome", "articolo"],
  category: ["categoria"],
  subcategory: ["sottocategoria", "sotto categoria"],
  unit: ["unita", "um", "unita di misura"],
  minStock: ["scorta minima", "scorta"],
  unitCost: ["costo", "costo unitario"],
  supplier: ["codice fornitore", "fornitore"],
  warehouse: ["magazzino"],
  location: ["ubicazione"],
  sublocation: ["sotto ubicazione", "sottoubicazione"],
};
const INVENTORY_HEADERS: Record<InventoryField, string[]> = {
  sku: ["codice", "codice articolo"],
  warehouse: ["magazzino"],
  quantity: ["quantita", "qta", "giacenza"],
};

/** Colonne riconosciute → indice. Errore se manca una colonna obbligatoria. */
function mapHeaders<F extends string>(header: string[], aliases: Record<F, string[]>, required: NoInfer<F>[], labels: Record<NoInfer<F>, string>) {
  const index = {} as Record<F, number>;
  const normalized = header.map(normalizeHeader);
  for (const field of Object.keys(aliases) as F[]) {
    index[field] = normalized.findIndex((h) => aliases[field].includes(h));
  }
  const missing = required.filter((f) => index[f] < 0).map((f) => labels[f]);
  return { index, error: missing.length ? `Mancano le colonne: ${missing.join(", ")}.` : null };
}

export const ARTICLE_TEMPLATE_HEADERS = ["codice", "descrizione", "categoria", "sottocategoria", "unità", "scorta minima", "costo", "codice fornitore", "magazzino", "ubicazione", "sotto-ubicazione"];
export const INVENTORY_TEMPLATE_HEADERS = ["codice", "magazzino", "quantità"];

// ---------------------------------------------------------------------------
// Verifica riga per riga
// ---------------------------------------------------------------------------

export type ImportRowStatus = "nuovo" | "esistente" | "zero" | "ok" | "errore";

export interface ArticleRow {
  /** Riga del file (1 = intestazione). */
  line: number;
  sku: string;
  name: string;
  unit: Unit | null;
  minStock: number;
  unitCost: number;
  supplierId: ID | null;
  category: string;
  subcategory: string;
  location: string;
  sublocation: string;
  status: ImportRowStatus;
  errors: string[];
}

export interface InventoryRow {
  line: number;
  sku: string;
  quantity: number;
  status: ImportRowStatus;
  errors: string[];
}

export interface ParsedFile<R> {
  rows: R[];
  /** Errore del file intero (intestazioni, file vuoto). */
  fileError: string | null;
}

const SKU_RE = /^[A-Z0-9-]+$/;
const cell = (row: string[], i: number) => (i >= 0 ? (row[i] ?? "").trim() : "");
const sameText = (a: string, b: string) => a.trim().toLocaleLowerCase("it-IT") === b.trim().toLocaleLowerCase("it-IT");

/** La cella «magazzino» indica il magazzino scelto (codice o nome); vuota = va bene. */
function warehouseMismatch(value: string, warehouse: Warehouse): string | null {
  if (!value) return null;
  if (sameText(value, warehouse.code) || sameText(value, warehouse.name)) return null;
  return `Magazzino «${value}»: questo import è per ${warehouse.name} (${warehouse.code}).`;
}

function skuError(sku: string): string | null {
  if (!sku) return "Manca il codice.";
  if (sku.length > 30) return `Codice «${sku}»: al massimo 30 caratteri.`;
  if (!SKU_RE.test(sku)) return `Codice «${sku}»: sono ammessi solo lettere maiuscole, cifre e trattino (il codice non viene modificato).`;
  return null;
}

/**
 * File articoli: layout del modello oppure dell'anagrafica ERP («Codice», «Nome prodotto», «UM», «Categoria»,
 * «Sottocategoria»), in qualsiasi ordine. Il codice è la chiave: un articolo già in anagrafica non si modifica.
 */
export function validateArticles(db: Pick<DemoDatabase, "products" | "suppliers">, table: string[][], warehouse: Warehouse): ParsedFile<ArticleRow> {
  if (table.length === 0) return { rows: [], fileError: "Il file è vuoto." };
  const { index, error } = mapHeaders(table[0], ARTICLE_HEADERS, ["sku", "name", "unit"], {
    sku: "codice", name: "descrizione (o nome prodotto)", category: "categoria", subcategory: "sottocategoria", unit: "unità (o UM)",
    minStock: "scorta minima", unitCost: "costo", supplier: "codice fornitore", warehouse: "magazzino", location: "ubicazione", sublocation: "sotto-ubicazione",
  });
  if (error) return { rows: [], fileError: error };
  const seen = new Map<string, number>();
  const rows = table.slice(1).map((r, i): ArticleRow => {
    const line = i + 2;
    const errors: string[] = [];
    const sku = cell(r, index.sku);
    const row: ArticleRow = {
      line, sku, name: cell(r, index.name), unit: null, minStock: 0, unitCost: 0, supplierId: null,
      category: cell(r, index.category), subcategory: cell(r, index.subcategory),
      location: cell(r, index.location), sublocation: cell(r, index.sublocation), status: "nuovo", errors,
    };
    const skuErr = skuError(sku);
    if (skuErr) errors.push(skuErr);
    else if (seen.has(sku)) errors.push(`Codice ${sku} ripetuto (riga ${seen.get(sku)}).`);
    else seen.set(sku, line);
    const whErr = warehouseMismatch(cell(r, index.warehouse), warehouse);
    if (whErr) errors.push(whErr);
    if (!skuErr && db.products.some((p) => p.sku === sku)) {
      row.status = errors.length ? "errore" : "esistente";
      return row;
    }
    if (!row.name) errors.push("Manca la descrizione.");
    else if (row.name.length > 160) errors.push("Descrizione: al massimo 160 caratteri.");
    const unitRaw = cell(r, index.unit);
    row.unit = parseUnit(unitRaw);
    if (!unitRaw) errors.push("Manca l'unità di misura.");
    else if (!row.unit) errors.push(`Unità «${unitRaw}» non riconosciuta: usa ${UNIT_HINT}.`);
    const min = parseDecimal(cell(r, index.minStock));
    if (min !== null) {
      if (Number.isNaN(min)) errors.push(numberMessage("Scorta minima", cell(r, index.minStock)));
      else {
        row.minStock = min;
        const qErr = row.unit ? quantityError(min, row.unit, { allowZero: true, what: "La scorta minima" }) : min < 0 ? "La scorta minima non può essere negativa." : null;
        if (qErr) errors.push(qErr);
      }
    }
    const cost = parseDecimal(cell(r, index.unitCost));
    if (cost !== null) {
      if (Number.isNaN(cost)) errors.push(numberMessage("Costo", cell(r, index.unitCost)));
      else if (cost < 0) errors.push(`Costo «${cell(r, index.unitCost)}» non valido.`);
      else if (Math.round(cost * 100) / 100 !== cost) errors.push("Costo: al massimo due decimali.");
      else row.unitCost = cost;
    }
    const supplierRaw = cell(r, index.supplier);
    if (supplierRaw) {
      const s = db.suppliers.find((x) => sameText(x.name, supplierRaw) || sameText(x.vatNumber, supplierRaw) || x.id === supplierRaw);
      if (!s) errors.push(`Fornitore «${supplierRaw}» non trovato in anagrafica (usa il nome o la partita IVA).`);
      else row.supplierId = s.id;
    }
    if (row.subcategory && !row.category) errors.push("Sottocategoria senza categoria.");
    if (row.category.length > 80 || row.subcategory.length > 80) errors.push("Categoria e sottocategoria: al massimo 80 caratteri.");
    if (row.sublocation && !row.location) errors.push("Sotto-ubicazione senza ubicazione.");
    if (row.location.length > 40 || row.sublocation.length > 40) errors.push("Ubicazione e sotto-ubicazione: al massimo 40 caratteri.");
    if (errors.length) row.status = "errore";
    return row;
  });
  return { rows, fileError: rows.length === 0 ? "Il file non contiene righe dopo l'intestazione." : null };
}

/**
 * File inventario: «codice;magazzino;quantità». Il codice deve essere in anagrafica o tra i nuovi articoli senza
 * errori; quantità 0 = riga saltata. Errore se il magazzino ha già movimenti per l'articolo.
 */
export function validateInventory(
  db: Pick<DemoDatabase, "products" | "movements">,
  table: string[][],
  warehouse: Warehouse,
  articles: ArticleRow[] = [],
): ParsedFile<InventoryRow> {
  if (table.length === 0) return { rows: [], fileError: "Il file è vuoto." };
  const { index, error } = mapHeaders(table[0], INVENTORY_HEADERS, ["sku", "quantity"], { sku: "codice", warehouse: "magazzino", quantity: "quantità" });
  if (error) return { rows: [], fileError: error };
  const seen = new Map<string, number>();
  const rows = table.slice(1).map((r, i): InventoryRow => {
    const line = i + 2;
    const errors: string[] = [];
    const sku = cell(r, index.sku);
    const row: InventoryRow = { line, sku, quantity: 0, status: "ok", errors };
    const skuErr = skuError(sku);
    if (skuErr) errors.push(skuErr);
    else if (seen.has(sku)) errors.push(`Codice ${sku} ripetuto (riga ${seen.get(sku)}).`);
    else seen.set(sku, line);
    const whErr = warehouseMismatch(cell(r, index.warehouse), warehouse);
    if (whErr) errors.push(whErr);
    const existing = db.products.find((p) => p.sku === sku);
    const fresh = articles.find((a) => a.sku === sku && a.status === "nuovo");
    const unit: Unit | null = existing?.unit ?? fresh?.unit ?? null;
    if (!skuErr && !existing && !fresh) errors.push(`Codice ${sku} non è in anagrafica né tra i nuovi articoli senza errori.`);
    const qRaw = cell(r, index.quantity);
    const q = parseDecimal(qRaw);
    if (q === null) errors.push("Manca la quantità.");
    else if (Number.isNaN(q)) errors.push(numberMessage("Quantità", qRaw));
    else if (q < 0) errors.push("La quantità non può essere negativa.");
    else if (q === 0) row.status = "zero";
    else {
      row.quantity = q;
      if (unit) {
        const qErr = quantityError(q, unit);
        if (qErr) errors.push(qErr);
      }
    }
    if (existing && db.movements.some((m) => m.productId === existing.id && (m.toWarehouseId === warehouse.id || m.fromWarehouseId === warehouse.id))) {
      errors.push(`${warehouse.name} ha già movimenti per ${sku}: l'inventario iniziale non si ripete, usa una rettifica.`);
    }
    if (errors.length) row.status = "errore";
    return row;
  });
  return { rows, fileError: rows.length === 0 ? "Il file non contiene righe dopo l'intestazione." : null };
}

// ---------------------------------------------------------------------------
// Scrittura
// ---------------------------------------------------------------------------

export function importOperationKey(warehouseId: ID): string {
  return `import:inventario:${warehouseId}`;
}

export interface ImportArticle {
  sku: string;
  name: string;
  unit: Unit;
  minStock: number;
  unitCost: number;
  supplierId: ID | null;
  category: string;
  subcategory: string;
  location: string;
  sublocation: string;
}

export interface InitialInventoryInput {
  warehouseId: ID;
  operationKey: string;
  articles: ImportArticle[];
  lines: { sku: string; quantity: number }[];
}

export interface InitialInventoryResult {
  operationId: ID | null;
  number: string | null;
  duplicate: boolean;
  createdProducts: number;
}

/** Input dell'import dalle righe verificate. Errore se c'è anche una sola riga con errori. */
export function buildImportInput(warehouse: Warehouse, articles: ArticleRow[], inventory: InventoryRow[]): InitialInventoryInput {
  if ([...articles, ...inventory].some((r) => r.status === "errore")) throw new Error("Ci sono righe con errori: correggi il file.");
  return {
    warehouseId: warehouse.id,
    operationKey: importOperationKey(warehouse.id),
    articles: articles
      .filter((a) => a.status === "nuovo")
      .map((a) => ({
        sku: a.sku, name: a.name, unit: a.unit as Unit, minStock: a.minStock, unitCost: a.unitCost, supplierId: a.supplierId,
        category: a.category, subcategory: a.subcategory, location: a.location, sublocation: a.sublocation,
      })),
    lines: inventory.filter((l) => l.status === "ok").map((l) => ({ sku: l.sku, quantity: l.quantity })),
  };
}

/** Payload di `import_initial_inventory` (quantità come testo, come le altre RPC). */
export function importPayload(input: InitialInventoryInput): Record<string, unknown> {
  return {
    warehouse_id: input.warehouseId,
    operation_key: input.operationKey,
    articles: input.articles.map((a) => ({
      sku: a.sku, name: a.name, unit: a.unit, min_stock: a.minStock, unit_cost: a.unitCost, supplier_id: a.supplierId,
      category: a.category, subcategory: a.subcategory, location: a.location, sublocation: a.sublocation,
    })),
    lines: input.lines.map((l) => ({ sku: l.sku, quantity: String(l.quantity) })),
  };
}

/**
 * Inventario iniziale in un magazzino fisso: articoli nuovi (con categorie e ubicazioni mancanti) e una sola
 * operazione «carico» con una riga per articolo. Tutto o niente; stesse regole di `import_initial_inventory`.
 */
export const importInitialInventory: Action<InitialInventoryInput, InitialInventoryResult> = (db, input, ctx) =>
  guard<InitialInventoryResult>(() => {
    assertCan(ctx.user, "warehouses.manage");
    const w = db.warehouses.find((x) => x.id === input.warehouseId);
    if (!w) throw new DomainError("Magazzino non trovato.");
    if (!w.active) throw new DomainError(`${w.name} è chiuso: scegli un altro magazzino.`);
    if (!isPermanentWarehouse(w)) throw new DomainError(`L'inventario iniziale si carica solo in un magazzino fisso, non in ${w.name}.`);
    const key = importOperationKey(w.id);
    if (input.operationKey !== key) throw new DomainError("Chiave dell'import non valida.");
    const skus = input.lines.map((l) => l.sku);
    if (new Set(skus).size !== skus.length) throw new DomainError("Un codice compare due volte nel file inventario: unisci le righe.");

    const existingOp = db.stockOperations.find((o) => o.operationKey === key);
    if (existingOp) {
      const lines = db.movements.filter((m) => m.operationId === existingOp.id);
      const same = lines.length === input.lines.length
        && input.lines.every((l) => lines.some((m) => db.products.find((p) => p.id === m.productId)?.sku === l.sku && m.quantity === roundQty(l.quantity)));
      if (same) return ok(db, { operationId: existingOp.id, number: existingOp.number, duplicate: true as boolean, createdProducts: 0 }, { duplicate: true });
      throw new DomainError(`Inventario iniziale di ${w.name} già registrato (${existingOp.number}): per correggere usa una rettifica.`);
    }

    // Articoli nuovi, categorie e ubicazioni mancanti.
    let next: DemoDatabase = db;
    let created = 0;
    const ensureCategory = (parentId: ID | null, name: string): ID => {
      const found = findCategory(next, parentId, name);
      if (found) return found.id;
      const node: ProductCategoryNode = { id: ctx.newId(), parentId, name: name.trim(), active: true, createdAt: iso(ctx.now) };
      next = { ...next, productCategories: [...next.productCategories, node] };
      return node.id;
    };
    const ensureLocation = (parentId: ID | null, name: string): ID => {
      const found = next.locations.find((l) => l.warehouseId === w.id && (l.parentId ?? null) === parentId && sameText(l.name, name));
      if (found) return found.id;
      const loc: WarehouseLocation = { id: ctx.newId(), warehouseId: w.id, parentId, name: name.trim(), active: true, createdAt: iso(ctx.now) };
      next = { ...next, locations: [...next.locations, loc] };
      return loc.id;
    };
    for (const a of input.articles) {
      if (skuError(a.sku)) throw new DomainError(skuError(a.sku) as string);
      if (next.products.some((p) => p.sku === a.sku)) continue; // il codice è la chiave: nessuna modifica
      if (!a.name.trim()) throw new DomainError(`Articolo ${a.sku}: manca la descrizione.`);
      if (!UNIT[a.unit]) throw new DomainError(`Articolo ${a.sku}: unità non valida.`);
      if (a.subcategory && !a.category) throw new DomainError(`Articolo ${a.sku}: sottocategoria senza categoria.`);
      if (a.sublocation && !a.location) throw new DomainError(`Articolo ${a.sku}: sotto-ubicazione senza ubicazione.`);
      const categoryId = a.category ? ensureCategory(null, a.category) : null;
      const subcategoryId = categoryId && a.subcategory ? ensureCategory(categoryId, a.subcategory) : null;
      const product: Product = {
        id: ctx.newId(), sku: a.sku, name: a.name.trim(), category: "varie", categoryId, subcategoryId, description: "", unit: a.unit,
        minStock: a.minStock, unitCost: a.unitCost, supplierId: a.supplierId, location: "", active: true, createdAt: iso(ctx.now), updatedAt: iso(ctx.now),
      };
      next = { ...next, products: [...next.products, product] };
      created += 1;
      if (a.location) {
        let locId = ensureLocation(null, a.location);
        if (a.sublocation) locId = ensureLocation(locId, a.sublocation);
        next = { ...next, productLocations: [...next.productLocations, { productId: product.id, warehouseId: w.id, locationId: locId }] };
      }
    }

    if (input.lines.length === 0) {
      next = addAudit(next, ctx, { action: "magazzino.import", entityType: "warehouse", entityId: w.id, summary: `Import articoli in ${w.name}: ${created} nuovi` });
      return ok(next, { operationId: null, number: null, duplicate: false as boolean, createdProducts: created });
    }

    const lines = input.lines.map((l) => {
      const product = next.products.find((p) => p.sku === l.sku);
      if (!product) throw new DomainError(`Codice ${l.sku} non trovato in anagrafica.`);
      return { product, quantity: l.quantity };
    });
    const busy = lines.filter(({ product }) => db.movements.some((m) => m.productId === product.id && (m.toWarehouseId === w.id || m.fromWarehouseId === w.id)));
    if (busy.length) {
      throw new DomainError(`${w.name} ha già movimenti per ${busy.map((b) => b.product.sku).join(", ")}: l'inventario iniziale non si ripete, usa una rettifica.`);
    }

    const [numbered, number] = nextNumber(next, "operazioni", "MOV", ctx.now);
    const operationId = ctx.newId();
    const op: StockOperation = {
      id: operationId, number, kind: "carico", fromWarehouseId: null, toWarehouseId: w.id, siteId: null, supplierId: null, employeeId: null,
      plateSnapshot: null, note: INITIAL_INVENTORY_REF, reason: "", documentRef: INITIAL_INVENTORY_REF, userId: ctx.user.id,
      operationKey: key, occurredAt: iso(ctx.now), createdAt: iso(ctx.now), countId: null, adjustmentReason: null,
    };
    // Righe ordinate per articolo, numerate da 1: stesse chiavi del server.
    const sorted = [...lines].sort((a, b) => (a.product.id < b.product.id ? -1 : a.product.id > b.product.id ? 1 : 0));
    const drafts: MovementDraft[] = sorted.map(({ product, quantity }, i) => ({
      productId: product.id, quantity, type: "carico_iniziale", toWarehouseId: w.id, fromWarehouseId: null, siteId: null, supplierId: null,
      reason: `Inventario iniziale ${number}`, documentRef: number, sourceType: "operazione", sourceId: operationId, operationId,
      operationKey: `${key}:line:${i + 1}`, occurredAt: op.occurredAt,
    }));
    const res = applyMovements(numbered, drafts, ctx);
    if (!res.ok) return res;
    next = { ...res.db, stockOperations: [...res.db.stockOperations, op] };
    next = addAudit(next, ctx, {
      action: "magazzino.import", entityType: "stock_operation", entityId: operationId,
      summary: `Inventario iniziale ${number} in ${w.name}: ${lines.length} articoli, ${created} nuovi in anagrafica`,
    });
    return ok(next, { operationId, number, duplicate: false as boolean, createdProducts: created });
  });

/** Righe dei modelli CSV scaricabili (dati di esempio inventati). */
export const ARTICLE_TEMPLATE_ROWS: string[][] = [
  ["ESE-001", "Valvola a sfera 1/2\" (esempio)", "COMPONENTI", "VALVOLE", "PZ", "5", "4,50", "", "", "Scaffale A", "Ripiano 1"],
  ["ESE-002", "Tubo flessibile (esempio)", "COMPONENTI", "TUBI", "MT", "20", "1,20", "", "", "Scaffale A", ""],
  ["ESE-003", "Articolo senza categoria (esempio)", "", "", "PZ", "0", "", "", "", "", ""],
];
export const INVENTORY_TEMPLATE_ROWS: string[][] = [
  ["ESE-001", "", "12"],
  ["ESE-002", "", "37,5"],
];
