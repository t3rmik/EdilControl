import type { DemoDatabase, ID, ISODate, ISODateTime, MovementSourceType, ReportMaterialLine } from "@/types/domain";
import { roundQty } from "@/lib/domain/core";
import { toISODate } from "@/lib/utils/dates";

/**
 * Controlli sul possibile DOPPIO SCARICO di materiale verso un cantiere.
 *
 * PROTEZIONI EFFETTIVE (bloccano, nei servizi di dominio):
 * - chiave di idempotenza su ogni movimento (consegne, ricevimenti, consumi, scarichi manuali, righe di
 *   rapportino): un doppio clic o un reinvio non crea un secondo movimento;
 * - la consegna di una richiesta non supera il residuo approvato (approvato − consegnato − chiuso);
 * - il reinvio di un rapportino registra solo la differenza rispetto a quanto già scaricato;
 * - un lavoro registrato dall'operaio entra in un solo rapportino e la sua conferma non scarica nulla;
 * - un reso dal cantiere non supera quanto uscito verso quel cantiere.
 *
 * AVVISI (questo modulo, non bloccano): segnalano coincidenze nei dati, non certezze. Il modello non ha
 * una giacenza presso il cantiere: uno «Scarico per cantiere» significa sia «consegnato» (richieste,
 * scarichi manuali) sia «usato» («Materiale usato», rapportino «Dal magazzino»), e l'uso del materiale già
 * consegnato si dichiara solo con le righe «Già presente in cantiere». Quindi i dati NON bastano per dire
 * se due scarichi riguardano lo stesso materiale: il doppio scarico non è risolto, è solo segnalato.
 *
 * Sola lettura: nessuna modifica al database.
 */

/** Scarichi che portano materiale in cantiere senza dire che è stato usato. */
const DELIVERY_SOURCES: readonly MovementSourceType[] = ["richiesta", "manuale"];

export interface DirectUnloadOverlap {
  /** Quantità totale scaricata con «Materiale usato» per prodotto, cantiere e giorno. */
  quantity: number;
  /** Numero di scarichi «Materiale usato» che coincidono. */
  count: number;
}

export interface DirectUnloadCheckInput {
  siteId: ID;
  date: ISODate;
  materials: ReadonlyArray<Pick<ReportMaterialLine, "id" | "productId" | "source" | "movementId">>;
}

/**
 * Restituisce, per ogni riga "Dal magazzino" non ancora scaricata dal rapportino, gli scarichi
 * «Materiale usato» dello stesso prodotto, nello stesso cantiere e nella stessa data (giorno locale).
 * Le righe senza coincidenze non compaiono nella mappa.
 */
