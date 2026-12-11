"use client";

import { compareMovementGroups } from "@/lib/domain/inventory";
import { PendingOperations } from "@/components/outbox/pending-operations";
import { useMemo, useState } from "react";
import Link from "next/link";
import { ChevronDown, Download, Info, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ALL, FilterBar, FilterSelect, SearchInput } from "@/components/shared/filters";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { Mono } from "@/components/shared/misc";
import { useDb, useVisibleSiteIds } from "@/store/hooks";
import { MOVEMENT_TYPE, STOCK_OPERATION_KIND, UNIT, operationLabel } from "@/config/labels";
import { PERIODS, inPeriod, todayISO, type PeriodKey } from "@/lib/utils/dates";
import { formatDateTime } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import { downloadCsv } from "@/lib/utils/csv";
import { SignedQty, movementDirection, useMovementView } from "./movement-helpers";
import { replaceQuery, useQueryParam, useQueryText } from "./use-query-state";
import type { MovementType, StockMovement, StockOperation } from "@/types/domain";

const DEFAULT_PERIOD = "90g";

const SOURCE_LABEL: Record<StockMovement["sourceType"], string> = {
  seed: "Dati iniziali",
  manuale: "Registrazione di magazzino",
  rapportino: "Rapportino",
  consumo: "Consumo registrato",
  richiesta: "Consegna di una richiesta",
  ordine: "Ricevimento di un ordine",
  operazione: "Operazione di magazzino",
};

/** Righe del registro raggruppate per operazione (MOV-…); i movimenti senza operazione restano da soli. */
interface MovementGroup {
  key: string;
  operation: StockOperation | null;
  movements: StockMovement[];
  occurredAt: string;
}

const PAGE = 25;

/**
 * Registro movimenti raggruppato per operazione, con filtri nell'URL (`cerca`, `periodo`, `tipo`, `articolo`, `magazzino`, `cantiere`) ed
 * esportazione CSV. Il capocantiere vede i movimenti interni del magazzino e quelli dei propri cantieri: i movimenti
 * degli altri cantieri non entrano né nell'elenco né nei filtri, nei conteggi o nel CSV.
 */
