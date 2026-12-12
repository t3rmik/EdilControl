"use client";

import { useMemo } from "react";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, CircleSlash, PackageX } from "lucide-react";
import type { DemoDatabase, StockMovement, Unit } from "@/types/domain";
import { isPurchaseMovement, movementScope, movementSign, type StockLevel, warehouseNameAt } from "@/lib/domain/inventory";
import { userName } from "@/lib/domain/core";
import { ceilToUnit } from "@/lib/domain/quantity";
import { useCurrentUser, useDb, usePermission } from "@/store/hooks";
import { formatQty } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import { TONE_CLASSES } from "@/components/shared/status-badge";
import type { Tone } from "@/config/labels";

export interface RouteOptions {
  /** Il nome del fornitore si mostra solo a chi gestisce i fornitori. */
  showSupplier?: boolean;
}

/** Descrizione testuale del percorso del movimento (da dove esce → dove entra). */
export function movementRoute(db: DemoDatabase, m: StockMovement, { showSupplier = true }: RouteOptions = {}): string {
  // Nome del magazzino alla data del movimento (storico delle rinomine, 0019).
  const wh = (id: string | null) => (id ? warehouseNameAt(db, id, m.occurredAt) ?? "Magazzino" : null);
  const site = m.siteId ? db.sites.find((s) => s.id === m.siteId)?.name ?? "Cantiere" : null;
  const supplier = showSupplier && m.supplierId ? db.suppliers.find((s) => s.id === m.supplierId)?.name ?? "Fornitore" : null;
  const from = wh(m.fromWarehouseId);
  const to = wh(m.toWarehouseId);
  switch (m.type) {
    case "scarico_cantiere":
      return `${from} → ${site ?? "cantiere"}`;
    case "reso_cantiere":
      return `${site ?? "Cantiere"} → ${to}`;
    case "acquisto":
      return `${supplier ?? "Fornitore"} → ${to}`;
    case "reso_fornitore":
      return `${from} → ${supplier ?? "fornitore"}`;
    case "trasferimento":
      return `${from} → ${to}`;
    case "rettifica":
      return from ? `${from} (diminuzione)` : `${to} (aumento)`;
    default:
      return to ?? from ?? "—";
  }
}

/** Direzione a parole: il simbolo resta decorativo, il testo è quello che leggono tutti. */
export function movementDirection(m: Pick<StockMovement, "fromWarehouseId" | "toWarehouseId">): "Entrata" | "Uscita" | "Spostamento" {
  const sign = movementSign(m);
  return sign > 0 ? "Entrata" : sign < 0 ? "Uscita" : "Spostamento";
}

/**
 * Quantità con il verso del movimento rispetto alla giacenza totale: «+» entrata, «−» uscita,
 * icona di spostamento per i trasferimenti (il totale non cambia). Il verso è anche scritto per i lettori di schermo.
 */
export function SignedQty({ m, unit, className }: { m: StockMovement; unit: Unit; className?: string }) {
  const sign = movementSign(m);
  return (
    <span className={cn("inline-flex items-center gap-1 font-medium tabular whitespace-nowrap", sign > 0 && "text-success", sign < 0 && "text-danger", sign === 0 && "text-navy", className)}>
      <span className="sr-only">{movementDirection(m)}: </span>
      {sign === 0 ? <ArrowLeftRight className="size-3.5 shrink-0" aria-hidden /> : <span aria-hidden>{sign > 0 ? "+" : "−"}</span>}
      {formatQty(m.quantity, unit)}
    </span>
  );
}

const LEVEL: Record<StockLevel, { label: string; tone: Tone; icon: typeof AlertTriangle }> = {
  esaurito: { label: "Esaurito", tone: "danger", icon: PackageX },
  sotto_scorta: { label: "Sotto scorta", tone: "warning", icon: AlertTriangle },
  disponibile: { label: "Disponibile", tone: "success", icon: CheckCircle2 },
  non_attivo: { label: "Non attivo", tone: "neutral", icon: CircleSlash },
};

export const STOCK_LEVEL_LABEL: Record<StockLevel, string> = {
  esaurito: LEVEL.esaurito.label,
  sotto_scorta: LEVEL.sotto_scorta.label,
  disponibile: LEVEL.disponibile.label,
  non_attivo: LEVEL.non_attivo.label,
};