export function directUnloadOverlaps(db: Pick<DemoDatabase, "movements">, input: DirectUnloadCheckInput): Map<ID, DirectUnloadOverlap> {
  const result = new Map<ID, DirectUnloadOverlap>();
  if (!input.siteId || !input.date) return result;

  const byProduct = new Map<ID, DirectUnloadOverlap>();
  for (const m of db.movements) {
    if (m.sourceType !== "consumo" || m.type !== "scarico_cantiere" || m.siteId !== input.siteId) continue;
    if (toISODate(new Date(m.occurredAt)) !== input.date) continue;
    const prev = byProduct.get(m.productId) ?? { quantity: 0, count: 0 };
    byProduct.set(m.productId, { quantity: prev.quantity + m.quantity, count: prev.count + 1 });
  }
  if (byProduct.size === 0) return result;

  for (const line of input.materials) {
    // Le righe già scaricate dal rapportino hanno prodotto e provenienza bloccati: nessun avviso.
    if ((line.source !== "magazzino" && line.source !== "affidato") || line.movementId || !line.productId) continue;
    const hit = byProduct.get(line.productId);
    if (hit) result.set(line.id, hit);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Materiale consegnato al cantiere e non ancora dichiarato come usato
// ---------------------------------------------------------------------------

export interface SiteDeliveredBalance {
  /** Consegnato al cantiere con richieste e scarichi manuali, al netto dei resi al magazzino. */
  delivered: number;
  /** Indicato nei rapportini come «Già presente in cantiere» (bozze escluse). */
  declaredUsed: number;
  /** Consegnato e non ancora indicato come usato: i dati non dicono che fine abbia fatto. */
  unaccounted: number;
  /** Data dell'ultima consegna, se c'è. */
  lastDeliveryAt: ISODateTime | null;
}

/**
 * Saldo «consegnato ma non dichiarato usato» di un articolo in un cantiere. È una stima, non una giacenza:
 * non conosce sfridi, spostamenti tra cantieri o materiale usato senza rapportino.
 * `excludeReportId` esclude il rapportino in modifica; `extraDeclaredUsed` aggiunge le sue righe «Già presente».
 */
export function siteDeliveredBalance(
  db: Pick<DemoDatabase, "movements" | "dailyReports">,
  siteId: ID,
  productId: ID,
  opts: { excludeReportId?: ID | null; extraDeclaredUsed?: number } = {},
): SiteDeliveredBalance {
  let delivered = 0;
  let lastDeliveryAt: ISODateTime | null = null;
  for (const m of db.movements) {
    if (m.siteId !== siteId || m.productId !== productId) continue;
    if (m.type === "scarico_cantiere" && DELIVERY_SOURCES.includes(m.sourceType)) {
      delivered += m.quantity;
      if (!lastDeliveryAt || m.occurredAt > lastDeliveryAt) lastDeliveryAt = m.occurredAt;
    } else if (m.type === "reso_cantiere" && m.sourceType !== "rapportino") {
      // I resi da rapportino correggono un consumo dichiarato, non una consegna.
      delivered -= m.quantity;
    }
  }
  let declaredUsed = opts.extraDeclaredUsed ?? 0;
  for (const r of db.dailyReports) {
    if (r.siteId !== siteId || r.status === "bozza" || r.id === opts.excludeReportId) continue;
    for (const l of r.materials) if (l.source === "cantiere" && l.productId === productId) declaredUsed += l.quantity;
  }
  delivered = Math.max(0, roundQty(delivered));
  declaredUsed = roundQty(declaredUsed);
  return { delivered, declaredUsed, unaccounted: Math.max(0, roundQty(delivered - declaredUsed)), lastDeliveryAt };
}

/**
 * Per ogni riga «Dal magazzino» non ancora scaricata del rapportino: il saldo consegnato e non dichiarato usato
 * dello stesso articolo nel cantiere, quando è maggiore di zero. Le righe «Già presente in cantiere» del
 * rapportino in modifica contano come uso dichiarato.
 */
export function deliveredNotDeclaredForLines(
  db: Pick<DemoDatabase, "movements" | "dailyReports">,
  input: {
    siteId: ID;
    reportId?: ID | null;
    materials: ReadonlyArray<Pick<ReportMaterialLine, "id" | "productId" | "source" | "movementId" | "quantity">>;
  },
): Map<ID, SiteDeliveredBalance> {
  const result = new Map<ID, SiteDeliveredBalance>();
  if (!input.siteId) return result;
  const cache = new Map<ID, SiteDeliveredBalance>();
  for (const line of input.materials) {
    if ((line.source !== "magazzino" && line.source !== "affidato") || line.movementId || !line.productId) continue;
    let balance = cache.get(line.productId);
    if (!balance) {
      const onSite = input.materials
        .filter((l) => l.source === "cantiere" && l.productId === line.productId && Number.isFinite(l.quantity))
        .reduce((s, l) => s + l.quantity, 0);
      balance = siteDeliveredBalance(db, input.siteId, line.productId, { excludeReportId: input.reportId, extraDeclaredUsed: onSite });
      cache.set(line.productId, balance);
    }
    if (balance.unaccounted > 0) result.set(line.id, balance);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Avvisi per «Materiale usato» e per gli scarichi/consegne verso un cantiere
// ---------------------------------------------------------------------------

export interface ReportUnloadOnDay {
  quantity: number;
  /** Numeri dei rapportini che indicano l'articolo «Dal magazzino» in quel giorno. */
  reports: string[];
}

/** Rapportini dello stesso cantiere e giorno che indicano l'articolo «Dal magazzino» (anche bozze: lo scaricheranno all'invio). */
export function reportUnloadsOnDay(db: Pick<DemoDatabase, "dailyReports">, siteId: ID, productId: ID, date: ISODate): ReportUnloadOnDay | null {
  let quantity = 0;
  const reports: string[] = [];
  for (const r of db.dailyReports) {
    if (r.siteId !== siteId || r.date !== date) continue;
    const lines = r.materials.filter((l) => (l.source === "magazzino" || l.source === "affidato") && l.productId === productId);
    if (!lines.length) continue;
    quantity += lines.reduce((s, l) => s + l.quantity, 0);
    reports.push(r.number);
  }
  return reports.length ? { quantity: roundQty(quantity), reports } : null;
}

/**
 * Scarichi verso il cantiere registrati FUORI dalla richiesta (scarichi manuali e «Materiale usato») dalla data
 * indicata in poi: prima di consegnare una richiesta, possono indicare che il materiale è già arrivato.
 */
export function otherUnloadsSince(db: Pick<DemoDatabase, "movements">, siteId: ID, productId: ID, since: ISODate): { quantity: number; count: number } | null {
  let quantity = 0;
  let count = 0;
  for (const m of db.movements) {
    if (m.type !== "scarico_cantiere" || m.siteId !== siteId || m.productId !== productId) continue;
    if (m.sourceType !== "manuale" && m.sourceType !== "consumo") continue;
    if (toISODate(new Date(m.occurredAt)) < since) continue;
    quantity += m.quantity;
    count += 1;
  }
  return count ? { quantity: roundQty(quantity), count } : null;
}
