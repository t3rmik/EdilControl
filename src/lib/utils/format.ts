import { format, formatDistanceToNowStrict, parseISO } from "date-fns";
import { it } from "date-fns/locale";
import { UNIT } from "@/config/labels";
import type { Unit } from "@/types/domain";

const eur = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });
const eurCompact = new Intl.NumberFormat("it-IT", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});

/**
 * Formattatori numerici riutilizzati: `toLocaleString` ne crea uno nuovo a ogni chiamata
 * (centinaia per tabella). Stesso risultato, creato una sola volta per combinazione di decimali.
 */
const numberFormats = new Map<string, Intl.NumberFormat>();
function nf(maximumFractionDigits: number, minimumFractionDigits?: number): Intl.NumberFormat {
  const key = `${maximumFractionDigits}:${minimumFractionDigits ?? ""}`;
  let f = numberFormats.get(key);
  if (!f) {
    f = new Intl.NumberFormat("it-IT", minimumFractionDigits === undefined ? { maximumFractionDigits } : { maximumFractionDigits, minimumFractionDigits });
    numberFormats.set(key, f);
  }
  return f;
}

/** `null` (costo non visibile per il ruolo) e valori non finiti diventano «—». */
export function formatCurrency(value: number | null, opts?: { compact?: boolean }): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (opts?.compact) {
    if (Math.abs(value) >= 1_000_000) return `${nf(2).format(value / 1_000_000)} mln €`;
    if (Math.abs(value) >= 10_000) return `${nf(1).format(value / 1000)} mila €`;
    return eurCompact.format(value);
  }
  return eur.format(value);
}

export function formatNumber(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return "—";
  return nf(decimals, 0).format(value);
}

export function formatPercent(value: number, decimals = 0): string {
  if (!Number.isFinite(value)) return "—";
  return `${nf(decimals).format(value)}%`;
}

export function formatQty(value: number, unit: Unit): string {
  const u = UNIT[unit];
  return `${formatNumber(value, u.decimals)} ${u.short}`;
}

function toDate(value: string | Date): Date {
  return typeof value === "string" ? parseISO(value) : value;
}

export function formatDate(value: string | Date | null | undefined, pattern = "dd/MM/yyyy"): string {
  if (!value) return "—";
  const d = toDate(value);
  if (Number.isNaN(d.getTime())) return "—";
  return format(d, pattern, { locale: it });
}

export function formatDateLong(value: string | Date | null | undefined): string {
  return formatDate(value, "d MMMM yyyy");
}

export function formatDateTime(value: string | Date | null | undefined): string {
  return formatDate(value, "dd/MM/yyyy HH:mm");
}

export function formatRelative(value: string | Date | null | undefined, now: Date = new Date()): string {
  if (!value) return "—";
  const d = toDate(value);
  if (Math.abs(now.getTime() - d.getTime()) < 60_000) return "adesso";
  return formatDistanceToNowStrict(d, { locale: it, addSuffix: true });
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${nf(0).format(bytes / 1024)} KB`;
  return `${nf(1).format(bytes / 1024 / 1024)} MB`;
}

export function initials(fullName: string): string {
  return fullName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

const GENERATED_AT = new Intl.DateTimeFormat("it-IT", {
  timeZone: "Europe/Rome",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/**
 * «Generato il gg/mm/aaaa hh:mm» sui documenti stampati, sempre nell'ora italiana (Europe/Rome, ora legale
 * compresa) qualunque sia il fuso del dispositivo.
 */
export function formatGeneratedAt(date: Date): string {
  const parts = Object.fromEntries(GENERATED_AT.formatToParts(date).map((p) => [p.type, p.value]));
  return `Generato il ${parts.day}/${parts.month}/${parts.year} ${parts.hour}:${parts.minute}`;
}
