"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { addDays, parseISO } from "date-fns";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FilterSelect } from "@/components/shared/filters";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { ProgressBar } from "@/components/shared/misc";
import { ACTIVITY_STATUS, PRIORITY } from "@/config/labels";
import { employeeName } from "@/lib/domain/core";
import { useDb } from "@/store/hooks";
import {
  DAY_WIDTH,
  EMPTY_FILTERS,
  UNASSIGNED,
  activeFilterCount,
  barPlacement,
  buildAxis,
  buildTicks,
  filterActivities,
  isActivityLate,
  sameRange,
  shortcutRange,
  type RangeShortcut,
  type ScheduleFilters,
  type ScheduleZoom,
  type StatusFilter,
} from "@/features/activities/schedule";
import { daysBetween } from "@/lib/utils/dates";
import { formatDate } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import type { Activity, Priority } from "@/types/domain";

const BAR_BY_STATUS: Record<Activity["status"], string> = {
  da_iniziare: "bg-neutral-ink/45",
  in_corso: "bg-navy-2",
  bloccata: "bg-danger",
  completata: "bg-success",
};

const SHORTCUTS: { key: RangeShortcut; label: string }[] = [
  { key: "oggi", label: "Oggi" },
  { key: "30g", label: "Prossimi 30 giorni" },
  { key: "mese", label: "Questo mese" },
  { key: "tutto", label: "Tutto" },
];

const ZOOMS: { key: ScheduleZoom; label: string }[] = [
  { key: "settimana", label: "Settimana" },
  { key: "mese", label: "Mese" },
  { key: "tutto", label: "Tutto il periodo" },
];

const STATUS_OPTIONS = [
  ...(Object.keys(ACTIVITY_STATUS) as Activity["status"][]).map((k) => ({ value: k, label: ACTIVITY_STATUS[k].label })),
  { value: "in_ritardo", label: "In ritardo" },
];
const PRIORITY_OPTIONS = (Object.keys(PRIORITY) as Priority[]).map((k) => ({ value: k, label: PRIORITY[k].label }));

const LABEL_W = 232;

/**
 * Cronoprogramma del cantiere: asse su tutto il periodo con scorrimento orizzontale (colonna dei nomi fissa),
 * zoom, filtri combinabili. Sotto `md` la stessa informazione diventa un elenco di schede.
 */
export function SiteSchedule({ activities, now }: { activities: Activity[]; now: Date }) {
  const db = useDb();
  const [filters, setFilters] = useState<ScheduleFilters>(EMPTY_FILTERS);
  const [zoom, setZoom] = useState<ScheduleZoom>("mese");
  const set = (patch: Partial<ScheduleFilters>) => setFilters((f) => ({ ...f, ...patch }));

  const people = useMemo(() => {
    const ids = [...new Set(activities.map((a) => a.assigneeId).filter((x): x is string => Boolean(x)))];
    const named = ids.map((id) => ({ value: id, label: employeeName(db, id) })).sort((a, b) => a.label.localeCompare(b.label));
    return activities.some((a) => !a.assigneeId) ? [...named, { value: UNASSIGNED, label: "Non assegnata" }] : named;
  }, [activities, db]);

  const shown = useMemo(() => filterActivities(activities, filters, now), [activities, filters, now]);
  const count = activeFilterCount(filters);
  const hasRange = Boolean(filters.range.from || filters.range.to);

  return (
    <div className="space-y-4">
      <div className="space-y-3" role="group" aria-label="Filtri del cronoprogramma">
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="cr-dal" className="text-xs text-muted-foreground">
              Dal
            </Label>
            <Input
              id="cr-dal"
              type="date"
              value={filters.range.from}
              max={filters.range.to || undefined}
              onChange={(e) => set({ range: { ...filters.range, from: e.target.value } })}
              className="bg-card sm:w-40"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="cr-al" className="text-xs text-muted-foreground">
              Al
            </Label>
            <Input
              id="cr-al"
              type="date"
              value={filters.range.to}
              min={filters.range.from || undefined}
              onChange={(e) => set({ range: { ...filters.range, to: e.target.value } })}
              className="bg-card sm:w-40"
            />
          </div>
          <div className="col-span-2 flex flex-wrap gap-2">
            {SHORTCUTS.map((s) => {
              const on = sameRange(filters.range, shortcutRange(s.key, now));
              return (
                <Button
                  key={s.key}
                  type="button"
                  size="sm"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  onClick={() => set({ range: shortcutRange(s.key, now) })}
                >
                  {s.label}
                </Button>
              );
            })}
          </div>
        </div>
        <div className="grid grid-cols-1 gap-2 min-[420px]:grid-cols-3 sm:flex sm:flex-wrap sm:items-center">
          <FilterSelect label="Responsabile" allLabel="Tutti i responsabili" value={filters.assignee} onChange={(v) => set({ assignee: v })} options={people} />
          <FilterSelect label="Stato" allLabel="Tutti gli stati" value={filters.status} onChange={(v) => set({ status: v as StatusFilter })} options={STATUS_OPTIONS} />
          <FilterSelect label="Priorità" allLabel="Tutte le priorità" value={filters.priority} onChange={(v) => set({ priority: v as ScheduleFilters["priority"] })} options={PRIORITY_OPTIONS} />
          <Button type="button" variant="ghost" onClick={() => setFilters(EMPTY_FILTERS)} disabled={count === 0} className="text-muted-foreground-strong">
            <X aria-hidden /> Azzera filtri
          </Button>
          <p className="text-xs text-muted-foreground tabular sm:ml-auto" aria-live="polite">
            {shown.length} di {activities.length} attività
            {hasRange && filters.range.from && filters.range.to ? ` · ${formatDate(filters.range.from, "dd/MM")} – ${formatDate(filters.range.to, "dd/MM")}` : ""}
          </p>
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          compact
          title="Nessuna attività con questi filtri"
          action={
            <Button type="button" variant="outline" onClick={() => setFilters(EMPTY_FILTERS)}>
              Azzera filtri
            </Button>
          }
        />
      ) : (
        <>
          <div className="hidden md:block">
            <Timeline list={shown} filters={filters} zoom={zoom} onZoom={setZoom} now={now} />
          </div>
          <div className="md:hidden">
            <CardList list={shown} now={now} />
          </div>
        </>
      )}
    </div>
  );
}