export function MovementsTab() {
  const db = useDb();
  const visible = useVisibleSiteIds();
  const view = useMovementView();
  const [q, setQ] = useQueryText("cerca");
  const [type, setType] = useQueryParam("tipo", ALL);
  const [product, setProduct] = useQueryParam("articolo", ALL);
  const [warehouse, setWarehouse] = useQueryParam("magazzino", ALL);
  const [site, setSite] = useQueryParam("cantiere", ALL);
  const [period, setPeriod] = useQueryParam("periodo", DEFAULT_PERIOD);

  const productOf = (m: StockMovement) => db.products.find((p) => p.id === m.productId);
  const needle = q.trim().toLowerCase();
  const rows = view.movements.filter((m) => {
    if (type !== ALL && m.type !== type) return false;
    if (product !== ALL && m.productId !== product) return false;
    if (warehouse !== ALL && m.fromWarehouseId !== warehouse && m.toWarehouseId !== warehouse) return false;
    if (site !== ALL && m.siteId !== site) return false;
    if (period !== ALL && !inPeriod(m.occurredAt, period as PeriodKey)) return false;
    if (needle) {
      const p = productOf(m);
      const details = view.detailHidden(m) ? "" : `${m.reason} ${m.documentRef}`;
      const hay = `${p?.sku ?? ""} ${p?.name ?? ""} ${details}`.toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });

  const opById = new Map(db.stockOperations.map((o) => [o.id, o]));
  // Un'operazione compare se almeno una sua riga passa i filtri; si mostrano le righe che li passano.
  const groups = (() => {
    const byKey = new Map<string, MovementGroup>();
    for (const m of rows) {
      const op = m.operationId ? opById.get(m.operationId) ?? null : null;
      const key = op ? `op:${op.id}` : `mv:${m.id}`;
      const g = byKey.get(key);
      if (g) {
        g.movements.push(m);
        if (m.occurredAt > g.occurredAt) g.occurredAt = m.occurredAt;
      } else byKey.set(key, { key, operation: op, movements: [m], occurredAt: op?.occurredAt ?? m.occurredAt });
    }
    return [...byKey.values()].sort(compareMovementGroups);
  })();
  const exportCsv = () => {
    const headers = ["Data", "Operazione", "Tipo", "Verso", "Codice", "Articolo", "Quantità", "Unità", "Da magazzino", "A magazzino", "Cantiere"];
    if (view.showSupplier) headers.push("Fornitore");
    headers.push("Causale", "Documento", "Registrato da", "Origine");
    downloadCsv(
      `movimenti-magazzino-${todayISO()}.csv`,
      headers,
      [...rows]
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
        .map((m) => {
          const p = productOf(m);
          const hidden = view.detailHidden(m);
          return [
            formatDateTime(m.occurredAt),
            m.operationId ? opById.get(m.operationId)?.number ?? "" : "",
            MOVEMENT_TYPE[m.type].label,
            movementDirection(m),
            p?.sku ?? "",
            p?.name ?? "",
            m.quantity,
            p ? UNIT[p.unit].short : "",
            db.warehouses.find((w) => w.id === m.fromWarehouseId)?.name ?? "",
            db.warehouses.find((w) => w.id === m.toWarehouseId)?.name ?? "",
            m.siteId ? db.sites.find((s) => s.id === m.siteId)?.name ?? "" : "",
            ...(view.showSupplier ? [db.suppliers.find((s) => s.id === m.supplierId)?.name ?? ""] : []),
            hidden ? "" : m.reason,
            hidden ? "" : m.documentRef,
            view.author(m),
            SOURCE_LABEL[m.sourceType],
          ];
        }),
    );
  };

  const [shown, setShown] = useState(PAGE);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Opzioni dei filtri: solo ciò che compare nei movimenti visibili all'utente.
  const productOptions = useMemo(
    () =>
      [...new Set(view.movements.map((m) => m.productId))]
        .map((id) => db.products.find((p) => p.id === id))
        .filter((p): p is NonNullable<typeof p> => Boolean(p))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((p) => ({ value: p.id, label: `${p.name} (${p.sku})` })),
    [view.movements, db.products],
  );
  const siteOptions = [...new Set(view.movements.map((m) => m.siteId).filter((id): id is string => Boolean(id)))].map((id) => ({
    value: id,
    label: db.sites.find((s) => s.id === id)?.name ?? "—",
  }));

  // Filtri attivi = diversi dai valori iniziali (il periodo parte da 90 giorni).
  const activeCount = [type !== ALL, product !== ALL, warehouse !== ALL, site !== ALL, period !== DEFAULT_PERIOD].filter(Boolean).length;
  const resetFilters = () => {
    setQ("");
    replaceQuery((next) => {
      for (const k of ["tipo", "articolo", "magazzino", "cantiere", "periodo"]) next.delete(k);
    });
  };

  return (
    <>
      <PendingOperations area="magazzino" className="mb-4" />
      <FilterBar
        search={<SearchInput value={q} onChange={setQ} placeholder="Cerca articolo, causale, documento…" />}
        activeCount={activeCount}
        onReset={resetFilters}
        resultCount={rows.length}
        summary={`${groups.length} ${groups.length === 1 ? "registrazione" : "registrazioni"} · ${rows.length} ${rows.length === 1 ? "movimento" : "movimenti"}`}
        actions={
          <Button variant="outline" onClick={exportCsv} disabled={rows.length === 0}>
            <Download /> Esporta CSV
          </Button>
        }
      >
        <FilterSelect label="Periodo" value={period} onChange={setPeriod} options={PERIODS.filter((p) => p.key !== "tutto").map((p) => ({ value: p.key, label: p.label }))} allLabel="Tutto il periodo" />
        <FilterSelect label="Tipo" value={type} onChange={setType} options={(Object.keys(MOVEMENT_TYPE) as MovementType[]).map((t) => ({ value: t, label: MOVEMENT_TYPE[t].label }))} allLabel="Tutti i tipi" />
        <FilterSelect label="Magazzino" value={warehouse} onChange={setWarehouse} options={db.warehouses.map((w) => ({ value: w.id, label: w.name }))} allLabel="Tutti i magazzini" />
        <FilterSelect label="Articolo" value={product} onChange={setProduct} options={productOptions} allLabel="Tutti gli articoli" />
        <FilterSelect label="Cantiere" value={site} onChange={setSite} options={siteOptions} allLabel={visible ? "Tutti i miei cantieri" : "Tutti i cantieri"} />
      </FilterBar>
      {groups.length === 0 ? (
        <EmptyState title="Nessun movimento" description={activeCount > 0 || needle ? "Cambia la ricerca, il periodo o azzera i filtri." : "I movimenti compaiono qui dopo il primo carico."} />
      ) : (
        <ul className="min-w-0 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
          {groups.slice(0, shown).map((g) => {
            const first = g.movements[0];
            const op = g.operation;
            if (!op) return <li key={g.key}><MovementLine m={first} view={view} productOf={productOf} standalone /></li>;
            const open = expanded.has(g.key);
            const def = STOCK_OPERATION_KIND[op.kind];
            const total = db.movements.filter((m) => m.operationId === op.id).length;
            return (
              <li key={g.key} className="min-w-0">
                <button
                  type="button"
                  onClick={() => toggle(g.key)}
                  aria-expanded={open}
                  className="flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <ChevronDown className={cn("mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
                  <span className="min-w-0 flex-1 space-y-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <Mono className="text-sm font-semibold text-navy">{op.number}</Mono>
                      <StatusBadge def={def} label={operationLabel(op)} />
                      <span className="text-xs text-muted-foreground">
                        {g.movements.length === total ? `${total} ${total === 1 ? "riga" : "righe"}` : `${g.movements.length} di ${total} righe`}
                      </span>
                    </span>
                    <span className="block min-w-0 text-xs text-muted-foreground">{view.route(first)}</span>
                    <span className="block text-xs text-muted-foreground tabular">
                      {formatDateTime(op.occurredAt)} · {view.author(first)}
                      {!view.detailHidden(first) && op.documentRef ? ` · ${op.documentRef}` : ""}
                    </span>
                  </span>
                </button>
                {open && (
                  <ul className="divide-y divide-border border-t border-border bg-muted/20">
                    {g.movements.map((m) => <li key={m.id}><MovementLine m={m} view={view} productOf={productOf} /></li>)}
                    {(op.kind === "affidamento" || op.kind === "rientro") && (
                      <li className="px-4 py-1.5 pl-9">
                        <Button asChild variant="ghost" size="sm">
                          <Link href={`/magazzino/operazioni/${op.id}/stampa`}><Printer /> Stampa foglio {op.kind === "rientro" ? "di rientro" : "di affidamento"}</Link>
                        </Button>
                      </li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {groups.length > shown && (
        <div className="mt-2 flex justify-center">
          <Button variant="outline" onClick={() => setShown((n) => n + PAGE)}>Mostra altri ({groups.length - shown})</Button>
        </div>
      )}
      <p className="mt-1 flex items-start gap-1.5 text-xs text-muted-foreground">
        <Info className="mt-px size-3.5 shrink-0" aria-hidden />
        <span>
          I movimenti non si modificano né si cancellano: per correggere si registra una rettifica o un reso.
          {!view.all && " Sono elencati i movimenti interni del magazzino e quelli dei tuoi cantieri."}
        </span>
      </p>
    </>
  );
}

/** Riga di un movimento: apre la scheda dell'articolo, dove c'è il dettaglio del movimento nel suo registro. */
function MovementLine({
  m,
  view,
  productOf,
  standalone,
}: {
  m: StockMovement;
  view: ReturnType<typeof useMovementView>;
  productOf: (m: StockMovement) => { name: string; sku: string; unit: keyof typeof UNIT } | undefined;
  standalone?: boolean;
}) {
  const p = productOf(m);
  return (
    <Link
      href={`/magazzino/${m.productId}`}
      className={cn("block min-w-0 space-y-1 px-4 py-2.5 outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", !standalone && "pl-11")}
    >
      <span className="flex min-w-0 items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="line-clamp-2 text-sm font-medium text-foreground">{p?.name ?? "—"}</span>
          {p && <Mono className="text-xs">{p.sku}</Mono>}
        </span>
        {p && <SignedQty m={m} unit={p.unit} className="shrink-0 text-sm" />}
      </span>
      {standalone && (
        <>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <StatusBadge def={MOVEMENT_TYPE[m.type]} label={MOVEMENT_TYPE[m.type].short} />
            <span className="min-w-0 text-xs text-muted-foreground">{view.route(m)}</span>
          </span>
          <span className="line-clamp-2 block text-xs text-muted-foreground tabular">
            {formatDateTime(m.occurredAt)} · {view.author(m)}
            {!view.detailHidden(m) && m.reason ? ` · ${m.reason}` : ""}
          </span>
        </>
      )}
    </Link>
  );
}
