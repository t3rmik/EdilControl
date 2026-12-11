import { eventSeqOf, withEvent } from "@/features/worker/service";
import type { DailyReport, DemoDatabase, ID, PhotoRecord, ReportMaterialLine, ReportReturnRegularization } from "@/types/domain";
import { reportDraftSchema, reportSchema, type ReportInput } from "@/lib/validation/schemas";
import {
  type Action,
  type ActionContext,
  DomainError,
  addAudit,
  addNotification,
  assertCan,
  assertSiteAccess,
  findOrThrow,
  guard,
  iso,
  nextNumber,
  ok,
  replaceById,
  userName,
} from "@/lib/domain/core";
import { applyMovements, isPermanentWarehouse, type MovementDraft } from "@/lib/domain/inventory";
import { parseInput } from "@/lib/domain/parse";
import { assertQuantity } from "@/lib/domain/quantity";
import { availabilityOf, knownEmployee } from "@/lib/domain/people";
import { canConsumeFrom, reportScope } from "@/lib/domain/allowed-sources";
import { formatQty } from "@/lib/utils/format";

/** Metadati di una foto allegata nel form (il file è già in IndexedDB). */
export interface PhotoMeta {
  id: ID;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  caption: string;
  takenAt: string;
}

const EDITABLE: DailyReport["status"][] = ["bozza", "respinto"];

function ensureEditable(db: DemoDatabase, report: DailyReport, user: Parameters<Action<unknown>>[2]["user"]) {
  if (!EDITABLE.includes(report.status)) {
    throw new DomainError("Il rapportino è già stato inviato: non è più modificabile.");
  }
  if (user.role !== "admin" && report.authorId !== user.id) {
    throw new DomainError("Solo l'autore può modificare il rapportino.");
  }
  assertSiteAccess(db, user, report.siteId);
}

/** Prefisso della chiave operazione dei movimenti di una riga materiali. */
const lineKey = (reportId: ID, lineId: ID) => `report:${reportId}:line:${lineId}`;

export interface PostedLine {
  productId: ID;
  /** Magazzino d'origine del primo scarico (dove torna un reso di rettifica). */
  warehouseId: ID;
  /** Chi ha usato il materiale, dal primo scarico (`null` per gli scarichi precedenti alla migrazione 0017). */
  employeeId: ID | null;
  /** Primo scarico della riga (chiave `report:{rapportino}:line:{riga}`); `null` se manca (dati incoerenti). */
  baseId: ID | null;
  /** Quantità netta scaricata finora (scarichi − resi di rettifica). */
  net: number;
  /** Numero di movimenti già registrati per la riga (primo scarico + rettifiche). */
  count: number;
}

/**
 * Quantità già movimentate per ogni riga materiali di un rapportino, ricavate dai
 * movimenti di magazzino (unica fonte di verità): primo scarico più eventuali rettifiche.
 * Come `_report_line_state` (SQL): chiave esatta `report:{r}:line:{l}` oppure `…:rettifica:{n}`, mai un
 * confronto parziale; articolo, origine e persona vengono dal primo scarico.
 */
export function postedLines(db: DemoDatabase, reportId: ID): Map<ID, PostedLine> {
  const out = new Map<ID, PostedLine>();
  const prefix = `report:${reportId}:line:`;
  for (const m of db.movements) {
    if (m.sourceType !== "rapportino" || m.sourceId !== reportId) continue;
    if (!m.operationKey.startsWith(prefix)) continue;
    const rest = m.operationKey.slice(prefix.length);
    const lineId = rest.split(":")[0];
    // Solo le due forme esatte: primo scarico o rettifica numerata.
    if (!lineId || (rest !== lineId && !rest.startsWith(`${lineId}:rettifica:`))) continue;
    const sign = m.type === "reso_cantiere" ? -1 : 1;
    const cur = out.get(lineId) ?? { productId: m.productId, warehouseId: (m.fromWarehouseId ?? m.toWarehouseId) as ID, employeeId: null, baseId: null, net: 0, count: 0 };
    if (rest === lineId) {
      cur.baseId = m.id;
      cur.productId = m.productId;
      cur.warehouseId = (m.fromWarehouseId ?? m.toWarehouseId) as ID;
      cur.employeeId = m.employeeId ?? null;
    }
    cur.net = Math.round((cur.net + sign * m.quantity) * 1000) / 1000;
    cur.count += 1;
    out.set(lineId, cur);
  }
  return out;
}

/** Righe che scaricano dal magazzino all'invio: materiale affidato e righe storiche «dal magazzino». */
const stockLine = (m: Pick<ReportMaterialLine, "source">) => m.source === "affidato" || m.source === "magazzino";

