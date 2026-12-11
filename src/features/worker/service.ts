import type { Activity, DemoDatabase, DemoUser, ID, PhotoRecord, WorkEntry, WorkEntryReview } from "@/types/domain";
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
  roundQty,
  userName,
} from "@/lib/domain/core";
import { todayISO } from "@/lib/utils/dates";
import { assertQuantity } from "@/lib/domain/quantity";
import { updateActivityProgress } from "@/features/activities/service";
import type { PhotoMeta } from "@/features/reports/service";
import { canConsumeFrom } from "@/lib/domain/allowed-sources";

/**
 * Operazioni semplici dell'operaio di cantiere.
 *
 * Usano solo i permessi che l'operaio ha già (`activities.update`, `inventory.consume`,
 * `photos.upload`): non concedono il rapportino giornaliero (`reports.create`), che resta
 * a capocantiere e titolare come previsto anche dalle policy del database.
 * Le registrazioni di lavoro sono dichiarazioni da verificare: i consumi e le ore diventano
 * ufficiali solo con il rapportino giornaliero del capocantiere.
 */

function photoRecords(ctx: ActionContext, siteId: ID, photos: PhotoMeta[], caption: string): PhotoRecord[] {
  return photos.map((p) => ({
    id: p.id,
    siteId,
    reportId: null,
    issueId: null,
    caption: (p.caption || caption).slice(0, 200),
    fileName: p.fileName,
    sizeBytes: p.sizeBytes,
    width: p.width,
    height: p.height,
    storage: "indexeddb",
    uploadedBy: ctx.user.id,
    takenAt: p.takenAt,
    createdAt: iso(ctx.now),
  }));
}

function assertPhotos(db: DemoDatabase, ctx: ActionContext, photos: PhotoMeta[]) {
  if (!photos.length) return;
  assertCan(ctx.user, "photos.upload");
  if (photos.length > 12) throw new DomainError("Puoi aggiungere al massimo 12 foto per volta.");
  if (photos.some((p) => db.photos.some((x) => x.id === p.id))) throw new DomainError("Alcune foto sono già state salvate: rimuovile e riprova.");
}

/** Foto di cantiere senza rapportino né segnalazione (es. stato dei lavori). */
export const addSitePhotos: Action<{ siteId: ID; caption: string; photos: PhotoMeta[] }, { count: number }> = (db, input, ctx) =>
  guard(() => {
    assertCan(ctx.user, "photos.upload");
    assertSiteAccess(db, ctx.user, input.siteId);
    const site = findOrThrow(db.sites, input.siteId, "Cantiere");
    if (!input.photos.length) throw new DomainError("Scatta o scegli almeno una foto.");
    assertPhotos(db, ctx, input.photos);
    const caption = input.caption.trim() || "Foto di cantiere";
    let next: DemoDatabase = { ...db, photos: [...db.photos, ...photoRecords(ctx, site.id, input.photos, caption)] };
    next = addAudit(next, ctx, {
      action: "foto.caricate",
      entityType: "site",
      entityId: site.id,
      summary: `${input.photos.length === 1 ? "Aggiunta 1 foto" : `Aggiunte ${input.photos.length} foto`} al cantiere ${site.name}: ${caption}`,
    });
    return ok(next, { count: input.photos.length });
  });

export interface WorkEntryInput {
  activityId: ID;
  /** Nuova percentuale di completamento dichiarata (0–100). */
  progress: number;
  /** Ore lavorate sull'attività (0–16). */
  hours: number;
  /** Cosa è stato fatto, con parole semplici. */
  description: string;
  /** Materiali utilizzati (dichiarati: non scaricano il magazzino). */
  materials: { productId: ID; quantity: number }[];
  /** Magazzino da cui sono stati presi i materiali. */
  warehouseId: ID | null;
  photos: PhotoMeta[];
  /** Note, problemi o imprevisti (facoltative). */
  notes?: string;
  /** Identifica l'invio: un secondo invio con la stessa chiave non registra nulla. */
  operationKey: string;
}

type EntryContent = Pick<WorkEntryInput, "hours" | "description" | "materials" | "warehouseId" | "notes">;

