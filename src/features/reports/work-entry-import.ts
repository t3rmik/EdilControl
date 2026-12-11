import type { DemoDatabase, ID, ReportMaterialLine, ReportWorker, ReportWorkLine, WorkEntry } from "@/types/domain";
import { userName } from "@/lib/domain/core";

/**
 * Importazione delle registrazioni degli operai nel form del rapportino.
 *
 * Logica pura (nessun React): calcola cosa aggiungere o togliere dal form, così da poterla
 * verificare con i test. Il form (`report-form.tsx`) la applica tramite `applyImportPlan` /
 * `applyRemovalPlan`, passando i metodi di react-hook-form.
 *
 * Il magazzino non si muove qui: le righe materiali "da magazzino" generano lo scarico
 * una sola volta, all'invio del rapportino (`submitReport`).
 */

/** Righe inserite nel form da una registrazione dell'operaio (per poterle togliere insieme). */
export interface ImportedLines {
  workLineIds: ID[];
  materialLineIds: ID[];
  photoIds: ID[];
  employeeId: ID;
  hours: number;
  problems: string;
}

/** Valori del form letti al momento dell'importazione. */
export interface ImportFormSnapshot {
  works: ReportWorkLine[];
  workers: ReportWorker[];
  problems: string;
  /** Foto già presenti nel form, in ordine. */
  photoIds: ID[];
}

/** Stato dei collegamenti del form. */
export interface ImportLinkState {
  /** Registrazioni collegate al rapportino. */
  linkedIds: ID[];
  /** Registrazioni già salvate e tolte in questa sessione: le loro righe sono rimaste nel form. */
  detached: ID[];
}

export interface WorkEntryImportPlan {
  /** Nessuna modifica da applicare (tutte le registrazioni erano già collegate). */
  noop: boolean;
  /** Registrazioni ricollegate senza aggiungere righe. */
  relinkedIds: ID[];
  /** Registrazioni inserite ora, con le loro righe. */
  freshIds: ID[];
  /** Indici (nel form attuale) delle righe lavorazione vuote da togliere. */
  removeEmptyWorkIndexes: number[];
  addWorks: ReportWorkLine[];
  addMaterials: ReportMaterialLine[];
  /** Ore aggiornate di righe squadra già presenti (indice nel form attuale). */
  setWorkerHours: { index: number; hours: number }[];
  /** Nuove righe squadra, da aggiungere in fondo. */
  addWorkers: ReportWorker[];
  /** Nuovo testo dei problemi, `null` se invariato. */
  problems: string | null;
  /** Foto da aggiungere al form (esistono nel database). */
  addPhotoIds: ID[];
  /** Righe inserite per ciascuna registrazione nuova. */
  imported: Record<ID, ImportedLines>;
  linkedIds: ID[];
  detached: ID[];
  /** Avviso da mostrare; `undefined` = lasciare quello attuale. */
  notice: string | null | undefined;
}

const MAX_REPORT_PHOTOS = 12;
const MAX_WORKER_HOURS = 16;

/**
 * Calcola l'importazione nel form di registrazioni confermate.
 * Una registrazione già collegata non aggiunge nulla; una tolta in questa sessione dopo
 * il salvataggio viene solo ricollegata (le sue righe sono ancora nel rapportino).
 */