/** Persone che possono comparire come «chi ha usato» in una riga: presenti del rapportino e il suo autore. */
function reportPeople(db: DemoDatabase, report: Pick<DailyReport, "workers" | "authorId">): Set<ID> {
  const out = new Set(report.workers.map((w) => w.employeeId));
  const author = db.users.find((u) => u.id === report.authorId);
  if (author?.employeeId) out.add(author.employeeId);
  return out;
}

/**
 * Nella modalità Supabase alcuni magazzini temporanei ammessi (la squadra di un presente, il furgone di un collega)
 * possono non essere leggibili: per quelle righe decide il server (`save_daily_report`, `submit_daily_report`).
 */
const serverDecides = (db: DemoDatabase, warehouseId: ID | null | undefined) =>
  db.stockLevels !== undefined && !!warehouseId && !db.warehouses.some((w) => w.id === warehouseId);

/** Righe del modulo normalizzate come le salva il server. */
function normalizedMaterials(v: ReportInput["materials"], previous: ReportMaterialLine[]): ReportMaterialLine[] {
  return v.map((m) => ({
    id: m.id,
    productId: m.productId,
    quantity: m.quantity,
    source: m.source,
    warehouseId: stockLine(m) ? m.warehouseId : null,
    employeeId: m.source === "affidato" ? (m.employeeId ?? null) : null,
    movementId: previous.find((c) => c.id === m.id)?.movementId ?? null,
  }));
}

/**
 * Collega al rapportino le registrazioni confermate degli operai usate per compilarlo e
 * scollega quelle tolte. Ogni registrazione può stare in un solo rapportino: il riferimento
 * impedisce importazioni duplicate (e quindi consumi o ore contati due volte).
 * Il collegamento non genera movimenti: gli scarichi avvengono solo all'invio del rapportino,
 * dalle righe materiali del rapportino stesso.
 */
function linkWorkEntries(db: DemoDatabase, report: DailyReport, ids: ID[], ctx: ActionContext): DemoDatabase {
  const wanted = [...new Set(ids)];
  if (wanted.length > 50) throw new DomainError("Troppi lavori collegati allo stesso rapportino.");
  for (const wid of wanted) {
    const entry = findOrThrow(db.workEntries, wid, "Registrazione dell'operaio");
    if (entry.reportId && entry.reportId !== report.id) {
      const other = db.dailyReports.find((r) => r.id === entry.reportId);
      throw new DomainError(`Il lavoro ${entry.number} è già stato usato nel rapportino ${other?.number ?? ""}.`.replace(" .", "."));
    }
    if (entry.status !== "verificato") throw new DomainError(`Il lavoro ${entry.number} non è confermato: confermalo prima di usarlo nel rapportino.`);
    if (entry.siteId !== report.siteId) throw new DomainError(`Il lavoro ${entry.number} riguarda un altro cantiere.`);
  }
  const now = iso(ctx.now);
  const keep = new Set(wanted);
  // 0018: eventi numerati con chiavi link:{lavoro}:{seq} / unlink:{lavoro}:{seq}; collegamento già in atto = nessun evento.
  const workEntries = db.workEntries.map((w) => {
    if (keep.has(w.id) && w.reportId !== report.id) {
      const seq = eventSeqOf(w) + 1;
      return withEvent({ ...w, reportId: report.id, updatedAt: now }, ctx, "usata_nel_rapportino", `link:${w.id}:${seq}`, `link:${w.id}:${report.id}`, report.number);
    }
    if (!keep.has(w.id) && w.reportId === report.id) {
      const seq = eventSeqOf(w) + 1;
      return withEvent({ ...w, reportId: null, updatedAt: now }, ctx, "scollegata_dal_rapportino", `unlink:${w.id}:${seq}`, `unlink:${w.id}:${report.id}`, report.number);
    }
    return w;
  });
  const linked = { ...report, workEntryIds: wanted };
  return { ...db, workEntries, dailyReports: replaceById(db.dailyReports, linked) };
}

const LEGACY_LINE_MESSAGE =
  "Una riga scaricata prima dell'aggiornamento del magazzino non si modifica e non si toglie più: per una correzione avvisa il titolare.";

/**
 * Riga storica: scaricata con una chiave precedente alla migrazione 0017 (i dati dimostrativi usano
 * `report:{r}:submit:{n}`). Il registro non la collega alla riga, quindi resta bloccata come prima
 * (come `_report_line_legacy`). Movimento non leggibile (modalità Supabase): decide il server.
 */
function isLegacyLine(db: DemoDatabase, reportId: ID, line: Pick<ReportMaterialLine, "id" | "movementId">): boolean {
  const mv = line.movementId ? db.movements.find((m) => m.id === line.movementId) : undefined;
  return !!mv && mv.operationKey !== lineKey(reportId, line.id);
}