function validateContent(db: DemoDatabase, input: EntryContent) {
  const description = input.description.trim();
  if (description.length < 3) throw new DomainError("Scrivi in poche parole cosa hai fatto.");
  if (description.length > 1000) throw new DomainError("La descrizione è troppo lunga (massimo 1000 caratteri).");
  if (!Number.isFinite(input.hours) || input.hours < 0 || input.hours > 16) throw new DomainError("Ore lavorate: inserisci un valore tra 0 e 16.");
  const notes = (input.notes ?? "").trim();
  if (notes.length > 1000) throw new DomainError("Le note sono troppo lunghe (massimo 1000 caratteri).");
  const lines = input.materials.filter((m) => m.productId);
  if (lines.length > 30) throw new DomainError("Puoi indicare al massimo 30 materiali per ogni lavoro.");
  for (const m of lines) {
    const product = findOrThrow(db.products, m.productId, "Prodotto");
    if (!Number.isFinite(m.quantity) || m.quantity <= 0) throw new DomainError("Indica una quantità maggiore di zero per ogni materiale.");
    // Stessa precisione del magazzino e del rapportino: interi per pezzi, sacchi e confezioni.
    assertQuantity(m.quantity, product, { what: "La quantità usata" });
  }
  if (lines.length && !input.warehouseId) throw new DomainError("Indica da quale magazzino hai preso il materiale.");
  if (lines.length) findOrThrow(db.warehouses, input.warehouseId as ID, "Magazzino");
  return { description, notes, lines, warehouseId: lines.length ? input.warehouseId : null };
}

/** Aggiorna l'avanzamento dell'attività (senza ore: le ore si contabilizzano solo con il rapportino). */
function applyProgress(db: DemoDatabase, activity: Activity, progress: number, ctx: ActionContext) {
  if (!Number.isFinite(progress) || progress < 0 || progress > 100) throw new DomainError("Avanzamento: inserisci un valore tra 0 e 100.");
  if (Math.round(progress) === activity.progress) return db;
  const status = progress >= 100 ? "completata" : activity.status === "bloccata" ? "bloccata" : "in_corso";
  const res = updateActivityProgress(db, { id: activity.id, status, progress }, ctx);
  if (!res.ok) throw new DomainError(res.error);
  return res.db;
}

const review = (ctx: ActionContext, action: WorkEntryReview["action"], note = ""): WorkEntryReview => ({ at: iso(ctx.now), userId: ctx.user.id, action, note });

/**
 * 0018: evento numerato della cronologia (come work_entry_events): seq = eventSeq + 1, chiave univoca.
 * Le registrazioni precedenti alla 0018 partono dal numero di eventi già presenti.
 */
export function eventSeqOf(e: Pick<WorkEntry, "eventSeq" | "reviews">): number {
  return e.eventSeq ?? e.reviews.filter((r) => r.action !== "vista").length;
}
export function withEvent(e: WorkEntry, ctx: ActionContext, action: WorkEntryReview["action"], key: string, hash: string, note = ""): WorkEntry {
  const seq = eventSeqOf(e) + 1;
  return { ...e, eventSeq: seq, reviews: [...e.reviews, { at: iso(ctx.now), userId: ctx.user.id, action, note, seq, key, hash }] };
}
/** Evento già registrato con la stessa chiave: stesso contenuto → vero (duplicato); diverso → errore. */
function eventReplay(db: DemoDatabase, key: string, hash: string): boolean {
  for (const w of db.workEntries) {
    const ev = w.reviews.find((r) => r.key === key);
    if (!ev) continue;
    if (ev.hash !== hash) throw new DomainError("Questa operazione risulta già registrata con dati diversi: nulla è stato modificato.");
    return true;
  }
  return false;
}
/** Contenuto normalizzato (stesso ordine e arrotondamenti del database). */
function contentHash(c: { activityId?: ID; progress: number; hours: number; description: string; notes?: string; warehouseId: ID | null; materials: { productId: ID; quantity: number }[]; photoIds: ID[] }): string {
  const lines = c.materials.filter((m) => m.productId);
  return JSON.stringify({
    activityId: c.activityId ?? null,
    progress: Math.round(c.progress),
    hours: Math.round(c.hours * 10) / 10,
    description: c.description.trim(),
    notes: (c.notes ?? "").trim(),
    warehouseId: lines.length ? c.warehouseId : null,
    materials: lines.map((m) => ({ productId: m.productId, quantity: roundQty(m.quantity) })).sort((a, b) => (a.productId < b.productId ? -1 : 1)),
    photoIds: [...c.photoIds].sort(),
  });
}
/** Il magazzino dei materiali dichiarati: ammesso nel contesto «lavoro» (come `_consume_allowed`). */
function assertWorkWarehouse(db: DemoDatabase, ctx: ActionContext, siteId: ID, warehouseId: ID | null) {
  if (!warehouseId) return;
  if (!canConsumeFrom(db, warehouseId, { siteId, context: "lavoro", role: ctx.user.role, callerEmployeeId: ctx.user.employeeId })) {
    throw new DomainError("Magazzino non ammesso: scegli il tuo furgone, la tua squadra o il magazzino del cantiere.");
  }
}