export const STOCK_LEVEL_TONE: Record<StockLevel, Tone> = {
  esaurito: "danger",
  sotto_scorta: "warning",
  disponibile: "success",
  non_attivo: "neutral",
};

/** Stato della scorta: icona + testo su fondo tenue (mai solo colore), stesso aspetto di StatusBadge. */
export function StockLevelBadge({ level, className }: { level: StockLevel; className?: string }) {
  const def = LEVEL[level];
  const Icon = def.icon;
  return (
    <span
      className={cn(
        "inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-2 text-xs font-medium whitespace-nowrap ring-1 ring-inset",
        TONE_CLASSES[def.tone],
        className,
      )}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden />
      {def.label}
    </span>
  );
}

/**
 * Quantità proposta per tornare alla scorta minima, tenendo conto di ciò che arriva dagli ordini e di ciò che è
 * già promesso ai cantieri. È solo un suggerimento precompilato: chi ordina o richiede la conferma o la cambia.
 */
export function suggestedReorder(product: { minStock: number; unit: Unit }, total: number, incoming: number, committed: number): number {
  const need = product.minStock - (total + incoming - committed);
  if (need <= 0) return 0;
  // Per eccesso alla precisione dell'unità: la proposta deve essere una quantità registrabile.
  return ceilToUnit(need, product.unit);
}

/**
 * Prossima azione su un articolo da riordinare, secondo il ruolo: il titolare prepara un ordine (bozza da
 * confermare), il capocantiere chiede il materiale con una richiesta. Nulla viene creato in automatico.
 */
export function reorderAction(
  can: (p: "orders.manage" | "requests.create") => boolean,
  productId: string,
  quantity: number,
): { href: string; label: string; kind: "ordine" | "richiesta" } | null {
  const q = quantity > 0 ? `&quantita=${quantity}` : "";
  if (can("orders.manage")) return { href: `/acquisti/nuovo?prodotto=${productId}${q}`, label: "Prepara ordine", kind: "ordine" };
  if (can("requests.create")) return { href: `/richieste/nuova?prodotto=${productId}${q}`, label: "Richiedi materiale", kind: "richiesta" };
  return null;
}

export interface MovementView {
  /**
   * Movimenti che l'utente può vedere. Per chi non segue tutti i cantieri quelli degli altri cantieri sono esclusi
   * (non mascherati): da qui partono elenchi, filtri, conteggi, date ed esportazioni.
   */
  movements: StockMovement[];
  /** Vero solo per chi vede tutti i movimenti: solo allora si mostra il saldo progressivo («Totale dopo»). */
  all: boolean;
  route: (m: StockMovement) => string;
  author: (m: StockMovement) => string;
  /** Causale e documento; per acquisti e resi al fornitore solo a chi gestisce i fornitori. */
  detail: (m: StockMovement) => string;
  /** Vero quando causale e documento del movimento non si mostrano all'utente. */
  detailHidden: (m: StockMovement) => boolean;
  showSupplier: boolean;
}

/** Testo al posto di causale e documento di acquisti e resi al fornitore per chi non gestisce i fornitori. */
export const PURCHASE_DETAIL_HIDDEN = "Dati dell'acquisto riservati al titolare";

/**
 * Come l'utente corrente vede i movimenti (vedi `movementScope`): il titolare tutti; il capocantiere i movimenti
 * interni del magazzino e quelli dei propri cantieri, mentre quelli degli altri cantieri non compaiono affatto.
 * Nomi dei fornitori, causali e documenti degli acquisti si mostrano solo a chi gestisce i fornitori.
 */
export function useMovementView(): MovementView {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const showSupplier = can("suppliers.manage");
  return useMemo(() => {
    const scope = movementScope(db, user);
    const detailHidden = (m: StockMovement) => !showSupplier && isPurchaseMovement(m);
    return {
      movements: scope.all ? db.movements : db.movements.filter(scope.canSee),
      all: scope.all,
      showSupplier,
      detailHidden,
      route: (m) => movementRoute(db, m, { showSupplier }),
      author: (m) => userName(db, m.userId),
      // Il riferimento documento si ripete solo se la causale non lo contiene già (es. "Consegna richiesta RIC-…").
      detail: (m) =>
        detailHidden(m)
          ? PURCHASE_DETAIL_HIDDEN
          : [m.reason, m.documentRef && !m.reason.includes(m.documentRef) ? m.documentRef : ""].filter(Boolean).join(" · ") || "—",
    };
  }, [db, user, showSupplier]);
}