/**
 * Regole delle righe materiali al salvataggio (come `save_daily_report`, migrazione 0017):
 * - di una riga già scaricata cambiano solo quantità o presenza: articolo, origine, magazzino e persona restano
 *   quelli dello scarico (per cambiarli si toglie la riga e se ne aggiunge una nuova);
 * - una riga «affidato» nuova o cambiata indica il magazzino temporaneo ammesso per QUESTO rapportino e chi ha
 *   usato il materiale, tra i presenti o l'autore;
 * - le righe storiche «dal magazzino» si salvano senza perdite: l'invio le rifiuta.
 */
function assertMaterialLines(
  db: DemoDatabase,
  ctx: ActionContext,
  report: Pick<DailyReport, "id" | "siteId" | "authorId" | "workers" | "materials">,
  previous: ReportMaterialLine[],
): void {
  const people = reportPeople(db, report);
  const seen = new Set<ID>();
  for (const old of previous) {
    if (old.movementId && !report.materials.some((m) => m.id === old.id) && isLegacyLine(db, report.id, old)) {
      throw new DomainError(LEGACY_LINE_MESSAGE);
    }
  }
  for (const m of report.materials) {
    if (seen.has(m.id)) throw new DomainError("Una riga materiale compare due volte.");
    seen.add(m.id);
    const old = previous.find((c) => c.id === m.id);
    if (old?.movementId) {
      if (old.productId !== m.productId || old.source !== m.source || (old.warehouseId ?? null) !== (m.warehouseId ?? null) || (old.employeeId ?? null) !== (m.employeeId ?? null)) {
        throw new DomainError("Di un materiale già scaricato si può cambiare solo la quantità: articolo, magazzino e persona restano quelli dello scarico. Per cambiarli togli la riga e aggiungine una nuova.");
      }
      if (old.quantity !== m.quantity && isLegacyLine(db, report.id, old)) throw new DomainError(LEGACY_LINE_MESSAGE);
      continue;
    }
    if (m.source !== "affidato") continue;
    const unchanged = old?.source === "affidato" && old.productId === m.productId && old.warehouseId === m.warehouseId && (old.employeeId ?? null) === (m.employeeId ?? null);
    if (unchanged) continue;
    if (!m.warehouseId) throw new DomainError("Indica da quale furgone, squadra o magazzino di cantiere arriva il materiale.");
    if (!m.employeeId) throw new DomainError("Indica chi ha usato il materiale.");
    if (!people.has(m.employeeId)) throw new DomainError("Chi ha usato il materiale deve essere tra i presenti del rapportino.");
    if (serverDecides(db, m.warehouseId)) continue;
    if (!canConsumeFrom(db, m.warehouseId, reportScope(ctx.user, report))) {
      throw new DomainError("Magazzino non ammesso per questo rapportino: scegli un furgone, una squadra o il magazzino del cantiere delle persone presenti.");
    }
  }
}

/**
 * Salva (crea o aggiorna) un rapportino in bozza. Delle righe materiali già scaricate
 * in un invio precedente restano bloccati prodotto, origine e magazzino; la quantità
 * può cambiare (o la riga essere rimossa): la differenza verrà registrata all'invio
 * come rettifica tracciabile, mai come secondo scarico.
 * Restituisce l'id del rapportino e gli id delle foto rimosse (da cancellare dallo storage).
 */
export const saveReportDraft: Action<
  {
    id?: ID;
    values: ReportInput;
    photos: PhotoMeta[];
    /**
     * Registrazioni degli operai usate per compilare il rapportino (elenco completo).
     * Assente = collegamenti invariati.
     */
    workEntryIds?: ID[];
    /**
     * Id del nuovo rapportino generato all'apertura del modulo (UUID). Un reinvio dopo un errore di rete usa lo
     * stesso id: se il rapportino esiste già (salvato dal server) diventa un aggiornamento, mai un doppione.
     */
    newId?: ID;
  },
  { id: ID; removedPhotoIds: ID[] }