function entrySummary(e: Pick<WorkEntry, "hours" | "materials" | "photoIds">): string {
  return [
    e.hours ? `${e.hours.toLocaleString("it-IT")} h` : "",
    e.materials.length ? `${e.materials.length} ${e.materials.length === 1 ? "materiale" : "materiali"}` : "",
    e.photoIds.length ? `${e.photoIds.length} foto` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/**
 * "Registra lavoro" dell'operaio: salva una registrazione da verificare con descrizione,
 * ore, materiali, foto e note, e aggiorna l'avanzamento dichiarato dell'attività.
 *
 * NON scarica il magazzino e NON contabilizza le ore: consumi e ore diventano ufficiali
 * solo quando il capocantiere usa la registrazione confermata nel rapportino giornaliero.
 */
export const registerWork: Action<WorkEntryInput, { id: ID; number: string; duplicate: boolean; photos: number }> = (db, input, ctx) =>
  guard(() => {
    // 0018: stessa chiave e stesso contenuto = duplicato; contenuto o autore diversi = errore (come register_work_entry).
    const hash = contentHash({ ...input, photoIds: input.photos.map((p) => p.id) });
    const dup = db.workEntries.find((w) => w.operationKey === input.operationKey);
    if (dup) {
      const dupHash = dup.contentHash ?? contentHash({ ...dup, progress: dup.progressAfter, photoIds: dup.photoIds });
      if (dup.authorId !== ctx.user.id || dupHash !== hash) throw new DomainError("Questa operazione risulta già registrata con dati diversi: nulla è stato modificato.");
      return ok(db, { id: dup.id, number: dup.number, duplicate: true as boolean, photos: 0 }, { duplicate: true });
    }
    if (ctx.user.role !== "operaio" && ctx.user.role !== "capocantiere") throw new DomainError("Il lavoro lo registra chi l'ha svolto (operaio o capocantiere).");
    if (!ctx.user.employeeId) throw new DomainError("Il tuo account non è collegato a una scheda dipendente: chiedi al titolare di collegarlo.");
    const activity = findOrThrow(db.activities, input.activityId, "Attività");
    assertSiteAccess(db, ctx.user, activity.siteId);
    if (activity.assigneeId !== ctx.user.employeeId) throw new DomainError("Puoi registrare lavoro solo sulle attività assegnate a te.");
    const me = db.employees.find((e) => e.id === ctx.user.employeeId);
    if (me?.siteId !== activity.siteId && !db.sites.some((x) => x.id === activity.siteId && x.foremanId === ctx.user.employeeId)) {
      throw new DomainError("Non sei assegnato a questo cantiere: chiedi al titolare di assegnarti.");
    }
    const { description, notes, lines, warehouseId } = validateContent(db, input);
    if (lines.length) assertCan(ctx.user, "inventory.consume");
    assertWorkWarehouse(db, ctx, activity.siteId, warehouseId);

    const progressBefore = activity.progress;
    let next = applyProgress(db, activity, input.progress, ctx);

    assertPhotos(next, ctx, input.photos);
    if (input.photos.length) {
      next = { ...next, photos: [...next.photos, ...photoRecords(ctx, activity.siteId, input.photos, `${activity.title}: ${description}`)] };
    }

    const [numbered, number] = nextNumber(next, "lav", "LAV", ctx.now);
    next = numbered;
    const now = iso(ctx.now);
    const entry: WorkEntry = {
      id: ctx.newId(),
      number,
      siteId: activity.siteId,
      activityId: activity.id,
      employeeId: ctx.user.employeeId,
      authorId: ctx.user.id,
      date: todayISO(ctx.now),
      description,
      hours: Math.round(input.hours * 10) / 10,
      progressBefore,
      progressAfter: Math.round(input.progress),
      materials: lines.map((m, i) => ({ id: `${input.operationKey}:m${i}`, productId: m.productId, quantity: roundQty(m.quantity) })),
      warehouseId,
      photoIds: input.photos.map((p) => p.id),
      notes,
      status: "da_verificare",
      correctionReason: "",
      viewedAt: null,
      viewedBy: null,
      reviewedAt: null,
      reviewedBy: null,
      reportId: null,
      reviews: [],
      operationKey: input.operationKey,
      contentHash: hash,
      eventSeq: 0,
      createdAt: now,
      updatedAt: now,
    };
    next = { ...next, workEntries: [...next.workEntries, withEvent(entry, ctx, "inviata", `lav:${input.operationKey}`, hash)] };
    const site = findOrThrow(next.sites, activity.siteId, "Cantiere");
    next = addNotification(next, ctx, {
      type: "lavoro_registrato",
      title: `Lavoro da verificare ${number}`,
      message: `${userName(db, ctx.user.id)} · ${site.name} · ${activity.title}`,
      href: `/lavori-operai/${entry.id}`,
      audience: ["capocantiere"],
      siteId: activity.siteId,
    });
    const extra = entrySummary(entry);
    next = addAudit(next, ctx, {
      action: "lavoro.registrato",
      entityType: "work_entry",
      entityId: entry.id,
      summary: `Registrato il lavoro ${number} su «${activity.title}»: ${description}${extra ? ` · ${extra}` : ""}`,
    });
    return ok(next, { id: entry.id, number, duplicate: false, photos: input.photos.length });
  });

/** Chi verifica le registrazioni: chi compila il rapportino (capocantiere) e il titolare. */
function assertReviewer(db: DemoDatabase, ctx: ActionContext, entry: WorkEntry) {
  assertCan(ctx.user, "reports.create");
  assertSiteAccess(db, ctx.user, entry.siteId);
}

function saveEntry(db: DemoDatabase, entry: WorkEntry): DemoDatabase {
  return { ...db, workEntries: replaceById(db.workEntries, entry) };
}

/** Prima apertura da parte di chi verifica: per l'operaio la registrazione passa a "In verifica". */
export const markWorkEntryViewed: Action<{ id: ID }> = (db, { id }, ctx) =>
  guard(() => {
    const entry = findOrThrow(db.workEntries, id, "Registrazione");
    assertReviewer(db, ctx, entry);
    if (entry.viewedAt || entry.status !== "da_verificare") return ok(db, undefined);
    return ok(saveEntry(db, { ...entry, viewedAt: iso(ctx.now), viewedBy: ctx.user.id, reviews: [...entry.reviews, review(ctx, "vista")] }), undefined);
  });

/**
 * Conferma la registrazione. Nessun movimento di magazzino e nessuna ora contabilizzata:
 * la registrazione confermata diventa solo utilizzabile nel rapportino giornaliero.
 */
export const confirmWorkEntry: Action<{ id: ID; note?: string; operationKey?: string }> = (db, { id, note, operationKey }, ctx) =>
  guard(() => {
    const text0 = (note ?? "").trim().slice(0, 500);
    const key = operationKey ? `lavrev:${operationKey}` : `lavrev:${id}:${eventSeqOf(findOrThrow(db.workEntries, id, "Registrazione")) + 1}`;
    const hash = JSON.stringify({ id, action: "conferma", note: text0 });
    if (operationKey && eventReplay(db, key, hash)) return ok(db, undefined, { duplicate: true });
    const entry = findOrThrow(db.workEntries, id, "Registrazione");
    assertReviewer(db, ctx, entry);
    if (entry.status !== "da_verificare") throw new DomainError(entry.status === "verificato" ? "Il lavoro è già confermato." : "Il lavoro è in attesa di correzione da parte dell'operaio.");
    const text = (note ?? "").trim().slice(0, 500);
    const now = iso(ctx.now);
    let next = saveEntry(db, withEvent({
      ...entry,
      status: "verificato",
      viewedAt: entry.viewedAt ?? now,
      viewedBy: entry.viewedBy ?? ctx.user.id,
      reviewedAt: now,
      reviewedBy: ctx.user.id,
      correctionReason: "",
      updatedAt: now,
    }, ctx, "confermata", key, hash, text));
    next = addAudit(next, ctx, { action: "lavoro.confermato", entityType: "work_entry", entityId: id, summary: `Confermato il lavoro ${entry.number} di ${userName(db, entry.authorId)}` });
    return ok(next, undefined);
  });

export const requestWorkEntryCorrection: Action<{ id: ID; reason: string; operationKey?: string }> = (db, { id, reason, operationKey }, ctx) =>
  guard(() => {
    const key = operationKey ? `lavrev:${operationKey}` : `lavrev:${id}:${eventSeqOf(findOrThrow(db.workEntries, id, "Registrazione")) + 1}`;
    const hash = JSON.stringify({ id, action: "correzione", note: reason.trim() });
    if (operationKey && eventReplay(db, key, hash)) return ok(db, undefined, { duplicate: true });
    const entry = findOrThrow(db.workEntries, id, "Registrazione");
    assertReviewer(db, ctx, entry);
    const text = reason.trim();
    if (text.length < 5) throw new DomainError("Spiega cosa va corretto (almeno 5 caratteri).");
    if (text.length > 500) throw new DomainError("Motivazione troppo lunga (massimo 500 caratteri).");
    if (entry.reportId) throw new DomainError("Il lavoro è già usato in un rapportino: toglilo prima dal rapportino.");
    if (entry.status === "da_correggere") throw new DomainError("La correzione è già stata richiesta.");
    const now = iso(ctx.now);
    let next = saveEntry(db, withEvent({
      ...entry,
      status: "da_correggere",
      correctionReason: text,
      viewedAt: entry.viewedAt ?? now,
      viewedBy: entry.viewedBy ?? ctx.user.id,
      reviewedAt: now,
      reviewedBy: ctx.user.id,
      updatedAt: now,
    }, ctx, "correzione_richiesta", key, hash, text));
    next = addAudit(next, ctx, { action: "lavoro.correzione_richiesta", entityType: "work_entry", entityId: id, summary: `Chiesta una correzione del lavoro ${entry.number}: ${text}` });
    return ok(next, undefined);
  });

/**
 * L'operaio corregge una registrazione "da correggere": torna "da verificare".
 * Restituisce gli id delle foto tolte (da cancellare dallo storage del browser).
 */
export const updateWorkEntry: Action<
  { id: ID; progress: number } & EntryContent & { photos: PhotoMeta[]; operationKey?: string },
  { removedPhotoIds: ID[] }
> = (db, input, ctx) =>
  guard(() => {
    const hash = JSON.stringify({ id: input.id, content: contentHash({ ...input, photoIds: input.photos.map((p) => p.id) }) });
    const entry0 = findOrThrow(db.workEntries, input.id, "Registrazione");
    const key = input.operationKey ? `lavmod:${input.operationKey}` : `lavmod:${input.id}:${eventSeqOf(entry0) + 1}`;
    if (input.operationKey && eventReplay(db, key, hash)) return ok(db, { removedPhotoIds: [] }, { duplicate: true });
    const entry = entry0;
    if (entry.authorId !== ctx.user.id) throw new DomainError("Puoi correggere solo i lavori che hai registrato tu.");
    // 0018: correggibile da «da verificare» o «da correggere», finché non è usato in un rapportino.
    if (entry.reportId) throw new DomainError("Il lavoro è già usato in un rapportino: non si modifica più.");
    if (entry.status !== "da_correggere" && entry.status !== "da_verificare") {
      throw new DomainError("Il lavoro è già confermato: chiedi al capocantiere di rimandarlo in correzione.");
    }
    assertSiteAccess(db, ctx.user, entry.siteId);
    const { description, notes, lines, warehouseId } = validateContent(db, input);
    if (lines.length) assertCan(ctx.user, "inventory.consume");
    assertWorkWarehouse(db, ctx, entry.siteId, warehouseId);
    const activity = findOrThrow(db.activities, entry.activityId, "Attività");
    let next = applyProgress(db, activity, input.progress, ctx);

    const keep = new Set(input.photos.map((p) => p.id));
    const removedPhotoIds = entry.photoIds.filter((pid) => !keep.has(pid));
    const added = input.photos.filter((p) => !entry.photoIds.includes(p.id));
    assertPhotos(next, ctx, added);
    if (input.photos.length > 12) throw new DomainError("Puoi aggiungere al massimo 12 foto per ogni lavoro.");
    next = {
      ...next,
      photos: [...next.photos.filter((p) => !removedPhotoIds.includes(p.id)), ...photoRecords(ctx, entry.siteId, added, `${activity.title}: ${description}`)],
    };
    const now = iso(ctx.now);
    next = saveEntry(next, {
      ...entry,
      description,
      notes,
      hours: Math.round(input.hours * 10) / 10,
      progressAfter: Math.round(input.progress),
      materials: lines.map((m, i) => ({ id: `${entry.operationKey}:r${entry.reviews.length}:m${i}`, productId: m.productId, quantity: roundQty(m.quantity) })),
      warehouseId,
      photoIds: input.photos.map((p) => p.id),
      status: "da_verificare",
      viewedAt: null,
      viewedBy: null,
      updatedAt: now,
    });
    next = saveEntry(next, withEvent(next.workEntries.find((w) => w.id === entry.id)!, ctx, "corretta", key, hash));
    next = addNotification(next, ctx, {
      type: "lavoro_registrato",
      title: `Lavoro corretto ${entry.number}`,
      message: `${userName(db, ctx.user.id)} · ${activity.title}`,
      href: `/lavori-operai/${entry.id}`,
      audience: ["capocantiere"],
      siteId: entry.siteId,
    });
    next = addAudit(next, ctx, { action: "lavoro.corretto", entityType: "work_entry", entityId: entry.id, summary: `Corretto il lavoro ${entry.number}: ${description}` });
    return ok(next, { removedPhotoIds });
  });

/** Registrazioni visibili: titolare tutte, capocantiere quelle dei suoi cantieri, operaio le proprie. */
export function visibleWorkEntries(db: DemoDatabase, user: DemoUser, siteIds: Set<ID> | null): WorkEntry[] {
  return db.workEntries
    .filter((w) => (user.role === "operaio" ? w.authorId === user.id : siteIds === null || siteIds.has(w.siteId)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Stato mostrato all'operaio. */
export type WorkerEntryState = "inviato" | "in_verifica" | "confermato" | "da_correggere";
export function workerEntryState(e: WorkEntry): WorkerEntryState {
  if (e.status === "verificato") return "confermato";
  if (e.status === "da_correggere") return "da_correggere";
  return e.viewedAt ? "in_verifica" : "inviato";
}

/** Registrazioni confermate di un cantiere non ancora usate in un rapportino (o già in questo). */
export function importableWorkEntries(db: DemoDatabase, siteId: ID, reportId?: ID): WorkEntry[] {
  return db.workEntries
    .filter((w) => w.siteId === siteId && w.status === "verificato" && (!w.reportId || w.reportId === reportId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export interface WorkLogEntry {
  id: ID;
  at: string;
  activityId: ID;
  hours: number;
  summary: string;
}

/** Lavori registrati da un utente, dal più recente (ore dichiarate, non contabilizzate). */
export function workLog(db: DemoDatabase, userId: ID): WorkLogEntry[] {
  return db.workEntries
    .filter((w) => w.authorId === userId)
    .map((w) => ({ id: w.id, at: w.createdAt, activityId: w.activityId, hours: w.hours, summary: w.description }))
    .sort((x, y) => y.at.localeCompare(x.at));
}
