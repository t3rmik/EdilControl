import { addDays, endOfMonth, format, parseISO, startOfMonth } from "date-fns";
import type { Activity, ActivityStatus, ISODate, Priority } from "@/types/domain";
import { daysBetween, isPastDate, toISODate } from "@/lib/utils/dates";

/**
 * Cronoprogramma del cantiere: regole pure (nessun accesso ai dati, nessuna scrittura).
 * Il filtro lavora solo sulle attività già visibili all'utente: non allarga mai il perimetro.
 */

export type ScheduleZoom = "settimana" | "mese" | "tutto";
export type RangeShortcut = "oggi" | "30g" | "mese" | "tutto";
export type StatusFilter = "all" | ActivityStatus | "in_ritardo";

export const ALL = "all";
export const UNASSIGNED = "none";

/** Intervallo di date: un estremo vuoto significa «senza limite». */
export interface DateRange {
  from: ISODate | "";
  to: ISODate | "";
}

export interface ScheduleFilters {
  range: DateRange;
  /** `all`, `none` (non assegnata) oppure l'id del responsabile. */
  assignee: string;
  status: StatusFilter;
  priority: "all" | Priority;
}

export const NO_RANGE: DateRange = { from: "", to: "" };

export const EMPTY_FILTERS: ScheduleFilters = { range: NO_RANGE, assignee: ALL, status: ALL, priority: ALL };

/** «In ritardo»: non completata e con la scadenza già passata (la scadenza di oggi non è ancora in ritardo). */
export function isActivityLate(a: Pick<Activity, "status" | "dueDate">, now: Date): boolean {
  return a.status !== "completata" && isPastDate(a.dueDate, now);
}

/** Intervallo scelto da una scorciatoia (estremi inclusi). */
export function shortcutRange(key: RangeShortcut, now: Date): DateRange {
  switch (key) {
    case "oggi":
      return { from: toISODate(now), to: toISODate(now) };
    case "30g":
      return { from: toISODate(now), to: toISODate(addDays(now, 29)) };
    case "mese":
      return { from: toISODate(startOfMonth(now)), to: toISODate(endOfMonth(now)) };
    default:
      return NO_RANGE;
  }
}

export function sameRange(a: DateRange, b: DateRange): boolean {
  return a.from === b.from && a.to === b.to;
}

/** L'attività si sovrappone all'intervallo se inizia prima della fine e finisce dopo l'inizio (estremi inclusi). */
export function overlapsRange(a: Pick<Activity, "startDate" | "dueDate">, range: DateRange): boolean {
  if (range.from && a.dueDate < range.from) return false;
  if (range.to && a.startDate > range.to) return false;
  return true;
}

export function activeFilterCount(f: ScheduleFilters): number {
  return (f.range.from || f.range.to ? 1 : 0) + (f.assignee !== ALL ? 1 : 0) + (f.status !== ALL ? 1 : 0) + (f.priority !== ALL ? 1 : 0);
}

/** Filtri combinabili (tutti devono essere soddisfatti). */
export function filterActivities(list: Activity[], f: ScheduleFilters, now: Date): Activity[] {
  return list.filter((a) => {
    if (!overlapsRange(a, f.range)) return false;
    if (f.assignee === UNASSIGNED ? a.assigneeId !== null : f.assignee !== ALL && a.assigneeId !== f.assignee) return false;
    if (f.status === "in_ritardo" ? !isActivityLate(a, now) : f.status !== ALL && a.status !== f.status) return false;
    if (f.priority !== ALL && a.priority !== f.priority) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Asse temporale
// ---------------------------------------------------------------------------

/** Larghezza di un giorno in pixel; `null` = tutto il periodo adattato alla larghezza disponibile. */
export const DAY_WIDTH: Record<ScheduleZoom, number | null> = { settimana: 44, mese: 14, tutto: null };

export interface Axis {
  start: ISODate;
  /** Numero di giorni coperti (almeno 1). */
  days: number;
}

/** L'asse copre tutte le attività mostrate; un estremo scelto nell'intervallo di date lo restringe o lo allarga. */
export function buildAxis(list: Pick<Activity, "startDate" | "dueDate">[], range: DateRange): Axis | null {
  if (list.length === 0) return null;
  const minStart = list.reduce((m, a) => (a.startDate < m ? a.startDate : m), list[0].startDate);
  const maxEnd = list.reduce((m, a) => (a.dueDate > m ? a.dueDate : m), list[0].dueDate);
  const start = range.from || minStart;
  const end = range.to || maxEnd;
  const last = end < start ? start : end;
  return { start, days: daysBetween(start, last) + 1 };
}

/** Posizione di una barra in giorni dall'inizio dell'asse (ritagliata ai bordi); null se è fuori. */
export function barPlacement(a: Pick<Activity, "startDate" | "dueDate">, axis: Axis): { offset: number; span: number } | null {
  const from = Math.max(0, daysBetween(axis.start, a.startDate));
  const to = Math.min(axis.days - 1, daysBetween(axis.start, a.dueDate));
  if (to < from) return null;
  return { offset: from, span: to - from + 1 };
}

export interface AxisMonth {
  label: string;
  offset: number;
  span: number;
}
export interface AxisMark {
  label: string;
  sub?: string;
  offset: number;
}

/** Mesi (riga alta) e tacche (riga bassa): giorni in vista Settimana, lunedì in vista Mese, solo mesi in «Tutto». */
export function buildTicks(axis: Axis, zoom: ScheduleZoom): { months: AxisMonth[]; marks: AxisMark[] } {
  const months: AxisMonth[] = [];
  const marks: AxisMark[] = [];
  const first = parseISO(axis.start);
  for (let i = 0; i < axis.days; i++) {
    const d = addDays(first, i);
    const label = format(d, "yyyy-MM");
    const last = months[months.length - 1];
    if (last && last.label === label) last.span += 1;
    else months.push({ label, offset: i, span: 1 });
    if (zoom === "settimana") marks.push({ label: format(d, "d"), sub: ["D", "L", "M", "M", "G", "V", "S"][d.getDay()], offset: i });
    else if (zoom === "mese" && d.getDay() === 1) marks.push({ label: format(d, "d"), offset: i });
  }
  return { months, marks };
}
