import type { DemoDatabase, ID, Product, ProductCategoryNode } from "@/types/domain";
import { productCategorySchema, renameCategorySchema, type ProductCategoryInput, type RenameInput, type SetActiveInput } from "@/lib/validation/schemas";
import { type Action, DomainError, addAudit, assertCan, findOrThrow, guard, iso, ok, replaceById } from "@/lib/domain/core";
import { parseInput } from "@/lib/domain/parse";

/**
 * Categorie degli articoli a due livelli (categoria › sottocategoria), come nell'anagrafica dell'ERP.
 * Stesse regole del server (0014): nome unico allo stesso livello senza distinguere maiuscole e minuscole,
 * conservato com'è scritto; al massimo due livelli.
 */

export const sameCategoryName = (a: string, b: string) => a.trim().toLocaleLowerCase("it-IT") === b.trim().toLocaleLowerCase("it-IT");

const byName = (a: ProductCategoryNode, b: ProductCategoryNode) => a.name.localeCompare(b.name, "it");

/** Categorie principali attive, in ordine alfabetico. */
export function mainCategories(db: Pick<DemoDatabase, "productCategories">): ProductCategoryNode[] {
  return db.productCategories.filter((c) => !c.parentId && c.active).sort(byName);
}

/** Sottocategorie attive di una categoria (nessuna se la categoria è vuota). */
export function subcategoriesOf(db: Pick<DemoDatabase, "productCategories">, categoryId: ID | null | undefined): ProductCategoryNode[] {
  if (!categoryId) return [];
  return db.productCategories.filter((c) => c.parentId === categoryId && c.active).sort(byName);
}

/** Nomi di categoria e sottocategoria di un articolo (stringa vuota se mancano). */
export function categoryLabels(
  db: Pick<DemoDatabase, "productCategories">,
  product: Pick<Product, "categoryId" | "subcategoryId">,
): { category: string; subcategory: string } {
  const find = (id: ID | null) => (id ? db.productCategories.find((c) => c.id === id)?.name ?? "" : "");
  return { category: find(product.categoryId), subcategory: find(product.subcategoryId) };
}

/** «COMPONENTI › VALVOLE», «COMPONENTI» oppure stringa vuota. */
export function categoryPath(db: Pick<DemoDatabase, "productCategories">, product: Pick<Product, "categoryId" | "subcategoryId">): string {
  const { category, subcategory } = categoryLabels(db, product);
  return [category, subcategory].filter(Boolean).join(" › ");
}

/** La categoria è principale e la sottocategoria (se c'è) appartiene proprio a quella categoria. */
export function assertClassification(db: Pick<DemoDatabase, "productCategories">, categoryId: ID | null, subcategoryId: ID | null): void {
  if (categoryId) {
    const c = db.productCategories.find((x) => x.id === categoryId);
    if (!c || c.parentId) throw new DomainError("Categoria non valida: scegline una dall'elenco.");
  }
  if (subcategoryId) {
    if (!categoryId) throw new DomainError("Scegli prima la categoria, poi la sottocategoria.");
    const s = db.productCategories.find((x) => x.id === subcategoryId);
    if (!s || s.parentId !== categoryId) throw new DomainError("La sottocategoria non appartiene alla categoria scelta.");
  }
}

/** Categoria con lo stesso nome allo stesso livello, se esiste. */
export function findCategory(db: Pick<DemoDatabase, "productCategories">, parentId: ID | null, name: string): ProductCategoryNode | undefined {
  return db.productCategories.find((c) => (c.parentId ?? null) === (parentId ?? null) && sameCategoryName(c.name, name));
}

/**
 * Crea una categoria (parentId vuoto) o una sottocategoria. Idempotente come `create_product_category`:
 * con lo stesso nome allo stesso livello restituisce la categoria esistente.
 */