> = (db, { id: givenId, values, photos, workEntryIds, newId }, ctx) =>
  guard(() => {
    const id = givenId ?? (newId && db.dailyReports.some((r) => r.id === newId) ? newId : undefined);
    assertCan(ctx.user, "reports.create");
    const v: ReportInput = parseInput(reportDraftSchema, values);
    assertSiteAccess(db, ctx.user, v.siteId);
    // Anche persone di altri cantieri (prestito) dall'elenco dei nomi: attività e organizzazione le verifica il server.
    for (const w of v.workers) {
      const known = knownEmployee(db, w.employeeId);
      if (!known) throw new DomainError("Dipendente non trovato: sceglilo dall'elenco.");
      if (known.employee && availabilityOf(known.employee) === "non_attivo") throw new DomainError(`${known.name} non è attivo: toglilo dai presenti.`);
    }
    // Materiali dal magazzino o già in cantiere: stessa precisione per unità dei movimenti.
    for (const m of v.materials) assertQuantity(m.quantity, findOrThrow(db.products, m.productId, "Prodotto"), { what: "La quantità usata" });

    let next = db;
    const now = iso(ctx.now);
    let report: DailyReport;

    if (id) {
      const current = findOrThrow(db.dailyReports, id, "Rapportino");
      ensureEditable(db, current, ctx.user);
      // Anche i movimenti di righe già tolte bloccano il cambio di cantiere (come `report_has_movements`).
      if (current.siteId !== v.siteId && (current.materials.some((m) => m.movementId) || postedLines(db, current.id).size > 0)) {
        throw new DomainError("Il cantiere non può essere cambiato: alcuni materiali sono già stati scaricati.");
      }
      // 0018 (guard_report_work_links): con lavori collegati il cantiere non cambia, nemmeno scollegandoli nello stesso salvataggio.
      if (current.siteId !== v.siteId && db.workEntries.some((w) => w.reportId === current.id)) {
        throw new DomainError("Il cantiere non può essere cambiato: il rapportino ha lavori degli operai collegati. Scollegali e salva, poi cambia cantiere.");
      }
      const materials = normalizedMaterials(v.materials, current.materials);
      assertMaterialLines(db, ctx, { ...current, ...v, materials }, current.materials);
      report = { ...current, ...v, materials, photoIds: photos.map((p) => p.id), updatedAt: now };
      next = { ...next, dailyReports: replaceById(next.dailyReports, report) };
    } else {
      let number: string;
      [next, number] = nextNumber(next, "rap", "RAP", ctx.now);
      const draft = {
        id: newId ?? ctx.newId(),
        number,
        ...v,
        materials: normalizedMaterials(v.materials, []).map((m) => ({ ...m, movementId: null })),
        authorId: ctx.user.id,
      };
      assertMaterialLines(db, ctx, draft, []);
      report = {
        ...draft,
        photoIds: photos.map((p) => p.id),
        status: "bozza",
        rejectionReason: "",
        submittedAt: null,
        reviewedAt: null,
        reviewedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      next = { ...next, dailyReports: [...next.dailyReports, report] };
    }

    // Sincronizza i metadati delle foto
    const keep = new Set(photos.map((p) => p.id));
    const removedPhotoIds = next.photos.filter((p) => p.reportId === report.id && !keep.has(p.id)).map((p) => p.id);
    const existing = new Map(next.photos.map((p) => [p.id, p]));
    const upserts: PhotoRecord[] = photos.map((p) => {
      const old = existing.get(p.id);
      return old
        ? { ...old, caption: p.caption, siteId: report.siteId }
        : {
            id: p.id,
            siteId: report.siteId,
            reportId: report.id,
            issueId: null,
            caption: p.caption,
            fileName: p.fileName,
            sizeBytes: p.sizeBytes,
            width: p.width,
            height: p.height,
            storage: "indexeddb",
            uploadedBy: ctx.user.id,
            takenAt: p.takenAt,
            createdAt: now,
          };
    });
    const upsertIds = new Set(upserts.map((p) => p.id));
    next = {
      ...next,
      photos: [...next.photos.filter((p) => !upsertIds.has(p.id) && !removedPhotoIds.includes(p.id)), ...upserts],
    };

    if (workEntryIds) next = linkWorkEntries(next, report, workEntryIds, ctx);

    next = addAudit(next, ctx, {
      action: id ? "rapportino.modificato" : "rapportino.creato",
      entityType: "daily_report",
      entityId: report.id,
      summary: `${id ? "Aggiornata" : "Creata"} la bozza del rapportino ${report.number}`,
    });
    return ok(next, { id: report.id, removedPhotoIds });
  });

/**
 * Invia il rapportino al titolare. In un'unica operazione atomica:
 * 1) valida il contenuto completo;
 * 2) scarica dal magazzino le righe "da magazzino" non ancora movimentate
 *    (chiave di idempotenza per riga: un nuovo invio non riscarica);
 * 3) aggiorna lo stato e notifica il titolare.
 */
/** Messaggio di conferma dell'invio, con scarichi e rettifiche registrati. */
export function submittedMessage(v: { movements: number; corrections: number }): string {
  const parts = [
    v.movements ? (v.movements === 1 ? "1 scarico di magazzino" : `${v.movements} scarichi di magazzino`) : "",
    v.corrections ? (v.corrections === 1 ? "1 rettifica dei consumi" : `${v.corrections} rettifiche dei consumi`) : "",
  ].filter(Boolean);
  return parts.length ? `Rapportino inviato · ${parts.join(" e ")} registrat${v.movements + v.corrections === 1 ? (v.movements ? "o" : "a") : "i"}` : "Rapportino inviato.";
}

export const submitReport: Action<{ id: ID }, { movements: number; corrections: number }> = (db, { id }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "reports.create");
    const report = findOrThrow(db.dailyReports, id, "Rapportino");
    ensureEditable(db, report, ctx.user);
    parseInput(reportSchema, report);
    const site = findOrThrow(db.sites, report.siteId, "Cantiere");
    for (const m of report.materials) assertQuantity(m.quantity, findOrThrow(db.products, m.productId, "Prodotto"), { what: "La quantità usata" });

    // Confronto con quanto già scaricato: si registra solo la differenza (come `submit_daily_report`, 0017).
    const posted = postedLines(db, report.id);
    const people = reportPeople(db, report);
    const scope = reportScope(ctx.user, report);
    const productName = (pid: ID) => db.products.find((p) => p.id === pid)?.name ?? "Articolo";
    const drafts: MovementDraft[] = [];
    const base = {
      siteId: report.siteId,
      documentRef: report.number,
      sourceType: "rapportino" as const,
      sourceId: report.id,
    };
    const wanted = new Map(report.materials.filter(stockLine).map((m) => [m.id, m]));
    for (const lineId of new Set([...wanted.keys(), ...posted.keys()])) {
      const line = wanted.get(lineId);
      const prev = posted.get(lineId);
      if (!prev) {
        // Primo scarico della riga: solo da materiale affidato, ammesso per questo rapportino.
        const name = productName(line!.productId);
        if (line!.movementId) {
          // Riga storica già scaricata da questo rapportino (chiave precedente alla 0017): nulla da fare.
          const mv = db.movements.find((m) => m.id === line!.movementId);
          if (!mv && db.stockLevels !== undefined) continue;
          if (mv && mv.sourceType === "rapportino" && mv.sourceId === report.id) continue;
          throw new DomainError(`«${name}»: la riga risulta collegata a un movimento che non le appartiene. Ricarica il rapportino.`);
        }
        if (line!.source === "magazzino") {
          throw new DomainError(`«${name}»: il prelievo diretto da un magazzino fisso non è più ammesso. Sostituisci la riga con materiale affidato (furgone, squadra o magazzino del cantiere).`);
        }
        if (!line!.warehouseId) throw new DomainError(`«${name}»: indica da quale furgone, squadra o magazzino di cantiere arriva il materiale.`);
        if (serverDecides(db, line!.warehouseId)) continue;
        const wh = db.warehouses.find((w) => w.id === line!.warehouseId);
        if (!wh) throw new DomainError(`«${name}»: magazzino non valido.`);
        if (!wh.active) throw new DomainError(`${wh.name} è chiuso: scegli un altro magazzino per «${name}».`);
        if (!canConsumeFrom(db, wh.id, scope)) throw new DomainError(`«${name}»: ${wh.name} non è tra i magazzini ammessi per questo rapportino.`);
        if (!line!.employeeId || !people.has(line!.employeeId)) throw new DomainError(`«${name}»: chi ha usato il materiale deve essere tra i presenti del rapportino.`);
        drafts.push({ ...base, productId: line!.productId, quantity: line!.quantity, type: "scarico_cantiere", fromWarehouseId: wh.id, employeeId: line!.employeeId, reason: `Materiali da rapportino ${report.number}`, operationKey: lineKey(report.id, lineId) });
        continue;
      }
      // Riga già registrata: articolo, origine e persona SOLO dai movimenti immutabili.
      const name = productName(prev.productId);
      if (!prev.baseId) throw new DomainError("Movimenti di una riga del rapportino incoerenti: contatta il titolare.");
      if (line && (line.productId !== prev.productId || (line.warehouseId ?? null) !== prev.warehouseId || (line.employeeId ?? null) !== prev.employeeId || (line.movementId ?? null) !== prev.baseId)) {
        throw new DomainError(`«${name}»: la riga non corrisponde più al suo scarico. Toglila e aggiungine una nuova.`);
      }
      const delta = Math.round(((line?.quantity ?? 0) - prev.net) * 1000) / 1000;
      if (delta === 0) continue;
      if (serverDecides(db, prev.warehouseId)) continue;
      const wh = db.warehouses.find((w) => w.id === prev.warehouseId);
      if (!wh) throw new DomainError(`«${name}»: magazzino d'origine non trovato.`);
      const key = `${lineKey(report.id, lineId)}:rettifica:${prev.count}`;
      if (delta > 0) {
        if (isPermanentWarehouse(wh)) {
          throw new DomainError(`«${name}» era stato prelevato da ${wh.name} (magazzino fisso): per usarne di più aggiungi una riga di materiale affidato.`);
        }
        if (!wh.active) throw new DomainError(`${wh.name}, da cui era uscito «${name}», è chiuso: per usarne di più aggiungi una riga da un magazzino aperto.`);
        if (!canConsumeFrom(db, wh.id, scope)) {
          throw new DomainError(`«${name}»: ${wh.name} non è più tra i magazzini ammessi per questo rapportino. Aggiungi una riga da un magazzino ammesso.`);
        }
        if (!prev.employeeId || !people.has(prev.employeeId)) {
          throw new DomainError(`«${name}»: chi lo aveva usato non è più tra i presenti. Aggiungi una riga nuova indicando chi ha usato il materiale.`);
        }
        drafts.push({ ...base, productId: prev.productId, quantity: delta, type: "scarico_cantiere", fromWarehouseId: wh.id, employeeId: prev.employeeId, reason: `Rettifica rapportino ${report.number}: +${delta}`, operationKey: key });
      } else {
        if (!wh.active) {
          const product = db.products.find((p) => p.id === prev.productId);
          throw new DomainError(
            `${wh.name}, da cui era uscito «${name}», è chiuso: il reso di ${product ? formatQty(-delta, product.unit) : -delta} non si può registrare. Avvisa il titolare: dalla scheda del rapportino userà «Regolarizza reso».`,
          );
        }
        drafts.push({ ...base, productId: prev.productId, quantity: -delta, type: "reso_cantiere", toWarehouseId: wh.id, employeeId: prev.employeeId, reason: `Rettifica rapportino ${report.number}: reso di ${-delta}`, operationKey: key });
      }
    }

    const res = applyMovements(db, drafts, ctx);
    if (!res.ok) return res;
    let next = res.db;
    const corrections = res.value.created.filter((mv) => mv.operationKey.includes(":rettifica:")).length;
    const all = [...res.value.created, ...res.value.skipped];
    const updated: DailyReport = {
      ...report,
      materials: report.materials.map((m) => {
        if (m.movementId) return m;
        const mv = all.find((x) => x.operationKey === lineKey(report.id, m.id));
        return mv ? { ...m, movementId: mv.id } : m;
      }),
      status: "inviato",
      rejectionReason: "",
      submittedAt: iso(ctx.now),
      updatedAt: iso(ctx.now),
    };
    next = { ...next, dailyReports: replaceById(next.dailyReports, updated) };
    next = addNotification(next, ctx, {
      type: "nuovo_rapportino",
      title: `Nuovo rapportino ${report.number}`,
      message: `${site.name} · inviato da ${userName(db, ctx.user.id)}`,
      href: `/rapportini/${report.id}`,
      audience: ["admin"],
      siteId: report.siteId,
    });
    next = addAudit(next, ctx, {
      action: "rapportino.inviato",
      entityType: "daily_report",
      entityId: report.id,
      summary: `Inviato il rapportino ${report.number}${res.value.created.length - corrections ? ` (scarichi di magazzino: ${res.value.created.length - corrections})` : ""}`,
    });
    if (corrections) {
      next = addAudit(next, ctx, {
        action: "rapportino.rettifica_consumi",
        entityType: "daily_report",
        entityId: report.id,
        summary: `Rettifica dei consumi del rapportino ${report.number}: ${corrections} moviment${corrections === 1 ? "o" : "i"} di correzione`,
      });
    }
    return ok(next, { movements: res.value.created.length - corrections, corrections });
  });

