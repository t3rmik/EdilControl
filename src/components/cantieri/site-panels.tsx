"use client";

import { useMemo } from "react";
import Link from "next/link";
import { ClipboardPlus, Plus, TriangleAlert, PackageMinus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SectionCard, InfoItem } from "@/components/shared/section-card";
import { ListGroup, ListRow } from "@/components/shared/list-row";
import { KpiStrip, KpiStripItem } from "@/components/shared/kpi-strip";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { DataTable, type Column } from "@/components/shared/data-table";
import { Mono, ProgressBar } from "@/components/shared/misc";
import { PhotoGallery } from "@/components/shared/photos";
import { SegmentedBreakdown } from "@/components/charts/chart-kit";
import { ActivityActions } from "@/components/attivita/activity-actions";
import { ActivityFormDialog } from "@/components/attivita/activity-form-dialog";
import { ConsumptionDialog } from "@/components/quick-actions/consumption-dialog";
import { IssueDialog } from "@/components/quick-actions/issue-dialog";
import { IssueResolveDialog } from "./issue-resolve-dialog";
import { SiteTimeline } from "./site-timeline";
import { SiteSchedule } from "./site-schedule";
import { useCurrentUser, useDb, usePermission } from "@/store/hooks";
import {
  ACTIVITY_STATUS,
  DOCUMENT_CATEGORY,
  DOCUMENT_STATUS,
  EXPENSE_CATEGORY,
  EXPENSE_NATURE,
  ISSUE_SEVERITY,
  MOVEMENT_TYPE,
  PRIORITY,
  REPORT_STATUS,
} from "@/config/labels";
import { COUNTED_REPORT_STATUSES, isSiteLate, reportHours, siteCosts } from "@/lib/domain/metrics";
import { siteMaterialSummary, siteStockSummary } from "@/lib/domain/inventory";
import { buildSiteTimeline } from "@/features/sites/timeline";
import { employeeName, userName } from "@/lib/domain/core";
import { daysBetween, daysUntil, isPastDate } from "@/lib/utils/dates";
import { formatCurrency, formatDate, formatNumber, formatQty, formatRelative } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import type { Activity, DailyReport, DocumentRecord, Site } from "@/types/domain";