export const createProductCategory: Action<ProductCategoryInput, ID> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const v = parseInput(productCategorySchema, input);
    const name = v.name.trim();
    if (v.parentId) {
      const parent = db.productCategories.find((c) => c.id === v.parentId);
      if (!parent) throw new DomainError("Categoria superiore non trovata.");
      if (parent.parentId) throw new DomainError("Al massimo due livelli: categoria › sottocategoria.");
    }
    const existing = findCategory(db, v.parentId, name);
    if (existing) return ok(db, existing.id, { duplicate: true });
    const node: ProductCategoryNode = { id: ctx.newId(), parentId: v.parentId, name, active: true, createdAt: iso(ctx.now) };
    let next: DemoDatabase = { ...db, productCategories: [...db.productCategories, node] };
    next = addAudit(next, ctx, {
      action: "categoria.creata",
      entityType: "product_category",
      entityId: node.id,
      summary: v.parentId ? `Creata la sottocategoria ${name}` : `Creata la categoria ${name}`,
    });
    return ok(next, node.id);
  });

/** Sottocategorie attive di una categoria: si disattivano con lei (la finestra di conferma le elenca). */
export function activeSubcategories(db: Pick<DemoDatabase, "productCategories">, id: ID): ProductCategoryNode[] {
  return db.productCategories.filter((c) => c.parentId === id && c.active).sort(byName);
}

/** 0019: rinomina una categoria o sottocategoria attiva; nome unico allo stesso livello. Gli articoli la seguono. */
export const renameProductCategory: Action<RenameInput, { changed: boolean }> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const v = parseInput(renameCategorySchema, input);
    const node = findOrThrow(db.productCategories, v.id, "Categoria");
    if (!node.active) throw new DomainError(`La categoria «${node.name}» è disattivata: riattivala prima di rinominarla.`);
    const name = v.name.trim();
    if (node.name === name) return ok(db, { changed: false as boolean });
    const sibling = db.productCategories.find((c) => c.id !== node.id && (c.parentId ?? null) === (node.parentId ?? null) && sameCategoryName(c.name, name));
    if (sibling) throw new DomainError(`Esiste già «${sibling.name}» allo stesso livello.`);
    let next: DemoDatabase = { ...db, productCategories: replaceById(db.productCategories, { ...node, name }) };
    next = addAudit(next, ctx, { action: "categoria.rinominata", entityType: "product_category", entityId: node.id, summary: `Categoria «${node.name}» → «${name}»` });
    return ok(next, { changed: true as boolean });
  });

/**
 * 0019: disattiva o riattiva una categoria. Non si cancella mai: gli articoli già classificati la conservano e
 * la mostrano; non si propone più per i nuovi. Disattivare una categoria disattiva le sottocategorie attive;
 * riattivarla non le riattiva; una sottocategoria si riattiva solo con la categoria attiva.
 */
export const setProductCategoryActive: Action<SetActiveInput, { changed: boolean; children: string[] }> = (db, { id, active }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "inventory.manage");
    const node = findOrThrow(db.productCategories, id, "Categoria");
    if (node.active === active) return ok(db, { changed: false as boolean, children: [] as string[] });
    if (active) {
      const parent = node.parentId ? db.productCategories.find((c) => c.id === node.parentId) : undefined;
      if (parent && !parent.active) throw new DomainError(`La categoria superiore «${parent.name}» è disattivata: riattivala prima.`);
      let next: DemoDatabase = { ...db, productCategories: replaceById(db.productCategories, { ...node, active: true }) };
      next = addAudit(next, ctx, { action: "categoria.riattivata", entityType: "product_category", entityId: node.id, summary: `Riattivata la categoria «${node.name}»` });
      return ok(next, { changed: true as boolean, children: [] as string[] });
    }
    const children = activeSubcategories(db, node.id);
    const off = new Set([node.id, ...children.map((c) => c.id)]);
    let next: DemoDatabase = { ...db, productCategories: db.productCategories.map((c) => (off.has(c.id) ? { ...c, active: false } : c)) };
    const names = children.map((c) => c.name);
    next = addAudit(next, ctx, {
      action: "categoria.disattivata",
      entityType: "product_category",
      entityId: node.id,
      summary: `Disattivata la categoria «${node.name}»${names.length ? ` (e ${names.length} sottocategorie: ${names.join(", ")})` : ""}`,
    });
    return ok(next, { changed: true as boolean, children: names });
  });