/** Riga con un reso bloccato dall'origine chiusa: quantità da regolarizzare e magazzino d'origine. */
export interface PendingReturn {
  lineId: ID;
  productId: ID;
  quantity: number;
  originWarehouseId: ID;
  employeeId: ID | null;
}

/**
 * Resi del rapportino che l'invio non può registrare perché il magazzino d'origine è chiuso (solo bozza o
 * respinto). Li regolarizza il titolare con `regularizeReportReturn`.
 */
export function pendingReturns(db: DemoDatabase, report: DailyReport): PendingReturn[] {
  if (!EDITABLE.includes(report.status)) return [];
  const out: PendingReturn[] = [];
  for (const [lineId, prev] of postedLines(db, report.id)) {
    if (!prev.baseId) continue;
    const line = report.materials.find((m) => m.id === lineId && stockLine(m));
    const delta = Math.round(((line?.quantity ?? 0) - prev.net) * 1000) / 1000;
    if (delta >= 0) continue;
    const origin = db.warehouses.find((w) => w.id === prev.warehouseId);
    if (!origin || origin.active) continue;
    out.push({ lineId, productId: prev.productId, quantity: -delta, originWarehouseId: prev.warehouseId, employeeId: prev.employeeId });
  }
  return out;
}

/**
 * «Regolarizza reso» (solo titolare, come `regularize_report_return`): il magazzino d'origine di una riga è
 * chiuso, quindi il reso calcolato dai movimenti va verso un magazzino aperto scelto dal titolare, con il motivo.
 * Articolo, quantità e utilizzatore vengono dal registro; la chiave del movimento è quella dell'invio
 * (`…:rettifica:{n}`): il reinvio successivo trova il netto allineato e non registra un secondo reso.
 * Stessa chiave e stesso contenuto = duplicato; contenuto diverso = errore.
 */
