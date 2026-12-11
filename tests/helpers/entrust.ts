import type { DemoDatabase, ID } from "@/types/domain";
import type { Action, ActionResult } from "@/lib/domain/core";
import { registerStockOperation } from "@/features/inventory/operations";
import { USER, WH } from "@/lib/seed/ids";

let n = 0;

/**
 * Pacchetto 7: il materiale si consuma solo dopo un affidamento. Affida al magazzino del cantiere (creato se manca,
 * responsabile il capocantiere) dal Magazzino Centrale e restituisce l'id del magazzino del cantiere.
 */
export function entrustToSite(
  h: { db: DemoDatabase; run<I, T>(action: Action<I, T>, input: I, userId?: string): ActionResult<T> },
  siteId: ID,
  productId: ID,
  quantity: number,
): ID {
  const res = h.run(
    registerStockOperation,
    {
      values: { kind: "affidamento", fromWarehouseId: WH.central, toWarehouseId: null, siteId, supplierId: null, employeeId: null, adjustment: null, note: "", reason: "Affidamento di prova", documentRef: "", lines: [{ productId, quantity }] },
      operationKey: `affida-test-${++n}`,
    },
    USER.admin,
  );
  if (!res.ok) throw new Error(`Affidamento di prova non riuscito: ${res.error}`);
  return h.db.warehouses.find((w) => w.kind === "cantiere" && w.active && w.siteId === siteId)!.id;
}