/** Intestazione di una scheda (titolo h2, una riga di contesto, azioni): le azioni vanno a capo su smartphone. */
function PanelHeading({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h2 className="text-[0.9375rem] leading-6 font-semibold text-navy">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2 max-sm:*:flex-1">{actions}</div>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A. Panoramica
// ---------------------------------------------------------------------------

export function OverviewPanel({ site, now }: { site: Site; now: Date }) {
  const db = useDb();
  const can = usePermission();
  const late = isSiteLate(site, now);
  const crew = db.employees.filter((e) => e.siteId === site.id);
  const costs = can("costs.view") ? siteCosts(db, site.id, "tutto", now) : null;
  const allActivities = db.activities.filter((a) => a.siteId === site.id);
  const activities = [...allActivities].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5);
  const materials = siteMaterialSummary(db, site.id)
    .filter((r) => r.net > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 6);
  const issues = db.issues.filter((i) => i.siteId === site.id && i.status === "aperta");
  const timeline = useMemo(() => buildSiteTimeline(db, site.id), [db, site.id]);
  const visibleTimeline = can("costs.view") ? timeline : timeline.filter((e) => e.kind !== "spesa");
  const remaining = daysUntil(site.expectedEndDate, now);
  const totalDays = Math.max(1, daysBetween(site.startDate, site.expectedEndDate));
  const elapsedPct = Math.min(100, Math.max(0, (daysBetween(site.startDate, now) / totalDays) * 100));
  const overdue = remaining < 0 && site.status !== "completato";

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
      <div className="grid min-w-0 grid-cols-1 content-start gap-4 xl:col-span-2">
        <SectionCard title="Informazioni principali">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3">
            <InfoItem label="Indirizzo" className="col-span-2 md:col-span-1">
              {site.address}, {site.city}
            </InfoItem>
            <InfoItem label="Cliente">{site.client}</InfoItem>
            <InfoItem label="Capocantiere">{site.foremanId ? employeeName(db, site.foremanId) : "Non assegnato"}</InfoItem>
            <InfoItem label="Data inizio">
              <span className="tabular">{formatDate(site.startDate)}</span>
            </InfoItem>
            <InfoItem label="Fine prevista">
              <span className={cn("tabular", late && "text-danger")}>{formatDate(site.expectedEndDate)}</span>
              {late && <span className="sr-only"> (in ritardo)</span>}
            </InfoItem>
            <InfoItem label="Squadra">
              {crew.length} {crew.length === 1 ? "persona" : "persone"}
            </InfoItem>
          </dl>
          {(site.description || site.notes) && (
            <dl className="mt-4 grid grid-cols-1 gap-4 border-t pt-4">
              {site.description && (
                <div>
                  <dt className="text-xs text-muted-foreground">Descrizione lavori</dt>
                  <dd className="mt-0.5 text-sm leading-relaxed text-pretty text-foreground">{site.description}</dd>
                </div>
              )}
              {site.notes && (
                <div>
                  <dt className="text-xs text-muted-foreground">Note interne</dt>
                  <dd className="mt-0.5 text-sm text-pretty text-muted-foreground-strong">{site.notes}</dd>
                </div>
              )}
            </dl>
          )}
        </SectionCard>

        <SectionCard
          title="Ultime attività"
          viewAll={allActivities.length > 0 ? { href: "?tab=attivita", label: `Tutte (${allActivities.length})` } : undefined}
          contentClassName="p-0"
        >
          {activities.length === 0 ? (
            <EmptyState compact title="Nessuna attività" />
          ) : (
            <ListGroup label="Ultime attività aggiornate">
              {activities.map((a) => (
                <ListRow
                  key={a.id}
                  title={a.title}
                  meta={`${a.assigneeId ? employeeName(db, a.assigneeId) : "Non assegnata"} · scadenza ${formatDate(a.dueDate)}`}
                  trailing={
                    <>
                      <span className="text-xs font-medium text-muted-foreground-strong tabular">{a.progress}%</span>
                      <StatusBadge def={ACTIVITY_STATUS[a.status]} />
                    </>
                  }
                />
              ))}
            </ListGroup>
          )}
        </SectionCard>

        <SectionCard title="Cronologia del cantiere" description="Eventi ricavati da rapportini, attività, materiali, segnalazioni e documenti.">
          <SiteTimeline events={visibleTimeline} />
        </SectionCard>
      </div>

      <div className="grid min-w-0 grid-cols-1 content-start gap-4 md:grid-cols-2 xl:grid-cols-1">
        <SectionCard title="Avanzamento">
          <div className="flex items-end justify-between gap-3">
            <p className="text-3xl leading-none font-semibold tracking-tight text-navy tabular">{site.progress}%</p>
            <p className={cn("text-right text-xs", overdue ? "font-medium text-danger" : "text-muted-foreground")}>
              {site.status === "completato" ? "Completato" : remaining === 0 ? "Fine prevista oggi" : remaining === 1 ? "1 giorno alla fine prevista" : remaining > 0 ? `${remaining} giorni alla fine prevista` : remaining === -1 ? "1 giorno di ritardo" : `${-remaining} giorni di ritardo`}
            </p>
          </div>
          <ProgressBar value={site.progress} tone={late ? "danger" : "navy"} className="mt-3 h-2" label="Avanzamento lavori" />
          <p className="mt-2 text-xs text-muted-foreground tabular">Tempo trascorso {Math.round(elapsedPct)}%</p>
        </SectionCard>

        {costs && (
          <SectionCard title="Budget" viewAll={{ href: "?tab=costi", label: "Dettaglio costi" }}>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
              <InfoItem label="Budget">
                <span className="tabular">{formatCurrency(costs.budget)}</span>
              </InfoItem>
              <InfoItem label="Costi totali">
                <span className="tabular">{formatCurrency(costs.total)}</span>
              </InfoItem>
            </dl>
            <ProgressBar
              value={Math.min(100, costs.budgetUsedPct)}
              tone={costs.budgetUsedPct >= 100 ? "danger" : costs.budgetUsedPct >= 85 ? "warning" : "navy"}
              className="mt-4"
              label="Budget utilizzato"
            />
            <p className="mt-2 text-xs text-muted-foreground">
              {formatNumber(costs.budgetUsedPct)}% del budget utilizzato · include {formatCurrency(costs.estimated)} di costi stimati
            </p>
          </SectionCard>
        )}

        <SectionCard title="Materiali consumati" description="Scaricati al cantiere, al netto dei resi" contentClassName="p-0">
          {materials.length === 0 ? (
            <EmptyState compact title="Nessun materiale scaricato" />
          ) : (
            <ListGroup label="Materiali consumati">
              {materials.map((m) => {
                const p = db.products.find((x) => x.id === m.productId);
                if (!p) return null;
                return (
                  <ListRow
                    key={m.productId}
                    title={p.name}
                    trailing={<span className="text-sm font-medium tabular">{formatQty(m.net, p.unit)}</span>}
                  />
                );
              })}
            </ListGroup>
          )}
        </SectionCard>

        <SectionCard
          title="Segnalazioni aperte"
          action={
            can("issues.create") && (
              <IssueDialog
                defaultSiteId={site.id}
                trigger={
                  <Button variant="ghost" size="sm">
                    <Plus /> Segnala
                  </Button>
                }
              />
            )
          }
          contentClassName="p-0"
        >
          {issues.length === 0 ? (
            <EmptyState compact title="Nessuna segnalazione aperta" />
          ) : (
            <ul className="divide-y">
              {issues.map((i) => (
                <li key={i.id} className="px-4 py-3 md:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 text-sm font-medium text-foreground">{i.title}</p>
                    <StatusBadge def={ISSUE_SEVERITY[i.severity]} label={`Urgenza ${ISSUE_SEVERITY[i.severity].label.toLowerCase()}`} />
                  </div>
                  {i.description && <p className="mt-0.5 line-clamp-3 text-sm text-muted-foreground">{i.description}</p>}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {userName(db, i.reportedBy)} · {formatRelative(i.createdAt, now)}
                  </p>
                  {can("issues.resolve") && (
                    <IssueResolveDialog
                      issue={i}
                      trigger={
                        <Button variant="outline" size="sm" className="mt-3 w-full max-md:h-11 sm:w-auto">
                          Segna come risolta
                        </Button>
                      }
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// B. Attività (con cronoprogramma)
// ---------------------------------------------------------------------------

export function ActivitiesPanel({ site, now }: { site: Site; now: Date }) {
  const db = useDb();
  const can = usePermission();
  const activities = db.activities.filter((a) => a.siteId === site.id).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const assignee = (a: Activity) => (a.assigneeId ? employeeName(db, a.assigneeId) : "Non assegnata");
  const isOverdue = (a: Activity) => a.status !== "completata" && isPastDate(a.dueDate, now);

  const columns: Column<Activity>[] = [
    {
      key: "title",
      header: "Attività",
      sortValue: (a) => a.title,
      cell: (a) => (
        <div className="min-w-0">
          <p className="font-medium text-foreground">{a.title}</p>
          <p className="text-xs text-muted-foreground">{a.category}</p>
        </div>
      ),
    },
    { key: "assignee", header: "Responsabile", sortValue: (a) => (a.assigneeId ? employeeName(db, a.assigneeId) : ""), cell: (a) => (a.assigneeId ? employeeName(db, a.assigneeId) : <span className="text-muted-foreground">—</span>) },
    { key: "priority", header: "Priorità", sortValue: (a) => ["bassa", "media", "alta", "urgente"].indexOf(a.priority), cell: (a) => <StatusBadge def={PRIORITY[a.priority]} dot={false} /> },
    {
      key: "due",
      header: "Scadenza",
      sortValue: (a) => a.dueDate,
      cell: (a) => <span className={cn("tabular", isOverdue(a) && "font-medium text-danger")}>{formatDate(a.dueDate)}</span>,
    },
    { key: "hours", header: "Ore", align: "right", sortValue: (a) => a.actualHours, cell: (a) => <span className="tabular">{formatNumber(a.actualHours, 1)} / {formatNumber(a.plannedHours, 1)}</span> },
    {
      key: "progress",
      header: "Stato",
      sortValue: (a) => a.progress,
      cell: (a) => (
        <div className="flex items-center gap-2">
          <StatusBadge def={ACTIVITY_STATUS[a.status]} />
          <span className="text-xs tabular">{a.progress}%</span>
        </div>
      ),
    },
    {
      key: "actions",
      header: "",
      align: "right",
      cell: (a) => <ActivityActions activity={a} />,
    },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SectionCard
        title="Cronoprogramma"
        description="Durata pianificata di ogni attività, con filtri e zoom."
        action={
          can("activities.manage") && (
            <ActivityFormDialog
              defaultSiteId={site.id}
              trigger={
                <Button size="sm">
                  <Plus /> Nuova attività
                </Button>
              }
            />
          )
        }
      >
        {activities.length === 0 ? <EmptyState compact title="Nessuna attività pianificata" /> : <SiteSchedule activities={activities} now={now} />}
      </SectionCard>
      <DataTable
        rows={activities}
        columns={columns}
        rowKey={(a) => a.id}
        initialSort={{ key: "due", dir: "asc" }}
        empty={<EmptyState compact title="Nessuna attività" />}
        mobileCard={(a) => (
          <div className="space-y-1">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-semibold text-navy">{a.title}</p>
              <StatusBadge def={ACTIVITY_STATUS[a.status]} />
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {assignee(a)} ·{" "}
              <span className={cn("tabular", isOverdue(a) && "font-medium text-danger")}>
                {isOverdue(a) ? "in ritardo · scadenza" : "scadenza"} {formatDate(a.dueDate)}
              </span>
            </p>
            <div className="flex items-center gap-2 pt-1">
              <ProgressBar value={a.progress} tone={a.status === "bloccata" ? "danger" : "navy"} className="flex-1" label={`Avanzamento ${a.title}`} />
              <span className="text-xs font-medium tabular">{a.progress}%</span>
            </div>
            <ActivityActions activity={a} stacked className="pt-2" />
          </div>
        )}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// C. Rapportini
// ---------------------------------------------------------------------------

export function ReportsPanel({ site }: { site: Site }) {
  const db = useDb();
  const can = usePermission();
  const reports = db.dailyReports.filter((r) => r.siteId === site.id);
  const columns: Column<DailyReport>[] = [
    {
      key: "date",
      header: "Data",
      sortValue: (r) => r.date,
      cell: (r) => (
        <div className="min-w-0">
          <p className="font-medium text-navy tabular">{formatDate(r.date)}</p>
          <p className="text-xs text-muted-foreground">
            <Mono className="text-xs">{r.number}</Mono>
          </p>
        </div>
      ),
    },
    { key: "author", header: "Compilato da", sortValue: (r) => userName(db, r.authorId), cell: (r) => userName(db, r.authorId) },
    { key: "workers", header: "Persone", align: "right", sortValue: (r) => r.workers.length, cell: (r) => <span className="tabular">{r.workers.length}</span> },
    { key: "hours", header: "Ore", align: "right", sortValue: (r) => reportHours(r), cell: (r) => <span className="tabular">{formatNumber(reportHours(r), 1)}</span> },
    { key: "materials", header: "Materiali", align: "right", sortValue: (r) => r.materials.length, cell: (r) => <span className="tabular">{r.materials.length}</span> },
    { key: "status", header: "Stato", sortValue: (r) => r.status, cell: (r) => <StatusBadge def={REPORT_STATUS[r.status]} /> },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PanelHeading
        title="Rapportini del cantiere"
        description="Lavori, persone, ore e materiali registrati giorno per giorno."
        actions={
          can("reports.create") && (
            <Button asChild variant="outline">
              <Link href={`/rapportini/nuovo?cantiere=${site.id}`}>
                <ClipboardPlus /> Nuovo rapportino
              </Link>
            </Button>
          )
        }
      />
      <DataTable
        rows={reports}
        columns={columns}
        rowKey={(r) => r.id}
        rowHref={(r) => `/rapportini/${r.id}`}
        initialSort={{ key: "date", dir: "desc" }}
        empty={<EmptyState compact title="Nessun rapportino per questo cantiere" />}
        mobileCard={(r) => (
          <div className="space-y-1">
            <div className="flex items-start justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-semibold text-navy tabular">{formatDate(r.date)}</p>
              <StatusBadge def={REPORT_STATUS[r.status]} />
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {r.number} · {userName(db, r.authorId)}
            </p>
            <p className="truncate text-xs text-muted-foreground tabular">
              {r.workers.length} {r.workers.length === 1 ? "persona" : "persone"} · {formatNumber(reportHours(r), 1)} h · {r.materials.length}{" "}
              {r.materials.length === 1 ? "materiale" : "materiali"}
            </p>
          </div>
        )}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// D. Materiali
// ---------------------------------------------------------------------------

export function MaterialsPanel({ site }: { site: Site }) {
  const db = useDb();
  const can = usePermission();
  const showMoney = can("costs.view");
  const canOpenProduct = can("inventory.view");
  const user = useCurrentUser();
  const summary = siteMaterialSummary(db, site.id).sort((a, b) => b.value - a.value);
  // Materiale presente ora nei magazzini del cantiere (non solo quello già scaricato).
  const present = siteStockSummary(db, user, site.id).flatMap((r) => {
    const p = db.products.find((x) => x.id === r.productId);
    return p ? [{ r, p }] : [];
  }).sort((a, b) => a.p.name.localeCompare(b.p.name, "it"));
  const whName = (id: string) => db.warehouses.find((w) => w.id === id)?.name ?? "Magazzino";
  const movements = db.movements
    .filter((m) => m.siteId === site.id)
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
    .slice(0, 15);
  const total = summary.reduce((s, r) => s + r.value, 0);
  const lines = summary.flatMap((r) => {
    const p = db.products.find((x) => x.id === r.productId);
    return p ? [{ r, p }] : [];
  });
  const productName = (p: (typeof lines)[number]["p"]) =>
    canOpenProduct ? (
      <Link href={`/magazzino/${p.id}`} className="font-medium text-navy underline-offset-2 hover:underline">
        {p.name}
      </Link>
    ) : (
      <span className="font-medium text-foreground">{p.name}</span>
    );

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
      <SectionCard
        className="min-w-0 xl:col-span-3"
        title="Presenti nel cantiere"
        description="Giacenza attuale nel magazzino del cantiere e nei furgoni e squadre assegnati"
        contentClassName="p-0"
      >
        {present.length === 0 ? (
          <EmptyState compact title="Nessun materiale presente nel cantiere" />
        ) : (
          <ul className="divide-y" aria-label="Materiale presente nel cantiere">
            {present.map(({ r, p }) => (
              <li key={p.id} className="flex items-start justify-between gap-3 px-4 py-3 md:px-5">
                <div className="min-w-0">
                  <p className="text-sm">{productName(p)}</p>
                  <p className="text-xs break-words text-muted-foreground">
                    <Mono className="text-xs">{p.sku}</Mono> · {r.parts.map((x) => `${whName(x.warehouseId)} ${formatQty(x.quantity, p.unit)}`).join(" · ")}
                  </p>
                </div>
                <span className="shrink-0 text-sm font-medium whitespace-nowrap tabular">{formatQty(r.total, p.unit)}</span>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      <SectionCard
        className="min-w-0 xl:col-span-2"
        title="Riepilogo materiali del cantiere"
        description={showMoney ? `Valore netto consumato: ${formatCurrency(total)}` : "Quantità scaricate dal magazzino e rese"}
        action={
          can("inventory.unload") && (
            <ConsumptionDialog
              defaultSiteId={site.id}
              trigger={
                <Button size="sm">
                  <PackageMinus /> Registra consumo
                </Button>
              }
            />
          )
        }
        contentClassName="p-0"
      >
        {lines.length === 0 ? (
          <EmptyState compact title="Nessun materiale movimentato" />
        ) : (
          <>
            {/* Da tablet: tabella. */}
            <div className="hidden md:block">
              <table className="w-full text-sm">
                <caption className="sr-only">Riepilogo materiali del cantiere</caption>
                <thead>
                  <tr className="border-b bg-surface-subtle/80 text-left text-xs font-semibold text-muted-foreground-strong">
                    <th scope="col" className="h-10 px-5">Prodotto</th>
                    <th scope="col" className="h-10 px-3 text-right">Scaricato</th>
                    <th scope="col" className="h-10 px-3 text-right">Reso</th>
                    <th scope="col" className={cn("h-10 text-right", showMoney ? "px-3" : "pr-5 pl-3")}>Netto</th>
                    {showMoney && <th scope="col" className="h-10 pr-5 pl-3 text-right">Valore</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {lines.map(({ r, p }) => (
                    <tr key={r.productId}>
                      <td className="px-5 py-2.5">
                        {productName(p)}
                        <p className="text-xs text-muted-foreground">
                          <Mono className="text-xs">{p.sku}</Mono>
                        </p>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular">{formatQty(r.issued, p.unit)}</td>
                      <td className="px-3 py-2.5 text-right text-muted-foreground tabular">{r.returned ? formatQty(r.returned, p.unit) : "—"}</td>
                      <td className={cn("py-2.5 text-right font-medium tabular", showMoney ? "px-3" : "pr-5 pl-3")}>{formatQty(r.net, p.unit)}</td>
                      {showMoney && <td className="py-2.5 pr-5 pl-3 text-right tabular">{formatCurrency(r.value)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {/* Smartphone: una riga per prodotto, quantità sotto il nome. */}
            <ul className="divide-y md:hidden" aria-label="Riepilogo materiali del cantiere">
              {lines.map(({ r, p }) => (
                <li key={r.productId} className="px-4 py-3">
                  <p className="text-sm">{productName(p)}</p>
                  <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                    <div className="flex min-w-0 gap-1">
                      <dt className="text-muted-foreground">Netto</dt>
                      <dd className="font-medium text-foreground tabular">{formatQty(r.net, p.unit)}</dd>
                    </div>
                    {showMoney && (
                      <div className="flex min-w-0 gap-1">
                        <dt className="text-muted-foreground">Valore</dt>
                        <dd className="text-foreground tabular">{formatCurrency(r.value)}</dd>
                      </div>
                    )}
                    <div className="flex min-w-0 gap-1">
                      <dt className="text-muted-foreground">Scaricato</dt>
                      <dd className="text-foreground tabular">{formatQty(r.issued, p.unit)}</dd>
                    </div>
                    <div className="flex min-w-0 gap-1">
                      <dt className="text-muted-foreground">Reso</dt>
                      <dd className="text-foreground tabular">{r.returned ? formatQty(r.returned, p.unit) : "—"}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
          </>
        )}
      </SectionCard>
      <SectionCard className="min-w-0" title="Ultimi movimenti" contentClassName="p-0">
        {movements.length === 0 ? (
          <EmptyState compact title="Nessun movimento" />
        ) : (
          <ul className="divide-y">
            {movements.map((m) => {
              const p = db.products.find((x) => x.id === m.productId);
              return (
                <li key={m.id} className="px-4 py-3 md:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 truncate text-sm font-medium text-foreground">{p?.name}</p>
                    <span className="shrink-0 text-sm font-medium whitespace-nowrap tabular">{p ? formatQty(m.quantity, p.unit) : m.quantity}</span>
                  </div>
                  <div className="mt-1 flex min-w-0 items-center gap-2">
                    <StatusBadge def={MOVEMENT_TYPE[m.type]} label={MOVEMENT_TYPE[m.type].short} />
                    <p className="min-w-0 truncate text-xs text-muted-foreground">
                      {formatDate(m.occurredAt)} · {userName(db, m.userId)}
                      {m.reason ? ` · ${m.reason}` : ""}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </div>
  );
}

// ---------------------------------------------------------------------------
// E. Personale
// ---------------------------------------------------------------------------

export function PeoplePanel({ site }: { site: Site }) {
  const db = useDb();
  const can = usePermission();
  const crew = db.employees.filter((e) => e.siteId === site.id);
  const hours = new Map<string, number>();
  for (const r of db.dailyReports) {
    if (r.siteId !== site.id || !COUNTED_REPORT_STATUSES.includes(r.status)) continue;
    for (const w of r.workers) hours.set(w.employeeId, (hours.get(w.employeeId) ?? 0) + w.hours);
  }
  const history = db.siteAssignments
    .filter((a) => a.siteId === site.id)
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  const contributors = [...hours.entries()].sort((a, b) => b[1] - a[1]);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <SectionCard
        title="Squadra attuale"
        description={site.foremanId ? `Capocantiere: ${employeeName(db, site.foremanId)}` : "Nessun capocantiere assegnato"}
        action={
          can("sites.edit") && (
            <Button asChild variant="ghost" size="sm">
              <Link href={`/cantieri/${site.id}/modifica`}>Modifica squadra</Link>
            </Button>
          )
        }
        contentClassName="p-0"
      >
        {crew.length === 0 ? (
          <EmptyState compact title="Nessuna persona assegnata" />
        ) : (
          <ListGroup label="Squadra attuale">
            {crew.map((e) => (
              <ListRow
                key={e.id}
                href={can("employees.view") ? `/personale/${e.id}` : undefined}
                title={`${e.firstName} ${e.lastName}`}
                meta={`${e.jobTitle}${e.id === site.foremanId ? " · capocantiere" : ""}`}
                trailing={<span className="text-xs text-muted-foreground tabular">{formatNumber(hours.get(e.id) ?? 0, 1)} h</span>}
              />
            ))}
          </ListGroup>
        )}
      </SectionCard>
      <div className="grid min-w-0 grid-cols-1 content-start gap-4">
        <SectionCard
          title="Ore da rapportini"
          description="Somma delle ore indicate nei rapportini inviati o approvati. Non è una rilevazione presenze certificata."
          contentClassName="p-0"
        >
          {contributors.length === 0 ? (
            <EmptyState compact title="Nessuna ora registrata" />
          ) : (
            <ListGroup label="Ore da rapportini">
              {contributors.map(([id, h]) => (
                <ListRow key={id} title={employeeName(db, id)} trailing={<span className="text-sm font-medium tabular">{formatNumber(h, 1)} h</span>} />
              ))}
            </ListGroup>
          )}
        </SectionCard>
        <SectionCard title="Storico assegnazioni" contentClassName="p-0">
          {history.length === 0 ? (
            <EmptyState compact title="Nessuna assegnazione registrata" />
          ) : (
            <ListGroup label="Storico assegnazioni">
              {history.map((h) => (
                <ListRow
                  key={h.id}
                  title={employeeName(db, h.employeeId)}
                  trailing={
                    <span className="text-xs text-muted-foreground tabular">
                      {formatDate(h.startDate)} → {h.endDate ? formatDate(h.endDate) : "in corso"}
                    </span>
                  }
                />
              ))}
            </ListGroup>
          )}
        </SectionCard>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// F. Fotografie
// ---------------------------------------------------------------------------

export function PhotosPanel({ site }: { site: Site }) {
  const db = useDb();
  const can = usePermission();
  const photos = db.photos.filter((p) => p.siteId === site.id).sort((a, b) => b.takenAt.localeCompare(a.takenAt));
  const canIssue = can("issues.create");
  const canReport = can("reports.create");
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PanelHeading
        title={`Fotografie (${photos.length})`}
        description="Foto allegate ai rapportini e alle segnalazioni. Le foto di esempio sono segnaposto; quelle che carichi restano salvate solo in questo browser."
        actions={
          (canIssue || canReport) && (
            <>
              {canIssue && (
                <IssueDialog
                  defaultSiteId={site.id}
                  trigger={
                    <Button variant="outline">
                      <TriangleAlert /> Segnalazione con foto
                    </Button>
                  }
                />
              )}
              {canReport && (
                <Button asChild variant="outline">
                  <Link href={`/rapportini/nuovo?cantiere=${site.id}`}>
                    <ClipboardPlus /> Nuovo rapportino
                  </Link>
                </Button>
              )}
            </>
          )
        }
      />
      <SectionCard>
        <PhotoGallery photos={photos} empty={<EmptyState compact title="Nessuna fotografia" description="Aggiungi foto da un rapportino o da una segnalazione." />} />
      </SectionCard>
    </div>
  );
}

// ---------------------------------------------------------------------------
// G. Documenti
// ---------------------------------------------------------------------------

export function DocumentsPanel({ site, now }: { site: Site; now: Date }) {
  const db = useDb();
  const can = usePermission();
  const docs = db.documents.filter((d) => d.siteId === site.id && !d.deletedAt);
  /** Scadenza: colore e testo (mai solo colore). */
  const expiry = (d: DocumentRecord) => {
    if (!d.expiryDate) return null;
    const days = daysUntil(d.expiryDate, now);
    return days < 0
      ? { tone: "font-medium text-danger", note: "Scaduto" }
      : days <= 30
        ? { tone: "font-medium text-warning", note: "In scadenza" }
        : { tone: "", note: null };
  };
  const columns: Column<DocumentRecord>[] = [
    {
      key: "name",
      header: "Documento",
      sortValue: (d) => d.name,
      cell: (d) => (
        <div className="min-w-0">
          <p className="truncate font-medium text-navy">{d.name}</p>
          <p className="truncate text-xs text-muted-foreground">{d.fileName}</p>
        </div>
      ),
    },
    { key: "category", header: "Categoria", sortValue: (d) => d.category, cell: (d) => DOCUMENT_CATEGORY[d.category] },
    { key: "date", header: "Data", sortValue: (d) => d.date, cell: (d) => <span className="tabular">{formatDate(d.date)}</span> },
    {
      key: "expiry",
      header: "Scadenza",
      sortValue: (d) => d.expiryDate ?? "9999",
      cell: (d) => {
        const e = expiry(d);
        if (!d.expiryDate || !e) return <span className="text-muted-foreground">—</span>;
        return (
          <div className={cn("tabular", e.tone)}>
            {formatDate(d.expiryDate)}
            {e.note && <span className="block text-xs">{e.note}</span>}
          </div>
        );
      },
    },
    { key: "status", header: "Stato", sortValue: (d) => d.status, cell: (d) => <StatusBadge def={DOCUMENT_STATUS[d.status]} /> },
  ];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PanelHeading
        title="Documenti del cantiere"
        description="Contratti, preventivi, DDT e documenti tecnici collegati al cantiere."
        actions={
          can("documents.manage") && (
            <Button asChild variant="outline">
              <Link href={`/documenti?cantiere=${site.id}`}>Gestisci documenti</Link>
            </Button>
          )
        }
      />
      <DataTable
        rows={docs}
        columns={columns}
        rowKey={(d) => d.id}
        rowHref={(d) => `/documenti?cantiere=${site.id}&documento=${d.id}`}
        initialSort={{ key: "date", dir: "desc" }}
        empty={<EmptyState compact title="Nessun documento per questo cantiere" />}
        mobileCard={(d) => {
          const e = expiry(d);
          return (
            <div className="space-y-1">
              <div className="flex items-start justify-between gap-3">
                <p className="min-w-0 truncate text-sm font-semibold text-navy">{d.name}</p>
                <StatusBadge def={DOCUMENT_STATUS[d.status]} />
              </div>
              <p className="truncate text-xs text-muted-foreground">
                {DOCUMENT_CATEGORY[d.category]} · {formatDate(d.date)}
              </p>
              {d.expiryDate && e && (
                <p className={cn("text-xs tabular", e.tone || "text-muted-foreground")}>
                  {e.note ? `${e.note} · ` : "Scade il "}
                  {formatDate(d.expiryDate)}
                </p>
              )}
            </div>
          );
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// H. Costi
// ---------------------------------------------------------------------------

/** Nota sotto un indicatore: va a capo invece di essere troncata (le spiegazioni dei costi contano). */
function Hint({ children }: { children: React.ReactNode }) {
  return <span className="whitespace-normal">{children}</span>;
}

export function CostsPanel({ site, now }: { site: Site; now: Date }) {
  const db = useDb();
  const c = siteCosts(db, site.id, "tutto", now);
  const expenses = db.expenses.filter((e) => e.siteId === site.id).sort((a, b) => b.date.localeCompare(a.date));
  const parts = [
    { key: "materiali", label: "Materiali consumati", value: c.materials, note: "da movimenti di magazzino" },
    { key: "manodopera", label: "Manodopera stimata", value: c.labor, note: `${formatNumber(c.laborHours, 1)} h × costo orario` },
    { key: "fornitori", label: "Fornitori / subappalti", value: c.suppliers, note: "spese registrate" },
    { key: "mezzi", label: "Mezzi e noleggi", value: c.equipment, note: "spese registrate" },
    { key: "altri", label: "Altri costi", value: c.others + c.estimatedExpenses, note: c.estimatedExpenses ? `di cui ${formatCurrency(c.estimatedExpenses)} stimati` : undefined },
  ];

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <KpiStrip cols={3} label="Riepilogo dei costi del cantiere" className="mb-0 md:mb-0">
        <KpiStripItem label="Budget preventivato" value={formatCurrency(c.budget)} />
        <KpiStripItem label="Costi registrati" value={formatCurrency(c.registered)} hint={<Hint>Materiali + spese con documento</Hint>} />
        <KpiStripItem label="Costi stimati" value={formatCurrency(c.estimated)} hint={<Hint>Manodopera e spese stimate</Hint>} />
        <KpiStripItem
          label="Totale costi"
          value={formatCurrency(c.total)}
          hint={<Hint>{formatNumber(c.budgetUsedPct)}% del budget</Hint>}
          tone={c.budgetUsedPct >= 100 ? "danger" : undefined}
        />
        <KpiStripItem label="Impegni (ordini aperti)" value={formatCurrency(c.commitments)} hint={<Hint>Non ancora consegnati: non sono costi</Hint>} />
        <KpiStripItem
          label="Margine previsto"
          value={c.plannedMargin === null ? "n.d." : formatCurrency(c.plannedMargin)}
          hint={<Hint>{c.contractValue === null ? "Importo contrattuale non indicato" : `Su importo contrattuale ${formatCurrency(c.contractValue)}`}</Hint>}
        />
      </KpiStrip>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <SectionCard className="min-w-0" title="Composizione dei costi">
          <SegmentedBreakdown parts={parts} />
          {c.projectedMargin !== null && (
            <p className="mt-4 border-t pt-3 text-xs text-muted-foreground">
              Proiezione lineare a fine lavori: costo {formatCurrency(c.projectedCostAtCompletion ?? 0)}, margine {formatCurrency(c.projectedMargin)}.
              È una stima basata sull&apos;avanzamento dichiarato, non un dato contabile.
            </p>
          )}
        </SectionCard>
        <SectionCard
          className="min-w-0 xl:col-span-2"
          title="Spese del cantiere"
          viewAll={{ href: `/costi?cantiere=${site.id}`, label: "Apri in Costi e contabilità" }}
          contentClassName="p-0"
        >
          {expenses.length === 0 ? (
            <EmptyState compact title="Nessuna spesa registrata" />
          ) : (
            <ul className="divide-y">
              {expenses.map((e) => (
                <li key={e.id} className="px-4 py-3 md:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <p className="min-w-0 truncate text-sm font-medium text-foreground">{e.description}</p>
                    <span className="shrink-0 text-sm font-medium tabular">{formatCurrency(e.amount)}</span>
                  </div>
                  <div className="mt-1 flex min-w-0 items-center gap-2">
                    <p className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                      {formatDate(e.date)} · {EXPENSE_CATEGORY[e.category]}
                      {e.documentRef ? ` · ${e.documentRef}` : ""}
                    </p>
                    <StatusBadge def={EXPENSE_NATURE[e.nature]} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>
      </div>
      <p className="text-xs text-muted-foreground">
        Dati dimostrativi a fini gestionali: non sono dati contabili certificati. La manodopera è stimata da ore dei rapportini × costo orario indicativo.
      </p>
    </div>
  );
}