export const regularizeReportReturn: Action<
  { reportId: ID; lineId: ID; toWarehouseId: ID; quantity: number; reason: string; operationKey: string },
  { movementId: ID; quantity: number; duplicate: boolean }
> = (db, input, ctx) =>
  guard(() => {
    if (ctx.user.role !== "admin") throw new DomainError("Solo il titolare regolarizza i resi.");
    const reason = input.reason.trim().slice(0, 500);
    if (reason.length < 5) throw new DomainError("Scrivi il motivo della regolarizzazione (almeno 5 caratteri).");
    const key = `regolarizza:${input.operationKey}`;
    const previous = (db.reportReturnRegularizations ?? []).find((x) => x.operationKey === key);
    if (previous) {
      if (previous.reportId === input.reportId && previous.lineId === input.lineId && previous.toWarehouseId === input.toWarehouseId && previous.quantity === input.quantity && previous.reason === reason) {
        return ok(db, { movementId: previous.movementId, quantity: previous.quantity, duplicate: true as boolean }, { duplicate: true });
      }
      throw new DomainError("Questa regolarizzazione risulta già registrata con dati diversi: nulla è stato modificato.");
    }
    const report = findOrThrow(db.dailyReports, input.reportId, "Rapportino");
    if (!EDITABLE.includes(report.status)) throw new DomainError("Il rapportino è già stato inviato: nulla da regolarizzare.");
    const prev = postedLines(db, report.id).get(input.lineId);
    if (!prev || !prev.baseId) throw new DomainError("La riga non ha scarichi registrati: nulla da regolarizzare.");
    const line = report.materials.find((m) => m.id === input.lineId && stockLine(m));
    const delta = Math.round(((line?.quantity ?? 0) - prev.net) * 1000) / 1000;
    if (delta >= 0) throw new DomainError("Per questa riga non c'è un reso da regolarizzare.");
    const origin = findOrThrow(db.warehouses, prev.warehouseId, "Magazzino");
    if (origin.active) throw new DomainError(`${origin.name} è aperto: il reso si registra con l'invio del rapportino.`);
    if (input.quantity !== -delta) throw new DomainError(`La quantità da regolarizzare è ${-delta}, non ${input.quantity}: ricarica la pagina.`);
    const to = db.warehouses.find((w) => w.id === input.toWarehouseId);
    if (!to) throw new DomainError("Magazzino di destinazione non valido.");
    if (!to.active) throw new DomainError(`${to.name} è chiuso: scegli un magazzino aperto.`);
    const res = applyMovements(
      db,
      [
        {
          productId: prev.productId,
          quantity: -delta,
          type: "reso_cantiere",
          toWarehouseId: to.id,
          siteId: report.siteId,
          employeeId: prev.employeeId,
          reason: `Regolarizzazione reso: ${reason}`,
          documentRef: report.number,
          sourceType: "rapportino",
          sourceId: report.id,
          operationKey: `${lineKey(report.id, input.lineId)}:rettifica:${prev.count}`,
        },
      ],
      ctx,
    );
    if (!res.ok) return res;
    const mv = res.value.created[0] ?? res.value.skipped[0];
    const entry: ReportReturnRegularization = {
      operationKey: key,
      reportId: report.id,
      lineId: input.lineId,
      movementId: mv.id,
      fromWarehouseId: origin.id,
      toWarehouseId: to.id,
      quantity: -delta,
      reason,
      userId: ctx.user.id,
      createdAt: iso(ctx.now),
    };
    let next: DemoDatabase = { ...res.db, reportReturnRegularizations: [...(res.db.reportReturnRegularizations ?? []), entry] };
    const product = db.products.find((p) => p.id === prev.productId);
    next = addAudit(next, ctx, {
      action: "rapportino.regolarizzazione_reso",
      entityType: "daily_report",
      entityId: report.id,
      summary: `Rapportino ${report.number}: reso di ${product ? formatQty(-delta, product.unit) : -delta} ${product?.name ?? ""} verso ${to.name} (origine chiusa ${origin.name}). Motivo: ${reason}`,
    });
    return ok(next, { movementId: mv.id, quantity: -delta, duplicate: false });
  });

