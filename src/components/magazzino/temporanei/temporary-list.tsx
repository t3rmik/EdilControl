"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronRight, Search, Truck } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { useCurrentUser, useDb, usePermission } from "@/store/hooks";
import { stockIndexOf } from "@/lib/domain/inventory";
import { temporaryWarehouseRows, visibleTemporaryWarehouses } from "@/features/inventory/temporary";
import { WAREHOUSE_CLOSED, WAREHOUSE_KIND } from "@/config/labels";
import { formatDateTime } from "@/lib/utils/format";
import { useMovementView } from "../movement-helpers";
import { NewTemporaryDialog } from "./new-temporary-dialog";
import { AssignConsumeDialog } from "./assign-consume-dialog";
import { ShortageSummary } from "./shortage-summary";

const ALL = "tutti";

/**
 * «Furgoni e squadre»: i magazzini temporanei visibili all'utente (titolare tutti; capocantiere quelli dei suoi
 * cantieri o di cui è responsabile; operaio solo i suoi) con responsabile, cantiere, articoli e ultimo movimento.
 * Un magazzino non visibile semplicemente non compare.
 */
export function TemporaryWarehousesPage() {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const view = useMovementView();
  const manage = can("warehouses.manage");
  const [responsible, setResponsible] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [showClosed, setShowClosed] = useState(false);

  const index = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);
  const warehouses = useMemo(() => visibleTemporaryWarehouses(db, user, manage && showClosed), [db, user, manage, showClosed]);
  const rows = useMemo(() => temporaryWarehouseRows(db, warehouses, index, view.movements), [db, warehouses, index, view.movements]);

  const responsibles = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rows) if (r.warehouse.responsibleEmployeeId) map.set(r.warehouse.responsibleEmployeeId, r.responsible);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "it"));
  }, [rows]);

  const q = query.trim().toLocaleLowerCase("it-IT");
  const filtered = rows.filter(
    (r) =>
      (responsible === ALL || r.warehouse.responsibleEmployeeId === responsible) &&
      (!q || [r.warehouse.name, r.warehouse.code, r.warehouse.plate ?? "", r.responsible, r.siteName ?? ""].some((t) => t.toLocaleLowerCase("it-IT").includes(q))),
  );

  return (
    <>
      <PageHeader
        title="Furgoni e squadre"
        back={can("inventory.view") ? { href: "/magazzino", label: "Magazzino" } : undefined}
        description={
          manage
            ? "Materiale affidato a furgoni, squadre e magazzini di cantiere. Ogni passaggio resta nei movimenti: chi, cosa, quanto, da dove, verso dove e quando."
            : "Il materiale affidato a te o ai tuoi cantieri: giacenza attuale e storico."
        }
        actions={manage ? <div className="flex flex-wrap gap-2"><AssignConsumeDialog /><NewTemporaryDialog /></div> : undefined}
      />

      <div className="space-y-4 md:space-y-6">
        <SectionCard contentClassName="space-y-3">
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-end">
            <div className="relative min-w-0">
              <Label htmlFor="tw-search" className="sr-only">Cerca</Label>
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input id="tw-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Cerca nome, targa, cantiere…" className="pl-9" />
            </div>
            <div className="min-w-0">
              <Label htmlFor="tw-resp" className="sr-only">Responsabile</Label>
              <Select value={responsible} onValueChange={setResponsible}>
                <SelectTrigger id="tw-resp" className="w-full" aria-label="Filtra per responsabile"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>Tutti i responsabili</SelectItem>
                  {responsibles.map(([id, name]) => <SelectItem key={id} value={id}>{name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {manage && (
            <div className="flex items-center gap-2">
              <Switch id="tw-closed" checked={showClosed} onCheckedChange={setShowClosed} />
              <Label htmlFor="tw-closed" className="text-sm font-normal">Mostra anche quelli chiusi</Label>
            </div>
          )}
        </SectionCard>

        {filtered.length === 0 ? (
          <EmptyState
            icon={Truck}
            title={rows.length === 0 ? "Nessun furgone, squadra o magazzino di cantiere" : "Nessun risultato con questi filtri"}
            description={rows.length === 0 ? (manage ? "Crea un furgone o una squadra con «Nuovo». Il magazzino di un cantiere si crea anche da solo al primo affidamento." : "Non hai materiale affidato.") : undefined}
          />
        ) : (
          <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label="Magazzini temporanei">
            {filtered.map((r) => {
              const w = r.warehouse;
              return (
                <li key={w.id} className="min-w-0">
                  <Link
                    href={`/magazzino/furgoni/${w.id}`}
                    className="flex h-full min-w-0 items-start gap-3 rounded-lg border bg-card p-4 shadow-xs outline-none hover:border-navy/30 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1 space-y-1.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <StatusBadge def={WAREHOUSE_KIND[w.kind]} />
                        {!w.active && <StatusBadge def={WAREHOUSE_CLOSED} />}
                        {w.plate && <span className="rounded border px-1.5 font-mono text-xs tracking-wide">{w.plate}</span>}
                      </span>
                      <span className="block text-sm leading-5 font-semibold break-words text-navy">{w.name}</span>
                      <span className="block text-sm text-muted-foreground-strong">Responsabile: <span className="font-medium text-foreground">{r.responsible}</span></span>
                      {r.siteName && <span className="block text-sm text-muted-foreground-strong break-words">Cantiere: {r.siteName}</span>}
                      <span className="block text-xs text-muted-foreground">
                        {r.articles === 0 ? "Vuoto" : `${r.articles} ${r.articles === 1 ? "articolo" : "articoli"}`}
                        {" · "}
                        {r.lastMovementAt ? `ultimo movimento ${formatDateTime(r.lastMovementAt)}` : "nessun movimento"}
                      </span>
                    </span>
                    <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}

        {manage && <ShortageSummary />}
      </div>
    </>
  );
}
