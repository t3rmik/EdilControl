"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowRight, PackageMinus, Printer, Truck, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { NotFoundState } from "@/components/shared/misc";
import { useCurrentUser, useDb, usePermission } from "@/store/hooks";
import { defaultWarehouse, stockIndexOf, warehouseNameAt } from "@/lib/domain/inventory";
import { employeeName, userName } from "@/lib/domain/core";
import { canCountWarehouse, residualLines, returnPlan, visibleTemporaryWarehouses } from "@/features/inventory/temporary";
import { ADJUSTMENT_REASON, WAREHOUSE_CLOSED, WAREHOUSE_KIND, operationLabel } from "@/config/labels";
import { formatDateTime, formatQty } from "@/lib/utils/format";
import type { StockOperationInput } from "@/lib/validation/schemas";
import type { ID, StockCount, StockMovement, StockOperation } from "@/types/domain";
import { OperationDialog } from "../operation-dialog";
import { TopUpDialog } from "./top-up-dialog";
import { CountDialog } from "./count-dialog";
import { CloseWarehouseDialog, ResponsibleDialog } from "./manage-dialogs";
import { operationPreset } from "./presets";

type HistoryItem =
  | { type: "op"; at: string; op: StockOperation; lines: StockMovement[] }
  | { type: "mv"; at: string; mv: StockMovement }
  | { type: "count"; at: string; count: StockCount }
  | { type: "resp"; at: string; summary: string; by: string };

const PRINTABLE = new Set(["affidamento", "rientro"]);

/**
 * Scheda di un furgone, squadra o magazzino di cantiere: responsabile, giacenza attuale, azioni consentite
 * (affida, rabbocca, rientro, consumo, conta, cambio responsabile, chiusura) e storico. Se il magazzino non è
 * visibile all'utente la scheda dice solo che non è disponibile.
 */