export const takeReportInReview: Action<{ id: ID }> = (db, { id }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "reports.review");
    const report = findOrThrow(db.dailyReports, id, "Rapportino");
    if (report.status !== "inviato") throw new DomainError("Solo un rapportino inviato può essere preso in revisione.");
    let next = { ...db, dailyReports: replaceById(db.dailyReports, { ...report, status: "da_revisionare" as const, updatedAt: iso(ctx.now) }) };
    next = addAudit(next, ctx, { action: "rapportino.in_revisione", entityType: "daily_report", entityId: id, summary: `Preso in revisione il rapportino ${report.number}` });
    return ok(next, undefined);
  });

export const approveReport: Action<{ id: ID }> = (db, { id }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "reports.review");
    const report = findOrThrow(db.dailyReports, id, "Rapportino");
    if (report.status !== "inviato" && report.status !== "da_revisionare") {
      throw new DomainError("Il rapportino non è in attesa di revisione.");
    }
    const updated: DailyReport = { ...report, status: "approvato", reviewedAt: iso(ctx.now), reviewedBy: ctx.user.id, updatedAt: iso(ctx.now) };
    let next = { ...db, dailyReports: replaceById(db.dailyReports, updated) };
    next = addNotification(next, ctx, {
      type: "rapportino_esito",
      title: `Rapportino ${report.number} approvato`,
      message: "Il rapportino è stato approvato.",
      href: `/rapportini/${report.id}`,
      audience: ["capocantiere"],
      siteId: report.siteId,
    });
    next = addAudit(next, ctx, { action: "rapportino.approvato", entityType: "daily_report", entityId: id, summary: `Approvato il rapportino ${report.number}` });
    return ok(next, undefined);
  });