function Legend({ showToday }: { showToday: boolean }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
      {(Object.keys(BAR_BY_STATUS) as Activity["status"][]).map((s) => (
        <span key={s} className="flex items-center gap-1">
          <span className={cn("size-2.5 rounded-sm", BAR_BY_STATUS[s])} aria-hidden />
          {ACTIVITY_STATUS[s].label}
        </span>
      ))}
      <span className="flex items-center gap-1">
        <span className="size-2.5 rounded-sm ring-2 ring-danger" aria-hidden />
        In ritardo
      </span>
      {showToday && (
        <span className="flex items-center gap-1">
          <span className="h-3 w-0.5 bg-amber" aria-hidden />
          Oggi
        </span>
      )}
      <span>Parte piena: avanzamento</span>
    </div>
  );
}

function Timeline({ list, filters, zoom, onZoom, now }: { list: Activity[]; filters: ScheduleFilters; zoom: ScheduleZoom; onZoom: (z: ScheduleZoom) => void; now: Date }) {
  const axis = buildAxis(list, filters.range);
  const dayW = DAY_WIDTH[zoom];
  const todayOffset = axis ? daysBetween(axis.start, now) : -1;
  const showToday = axis !== null && todayOffset >= 0 && todayOffset < axis.days;
  const axisStart = axis?.start;
  const scroller = useRef<HTMLDivElement>(null);
  // All'apertura e al cambio di zoom porta «Oggi» in vista (se è dentro l'asse).
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    el.scrollLeft = dayW && showToday ? Math.max(0, todayOffset * dayW - (el.clientWidth - LABEL_W) / 3) : 0;
  }, [dayW, showToday, todayOffset, axisStart]);
  if (!axis) return null;
  const { months, marks } = buildTicks(axis, zoom);
  const trackW = dayW ? axis.days * dayW : undefined;
  const pct = (days: number) => `${(days / axis.days) * 100}%`;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex gap-1 rounded-lg border bg-muted/40 p-1" role="group" aria-label="Zoom">
          {ZOOMS.map((z) => (
            <Button key={z.key} type="button" size="sm" variant={zoom === z.key ? "default" : "ghost"} aria-pressed={zoom === z.key} onClick={() => onZoom(z.key)}>
              {z.label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground tabular">
          {formatDate(axis.start)} – {formatDate(addDays(parseISO(axis.start), axis.days - 1))}
        </p>
      </div>
      <div ref={scroller} className="overflow-x-auto rounded-md border" tabIndex={0} role="region" aria-label="Cronoprogramma, scorri in orizzontale">
        <div className="relative" style={{ width: trackW ? LABEL_W + trackW : undefined, minWidth: trackW ? undefined : LABEL_W + 360 }}>
          {/* intestazione: mesi e giorni */}
          <div className="sticky top-0 z-20 flex border-b bg-card">
            <div className="sticky left-0 z-30 shrink-0 border-r bg-card px-3 py-2 text-xs font-medium text-muted-foreground" style={{ width: LABEL_W }}>
              Attività
            </div>
            <div className="relative h-12 flex-1" style={trackW ? { width: trackW } : undefined}>
              {months.map((m) => (
                <div
                  key={m.label}
                  className="absolute top-0 h-6 truncate border-l px-1.5 text-xs leading-6 font-medium text-navy capitalize"
                  style={{ left: pct(m.offset), width: pct(m.span) }}
                >
                  {formatDate(`${m.label}-01`, dayW ? (m.span * dayW > 90 ? "MMMM yyyy" : "MMM") : m.span / axis.days > 0.2 ? "MMMM yyyy" : "MMM")}
                </div>
              ))}
              {marks.map((m) => (
                <div key={m.offset} className="absolute bottom-0 flex h-6 flex-col items-center justify-center text-[0.6875rem] leading-3 text-muted-foreground tabular" style={{ left: pct(m.offset), width: dayW ? dayW * (zoom === "mese" ? 7 : 1) : undefined }}>
                  <span>{m.label}</span>
                  {m.sub && <span className="opacity-70">{m.sub}</span>}
                </div>
              ))}
            </div>
          </div>
          {/* linea Oggi, dietro la colonna fissa dei nomi */}
          {showToday && (
            <div className="pointer-events-none absolute inset-y-0 z-10" style={{ left: LABEL_W, right: 0 }} aria-hidden>
              <span className="absolute inset-y-0 w-0.5 bg-amber" style={{ left: `calc(${pct(todayOffset)} + ${dayW ? dayW / 2 : 0}px)` }} />
              <span className="absolute top-12 ml-0.5 rounded-sm bg-amber px-1 text-[0.625rem] leading-4 font-semibold text-white" style={{ left: `calc(${pct(todayOffset)} + ${dayW ? dayW / 2 : 0}px)` }}>
                Oggi
              </span>
            </div>
          )}
          <ul>
            {list.map((a) => {
              const late = isActivityLate(a, now);
              const place = barPlacement(a, axis);
              return (
                <li key={a.id} className={cn("flex border-b last:border-b-0", late && "bg-danger/5")}>
                  <div className="sticky left-0 z-20 shrink-0 border-r bg-card px-3 py-2" style={{ width: LABEL_W }}>
                    <p className="truncate text-[0.8125rem] font-medium text-foreground" title={a.title}>
                      {a.title}
                    </p>
                    <p className="truncate text-xs text-muted-foreground tabular">
                      {formatDate(a.startDate, "dd/MM")} – {formatDate(a.dueDate, "dd/MM")}
                      {late && <span className="font-medium text-danger"> · in ritardo</span>}
                    </p>
                  </div>
                  <div className="relative min-h-12 flex-1" style={trackW ? { width: trackW } : undefined}>
                    {place && (
                      <div
                        className={cn("absolute top-1/2 h-5 -translate-y-1/2 overflow-hidden rounded-sm", late && "ring-2 ring-danger ring-offset-1")}
                        style={{ left: pct(place.offset), width: pct(place.span), minWidth: 6 }}
                        title={`${a.title}: ${ACTIVITY_STATUS[a.status].label}, ${a.progress}%${late ? ", in ritardo" : ""}`}
                      >
                        <div className={cn("h-full opacity-35", BAR_BY_STATUS[a.status])} />
                        <div className={cn("absolute inset-y-0 left-0", BAR_BY_STATUS[a.status])} style={{ width: `${a.progress}%` }} />
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      <Legend showToday={showToday} />
    </div>
  );
}

function CardList({ list, now }: { list: Activity[]; now: Date }) {
  const db = useDb();
  return (
    <>
      <ul className="space-y-2">
        {list.map((a) => {
          const late = isActivityLate(a, now);
          return (
            <li key={a.id} className={cn("rounded-lg border bg-card p-3", late && "border-danger/50 bg-danger/5")}>
              <div className="flex items-start justify-between gap-2">
                <p className="min-w-0 text-sm font-semibold break-words text-navy">{a.title}</p>
                <StatusBadge def={ACTIVITY_STATUS[a.status]} />
              </div>
              <p className="mt-1 text-xs text-muted-foreground tabular">
                {formatDate(a.startDate)} – {formatDate(a.dueDate)}
                {late && <span className="font-medium text-danger"> · in ritardo</span>}
              </p>
              <p className="text-xs text-muted-foreground">
                {a.assigneeId ? employeeName(db, a.assigneeId) : "Non assegnata"} · Priorità {PRIORITY[a.priority].label.toLowerCase()}
              </p>
              <div className="flex items-center gap-2 pt-2">
                <ProgressBar value={a.progress} tone={a.status === "bloccata" ? "danger" : "navy"} className="flex-1" label={`Avanzamento ${a.title}`} />
                <span className="text-xs font-medium tabular">{a.progress}%</span>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="mt-3">
        <Legend showToday={false} />
      </div>
    </>
  );
}