export function TemporaryWarehouseDetail({ id }: { id: ID }) {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const manage = can("warehouses.manage");
  const [returnPreset, setReturnPreset] = useState<StockOperationInput | null>(null);

  const index = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);
  const warehouse = useMemo(() => visibleTemporaryWarehouses(db, user, true).find((w) => w.id === id) ?? null, [db, user, id]);
  const residuals = useMemo(() => (warehouse ? residualLines(db, index, warehouse.id) : []), [db, index, warehouse]);

  const history = useMemo<HistoryItem[]>(() => {
    if (!warehouse) return [];
    const touches = (x: { fromWarehouseId: ID | null; toWarehouseId: ID | null }) => x.fromWarehouseId === warehouse.id || x.toWarehouseId === warehouse.id;
    const items: HistoryItem[] = [];
    const opIds = new Set<ID>();
    for (const op of db.stockOperations) {
      if (!touches(op)) continue;
      opIds.add(op.id);
      items.push({ type: "op", at: op.occurredAt, op, lines: db.movements.filter((m) => m.operationId === op.id) });
    }
    for (const m of db.movements) if (touches(m) && !(m.operationId && opIds.has(m.operationId))) items.push({ type: "mv", at: m.occurredAt, mv: m });
    for (const c of db.stockCounts) if (c.warehouseId === warehouse.id) items.push({ type: "count", at: c.occurredAt, count: c });
    if (manage) {
      for (const a of db.auditLogs) {
        if (a.entityId === warehouse.id && a.action === "magazzino.responsabile") items.push({ type: "resp", at: a.at, summary: a.summary, by: userName(db, a.userId) });
      }
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  }, [db, warehouse, manage]);

  if (!warehouse) return <NotFoundState what="magazzino" backHref="/magazzino/furgoni" backLabel="Furgoni e squadre" />;

  const w = warehouse;
  const active = w.active;
  const site = w.siteId ? db.sites.find((s) => s.id === w.siteId) : null;
  const productOf = (pid: ID) => db.products.find((p) => p.id === pid);
  // Nome del magazzino alla data dell'operazione (storico delle rinomine, 0019), non quello di oggi.
  const whName = (wid: ID | null, at: string) => (wid ? (warehouseNameAt(db, wid, at) ?? "Magazzino") : "—");
  const openReturnAll = () =>
    setReturnPreset(operationPreset({ kind: "rientro", fromWarehouseId: w.id, toWarehouseId: defaultWarehouse(db)?.id ?? null, lines: returnPlan(residuals).lines }));

  const actions = active ? (
    <>
      {can("stock.affidamento") && (
        <OperationDialog
          title={`Affida a ${w.name}`}
          preset={{ values: operationPreset({ kind: "affidamento", fromWarehouseId: defaultWarehouse(db)?.id ?? null, toWarehouseId: w.id }) }}
          trigger={<Button><Truck /> Affida</Button>}
        />
      )}
      {can("stock.affidamento") && <TopUpDialog warehouse={w} index={index} />}
      {can("stock.rientro") && residuals.some((r) => r.quantity > 0) && (
        <Button variant="outline" onClick={openReturnAll}><Undo2 /> Rientro</Button>
      )}
      {can("stock.consumo") && residuals.some((r) => r.quantity > 0) && (
        <OperationDialog
          title="Registra consumo"
          preset={{ values: operationPreset({ kind: "consumo", fromWarehouseId: w.id, siteId: w.siteId }) }}
          trigger={<Button variant="outline"><PackageMinus /> Consumo</Button>}
        />
      )}
      {canCountWarehouse(user, w) && <CountDialog warehouse={w} index={index} />}
      {manage && <ResponsibleDialog warehouse={w} />}
      {manage && <CloseWarehouseDialog warehouse={w} index={index} onReturnAll={openReturnAll} />}
    </>
  ) : undefined;

  return (
    <>
      <PageHeader
        title={w.name}
        back={{ href: "/magazzino/furgoni", label: "Furgoni e squadre" }}
        meta={
          <span className="flex flex-wrap items-center gap-1.5">
            <StatusBadge def={WAREHOUSE_KIND[w.kind]} />
            {!active && <StatusBadge def={WAREHOUSE_CLOSED} />}
            {w.plate && <span className="rounded border px-1.5 font-mono text-xs tracking-wide">{w.plate}</span>}
            <span className="font-mono text-xs text-muted-foreground">{w.code}</span>
          </span>
        }
        description={
          <>
            Responsabile: <strong className="text-foreground">{employeeName(db, w.responsibleEmployeeId)}</strong>
            {site && <> · Cantiere: {site.name}</>}
            {!active && w.closedAt && <> · Chiuso il {formatDateTime(w.closedAt)}</>}
          </>
        }
        actions={actions}
      />

      {returnPreset && (
        <OperationDialog
          title={`Rientro da ${w.name}`}
          preset={{ values: returnPreset }}
          open
          onOpenChange={(o) => {
            if (!o) setReturnPreset(null);
          }}
        />
      )}

      <div className="space-y-4 md:space-y-6">
        <SectionCard title="Giacenza attuale" description={residuals.length ? `${residuals.length} ${residuals.length === 1 ? "articolo" : "articoli"} a carico del responsabile` : undefined}>
          {residuals.length === 0 ? (
            <EmptyState compact title="Vuoto" description={active && can("stock.affidamento") ? "Affida del materiale con «Affida» o «Rabbocca»." : undefined} />
          ) : (
            <ul className="divide-y divide-border" aria-label="Giacenza">
              {residuals.map((r) => {
                const p = productOf(r.productId);
                return (
                  <li key={r.productId} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                    <span className="min-w-0 break-words">
                      <span className="font-medium">{p?.name ?? "Articolo"}</span>
                      {p && <span className="ml-1.5 font-mono text-xs text-muted-foreground">{p.sku}</span>}
                    </span>
                    <span className="tabular shrink-0 font-semibold text-navy">{p ? formatQty(r.quantity, p.unit) : r.quantity}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>

        <SectionCard title="Storico" description="Affidamenti, rientri, consumi, conte e rettifiche: nessun passaggio si cancella.">
          {history.length === 0 ? (
            <EmptyState compact title="Nessun movimento" />
          ) : (
            <ul className="divide-y divide-border" aria-label="Storico">
              {history.map((h) => {
                if (h.type === "op") {
                  const { op } = h;
                  const label = op.adjustmentReason ? `Conta · ${ADJUSTMENT_REASON[op.adjustmentReason].label}` : operationLabel(op);
                  return (
                    <li key={`op-${op.id}`} className="py-2.5">
                      <details>
                        <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <span className="font-semibold text-navy">{label}</span>
                          <span className="font-mono text-xs">{op.number}</span>
                          <span className="text-muted-foreground">{formatDateTime(op.occurredAt)}</span>
                          <span className="flex min-w-0 flex-wrap items-center gap-1 text-muted-foreground-strong">
                            {whName(op.fromWarehouseId, op.occurredAt)}<ArrowRight className="size-3" aria-label="verso" />{op.toWarehouseId ? whName(op.toWarehouseId, op.occurredAt) : op.siteId ? (db.sites.find((s) => s.id === op.siteId)?.name ?? "Cantiere") : "—"}
                          </span>
                          <span className="text-muted-foreground">· {h.lines.length} {h.lines.length === 1 ? "riga" : "righe"} · {userName(db, op.userId)}</span>
                        </summary>
                        <ul className="mt-2 space-y-1 pl-3 text-sm">
                          {h.lines.map((m) => {
                            const p = productOf(m.productId);
                            const out = m.fromWarehouseId === w.id;
                            return (
                              <li key={m.id} className="flex justify-between gap-3">
                                <span className="min-w-0 break-words">{p?.name ?? "Articolo"}</span>
                                <span className={out ? "tabular shrink-0 text-danger" : "tabular shrink-0 text-success"}>{out ? "−" : "+"}{p ? formatQty(m.quantity, p.unit) : m.quantity}</span>
                              </li>
                            );
                          })}
                        </ul>
                        {PRINTABLE.has(op.kind) && (
                          <Button asChild variant="ghost" size="sm" className="mt-1">
                            <Link href={`/magazzino/operazioni/${op.id}/stampa`}><Printer /> Stampa foglio</Link>
                          </Button>
                        )}
                      </details>
                    </li>
                  );
                }
                if (h.type === "mv") {
                  const p = productOf(h.mv.productId);
                  const out = h.mv.fromWarehouseId === w.id;
                  return (
                    <li key={`mv-${h.mv.id}`} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2.5 text-sm">
                      <span className="min-w-0 break-words">
                        <span className="font-medium">{p?.name ?? "Articolo"}</span> <span className="text-muted-foreground">· {formatDateTime(h.at)} · {h.mv.reason}</span>
                      </span>
                      <span className={out ? "tabular text-danger" : "tabular text-success"}>{out ? "−" : "+"}{p ? formatQty(h.mv.quantity, p.unit) : h.mv.quantity}</span>
                    </li>
                  );
                }
                if (h.type === "count") {
                  const diffs = h.count.lines.filter((l) => l.counted !== l.expected).length;
                  return (
                    <li key={`ct-${h.count.id}`} className="py-2.5 text-sm">
                      <span className="font-semibold text-navy">Conta di fine giornata</span> <span className="font-mono text-xs">{h.count.number}</span>{" "}
                      <span className="text-muted-foreground">
                        · {formatDateTime(h.at)} · {h.count.lines.length} articoli · {diffs === 0 ? "nessuna differenza" : `${diffs} ${diffs === 1 ? "differenza" : "differenze"}`} · {userName(db, h.count.userId)}
                      </span>
                    </li>
                  );
                }
                return (
                  <li key={`rs-${h.at}`} className="py-2.5 text-sm">
                    <span className="font-semibold text-navy">Cambio responsabile</span> <span className="text-muted-foreground">· {formatDateTime(h.at)} · {h.summary} · {h.by}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </SectionCard>
      </div>
    </>
  );
}
