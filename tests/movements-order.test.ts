import { describe, expect, it } from "vitest";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { compareMovementGroups } from "@/lib/domain/inventory";
import { assignAndConsume } from "@/features/inventory/operations";
import type { AssignConsumeInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";

const NOW = new Date("2026-12-03T10:00:00");

describe("Elenco Movimenti: ordine a parità di istante", () => {
  it("«Affida e consuma»: stesso istante, l'affidamento sta sopra il consumo, anche con l'input rovesciato", () => {
    const db0 = createDemoDatabase(NOW);
    const user = db0.users.find((u) => u.id === USER.admin)!;
    const v: AssignConsumeInput = { fromWarehouseId: WH.central, toWarehouseId: null, siteId: SITE.villa, employeeId: EMP.giuseppe, reason: "Preso al volo", note: "", documentRef: "", lines: [{ productId: p(1), quantity: 2 }] };
    let n = 0;
    const res = assignAndConsume(db0, { values: v, operationKey: "ord-1" }, { user, now: NOW, newId: () => `ord-${++n}` });
    if (!res.ok) throw new Error(res.error);
    const ops = res.db.stockOperations;
    const aff = ops.find((o) => o.kind === "affidamento" && o.operationKey.startsWith("affcons:ord-1"))!;
    const con = ops.find((o) => o.kind === "consumo" && o.operationKey.startsWith("affcons:ord-1"))!;
    expect(aff.occurredAt).toBe(con.occurredAt);
    expect(aff.number.localeCompare(con.number, "it", { numeric: true })).toBeLessThan(0);

    const group = (o: (typeof ops)[number]) => ({ key: o.id, operation: o, occurredAt: o.occurredAt });
    // Un'operazione più recente (in cima) e una più vecchia (in fondo), con le due coppie in ordine qualsiasi.
    const newer = { ...aff, id: "n", number: "MOV-2026-900", occurredAt: "2026-12-04T10:00:00.000Z" };
    const older = { ...aff, id: "o", number: "MOV-2026-001", occurredAt: "2026-12-01T10:00:00.000Z" };
    for (const input of [[group(aff), group(con)], [group(con), group(aff)]]) {
      const sorted = [group(older), ...input, group(newer)].sort(compareMovementGroups).map((g) => g.key);
      expect(sorted).toEqual(["n", aff.id, con.id, "o"]);
    }
  });

  it("numeri a più cifre in ordine numerico; movimenti sciolti dopo le operazioni a parità", () => {
    const at = "2026-12-03T10:00:00.000Z";
    const op = (n: string) => ({ key: n, operation: { number: n }, occurredAt: at });
    const loose = { key: "mv", operation: null, occurredAt: at };
    const sorted = [loose, op("MOV-2026-100"), op("MOV-2026-020")].sort(compareMovementGroups).map((g) => g.key);
    expect(sorted).toEqual(["MOV-2026-020", "MOV-2026-100", "mv"]);
  });
});