export const rejectReport: Action<{ id: ID; reason: string }> = (db, { id, reason }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "reports.review");
    if (reason.trim().length < 5) throw new DomainError("Indica una motivazione (almeno 5 caratteri).");
    const report = findOrThrow(db.dailyReports, id, "Rapportino");
    if (report.status !== "inviato" && report.status !== "da_revisionare") {
      throw new DomainError("Il rapportino non è in attesa di revisione.");
    }
    const updated: DailyReport = {
      ...report,
      status: "respinto",
      rejectionReason: reason.trim(),
      reviewedAt: iso(ctx.now),
      reviewedBy: ctx.user.id,
      updatedAt: iso(ctx.now),
    };
    let next = { ...db, dailyReports: replaceById(db.dailyReports, updated) };
    next = addNotification(next, ctx, {
      type: "rapportino_esito",
      title: `Rapportino ${report.number} respinto`,
      message: reason.trim(),
      href: `/rapportini/${report.id}`,
      audience: ["capocantiere"],
      siteId: report.siteId,
    });
    next = addAudit(next, ctx, { action: "rapportino.respinto", entityType: "daily_report", entityId: id, summary: `Respinto il rapportino ${report.number}` });
    return ok(next, undefined);
  });

export const deleteReportDraft: Action<{ id: ID }, { removedPhotoIds: ID[] }> = (db, { id }, ctx) =>
  guard(() => {
    assertCan(ctx.user, "reports.create");
    const report = findOrThrow(db.dailyReports, id, "Rapportino");
    if (report.status !== "bozza") throw new DomainError("Si possono eliminare solo i rapportini in bozza.");
    if (report.materials.some((m) => m.movementId)) throw new DomainError("Impossibile eliminare: il rapportino ha movimenti di magazzino collegati.");
    // 0018: come il database (guard_report_work_links), i lavori collegati si tolgono prima di eliminare.
    if (db.workEntries.some((w) => w.reportId === id)) throw new DomainError("Il rapportino ha lavori degli operai collegati: toglili prima di eliminarlo.");
    ensureEditable(db, report, ctx.user);
    const removedPhotoIds = db.photos.filter((p) => p.reportId === id).map((p) => p.id);
    let next: DemoDatabase = {
      ...db,
      dailyReports: db.dailyReports.filter((r) => r.id !== id),
      photos: db.photos.filter((p) => p.reportId !== id),
    };
    next = addAudit(next, ctx, { action: "rapportino.eliminato", entityType: "daily_report", entityId: id, summary: `Eliminata la bozza ${report.number}` });
    return ok(next, { removedPhotoIds });
  });

/** Un rapportino incidente è visibile solo a titolare e autore. */
export function canSeeIncident(report: DailyReport, user: { id: ID; role: string }): boolean {
  return user.role === "admin" || report.authorId === user.id;
}