export function planWorkEntryImport(
  db: DemoDatabase,
  entries: WorkEntry[],
  form: ImportFormSnapshot,
  links: ImportLinkState,
  newId: () => string,
): WorkEntryImportPlan {
  // La stessa registrazione presente due volte nella richiesta conta una sola volta
  const unique = entries.filter((e, i) => entries.findIndex((x) => x.id === e.id) === i);
  const relink = unique.filter((e) => !links.linkedIds.includes(e.id) && links.detached.includes(e.id));
  const fresh = unique.filter((e) => !links.linkedIds.includes(e.id) && !links.detached.includes(e.id));

  const plan: WorkEntryImportPlan = {
    noop: false,
    relinkedIds: relink.map((e) => e.id),
    freshIds: fresh.map((e) => e.id),
    removeEmptyWorkIndexes: [],
    addWorks: [],
    addMaterials: [],
    setWorkerHours: [],
    addWorkers: [],
    problems: null,
    addPhotoIds: [],
    imported: {},
    linkedIds: [...links.linkedIds, ...relink.map((e) => e.id)],
    detached: links.detached.filter((x) => !relink.some((e) => e.id === x)),
    notice: undefined,
  };

  if (!fresh.length) {
    if (relink.length) {
      plan.notice = `${relink.map((e) => e.number).join(", ")} di nuovo collegat${relink.length === 1 ? "a" : "e"}: le righe erano già nel rapportino, non sono state aggiunte di nuovo.`;
    } else {
      plan.noop = true;
    }
    return plan;
  }

  // La riga vuota iniziale del nuovo rapportino viene sostituita dalle lavorazioni importate
  plan.removeEmptyWorkIndexes = form.works.map((w, i) => (!w.description.trim() && !w.activityId ? i : -1)).filter((i) => i >= 0);

  // Copie locali: ogni registrazione vede le righe aggiunte dalle precedenti
  const workers = form.workers.map((w) => ({ ...w }));
  const existingWorkers = form.workers.length;
  let problems = form.problems;
  let photoIds = [...form.photoIds];
  const notes: string[] = [];

  for (const e of fresh) {
    const activity = db.activities.find((a) => a.id === e.activityId);
    const author = userName(db, e.authorId);
    const workLineId = newId();
    plan.addWorks.push({ id: workLineId, description: `${activity?.title ?? "Lavorazione"}: ${e.description}`.slice(0, 500), activityId: activity?.id ?? null, quantity: null, unit: "" });
    const materialLineIds = e.materials.map((m) => {
      const id = newId();
      // 0017: dal magazzino temporaneo del lavoro il materiale è «affidato», usato dall'autore del lavoro; da un
      // magazzino fisso resta una riga da sostituire (l'invio la rifiuta con un messaggio chiaro).
      const wh = db.warehouses.find((w) => w.id === e.warehouseId);
      const temporary = !!wh && wh.kind !== "principale" && wh.kind !== "deposito";
      plan.addMaterials.push(
        temporary
          ? { id, productId: m.productId, quantity: m.quantity, source: "affidato", warehouseId: e.warehouseId, employeeId: e.employeeId, movementId: null }
          : { id, productId: m.productId, quantity: m.quantity, source: "magazzino", warehouseId: e.warehouseId, movementId: null },
      );
      return id;
    });

    let hours = 0;
    if (e.hours > 0) {
      const idx = workers.findIndex((w) => w.employeeId === e.employeeId);
      if (idx >= 0) {
        const before = workers[idx].hours;
        const after = Math.min(MAX_WORKER_HOURS, Math.round((before + e.hours) * 10) / 10);
        hours = after - before;
        workers[idx].hours = after;
        notes.push(`${author}: ${before.toLocaleString("it-IT")} h + ${e.hours.toLocaleString("it-IT")} h = ${after.toLocaleString("it-IT")} h. Controlla le ore se avevi già inserito la squadra.`);
      } else {
        hours = Math.min(MAX_WORKER_HOURS, e.hours);
        workers.push({ employeeId: e.employeeId, hours });
      }
    }

    const problemsText = e.notes ? `${e.number} · ${author}: ${e.notes}` : "";
    if (problemsText) problems = problems ? `${problems}\n${problemsText}` : problemsText;

    const room = MAX_REPORT_PHOTOS - photoIds.length;
    const addPhotos = e.photoIds
      .filter((pid) => !photoIds.includes(pid))
      .slice(0, Math.max(0, room))
      .filter((pid) => db.photos.some((x) => x.id === pid));
    if (addPhotos.length < e.photoIds.length) notes.push(`${e.number}: non tutte le foto sono state allegate (massimo 12 per rapportino); restano visibili nella registrazione.`);
    photoIds = [...photoIds, ...addPhotos];
    plan.addPhotoIds.push(...addPhotos);

    plan.imported[e.id] = { workLineIds: [workLineId], materialLineIds, photoIds: addPhotos, employeeId: e.employeeId, hours, problems: problemsText };
  }

  for (let i = 0; i < existingWorkers; i++) {
    if (workers[i].hours !== form.workers[i].hours) plan.setWorkerHours.push({ index: i, hours: workers[i].hours });
  }
  plan.addWorkers = workers.slice(existingWorkers);
  plan.problems = problems !== form.problems ? problems : null;
  plan.linkedIds = [...plan.linkedIds, ...fresh.map((e) => e.id)];
  plan.notice = notes.length ? notes.join(" ") : null;
  return plan;
}

export interface WorkEntryRemovalPlan {
  removeWorkIndexes: number[];
  removeMaterialIndexes: number[];
  /** Ore residue della persona; `remove` se la riga squadra va tolta. */
  worker: { index: number; hours: number } | { index: number; remove: true } | null;
  /** Nuovo testo dei problemi, `null` se invariato. */
  problems: string | null;
  removePhotoIds: ID[];
  /** La registrazione era già salvata: le righe restano, la si segna come tolta. */
  detach: boolean;
  linkedIds: ID[];
  notice: string | null;
}

/**
 * Calcola come togliere una registrazione dal form. Se le righe sono state inserite in questa
 * sessione si tolgono insieme alla registrazione; altrimenti (rapportino riaperto) restano e
 * la registrazione viene segnata come "tolta", così un reinserimento non le duplica.
 */
export function planWorkEntryRemoval(
  id: ID,
  imported: Record<ID, ImportedLines>,
  form: { works: ReportWorkLine[]; materials: ReportMaterialLine[]; workers: ReportWorker[]; problems: string },
  linkedIds: ID[],
): WorkEntryRemovalPlan {
  const lines = imported[id];
  const nextLinked = linkedIds.filter((x) => x !== id);
  if (!lines) {
    return {
      removeWorkIndexes: [],
      removeMaterialIndexes: [],
      worker: null,
      problems: null,
      removePhotoIds: [],
      detach: true,
      linkedIds: nextLinked,
      notice: "Registrazione tolta. Le righe inserite in precedenza restano nel rapportino: toglile a mano se non servono.",
    };
  }
  let worker: WorkEntryRemovalPlan["worker"] = null;
  if (lines.hours > 0) {
    const idx = form.workers.findIndex((w) => w.employeeId === lines.employeeId);
    if (idx >= 0) {
      const left = Math.round((form.workers[idx].hours - lines.hours) * 10) / 10;
      worker = left > 0 ? { index: idx, hours: left } : { index: idx, remove: true };
    }
  }
  return {
    removeWorkIndexes: form.works.map((w, i) => (lines.workLineIds.includes(w.id) ? i : -1)).filter((i) => i >= 0),
    removeMaterialIndexes: form.materials.map((m, i) => (lines.materialLineIds.includes(m.id) ? i : -1)).filter((i) => i >= 0),
    worker,
    problems: lines.problems ? form.problems.split("\n").filter((l) => l !== lines.problems).join("\n") : null,
    removePhotoIds: lines.photoIds,
    detach: false,
    linkedIds: nextLinked,
    notice: null,
  };
}

/** Operazioni sul form usate per applicare i piani (react-hook-form nel componente, array nei test). */
export interface ImportFormAdapter {
  removeWorks(indexes: number[]): void;
  appendWork(line: ReportWorkLine): void;
  appendMaterial(line: ReportMaterialLine): void;
  removeMaterials(indexes: number[]): void;
  setWorkerHours(index: number, hours: number): void;
  appendWorker(worker: ReportWorker): void;
  removeWorker(index: number): void;
  setProblems(text: string): void;
}

/** Applica al form le righe di un piano di importazione, nell'ordine usato dal form. */
export function applyImportPlan(plan: WorkEntryImportPlan, form: ImportFormAdapter): void {
  if (plan.noop || !plan.freshIds.length) return;
  if (plan.removeEmptyWorkIndexes.length) form.removeWorks(plan.removeEmptyWorkIndexes);
  for (const w of plan.addWorks) form.appendWork(w);
  for (const m of plan.addMaterials) form.appendMaterial(m);
  for (const u of plan.setWorkerHours) form.setWorkerHours(u.index, u.hours);
  for (const w of plan.addWorkers) form.appendWorker(w);
  if (plan.problems !== null) form.setProblems(plan.problems);
}

/** Applica al form la rimozione delle righe di una registrazione. */
export function applyRemovalPlan(plan: WorkEntryRemovalPlan, form: ImportFormAdapter): void {
  if (plan.detach) return;
  if (plan.removeWorkIndexes.length) form.removeWorks(plan.removeWorkIndexes);
  if (plan.removeMaterialIndexes.length) form.removeMaterials(plan.removeMaterialIndexes);
  if (plan.worker) {
    if ("remove" in plan.worker) form.removeWorker(plan.worker.index);
    else form.setWorkerHours(plan.worker.index, plan.worker.hours);
  }
  if (plan.problems !== null) form.setProblems(plan.problems);
}
