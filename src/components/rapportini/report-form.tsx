"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm, useWatch, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CircleX, Lock, Plus, Send, Trash2, TriangleAlert, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, FormSection } from "@/components/shared/form-field";
import { InlineNote } from "@/components/shared/inline-note";
import { StickyActionBar } from "@/components/shared/sticky-action-bar";
import { Combobox } from "@/components/shared/combobox";
import { PhotoPicker, type PickedPhoto } from "@/components/shared/photos";
import { reportDraftFormSchema, reportSchema, type ReportInput } from "@/lib/validation/schemas";
import { quantityInputProps } from "@/lib/domain/quantity";
import { postedLines, saveReportDraft, submitReport, type PostedLine, submittedMessage } from "@/features/reports/service";
import { DEMO_STEP_REPORT_SENT, markDemoStep } from "@/components/layout/demo-tour";
import { WorkEntriesImport } from "@/components/rapportini/work-entries-import";
import { importableWorkEntries } from "@/features/worker/service";
import {
  applyImportPlan,
  applyRemovalPlan,
  planWorkEntryImport,
  planWorkEntryRemoval,
  type ImportedLines,
  type ImportFormAdapter,
} from "@/features/reports/work-entry-import";
import { deliveredNotDeclaredForLines, directUnloadOverlaps } from "@/features/reports/direct-unload-check";
import { blobRepository } from "@/repositories/local/indexeddb-blob-repository";
import { useActions, useCurrentUser, useDb, useVisibleSiteIds } from "@/store/hooks";
import { appStore } from "@/store/app-store";
import type { MaterialSource } from "@/lib/domain/allowed-sources";
import { knownEmployee } from "@/lib/domain/people";
import { MATERIAL_SOURCE, UNIT, WEATHER } from "@/config/labels";
import { todayISO } from "@/lib/utils/dates";
import { formatDate, formatQty } from "@/lib/utils/format";
import { uuid } from "@/lib/utils/id";
import { useOperationKey } from "@/hooks/use-operation-key";
import { cn } from "@/lib/utils";
import { KEY_CONFLICT_TITLE, isKeyConflict } from "@/lib/domain/key-conflict";
import { toast } from "sonner";
import type { DailyReport, Weather, WorkEntry } from "@/types/domain";
import { availabilityOf, reportWorkerOptions } from "@/lib/domain/people";

const NONE = "__none__";

function initialValues(report: DailyReport | undefined, siteId: string | null): ReportInput {
  if (report) {
    return {
      siteId: report.siteId,
      date: report.date,
      weather: report.weather,
      temperature: report.temperature,
      workers: report.workers.map((w) => ({ ...w })),
      works: report.works.map((w) => ({ ...w })),
      materials: report.materials.map((m) => ({ ...m })),
      problems: report.problems,
      delays: report.delays,
      incident: { ...report.incident },
      notes: report.notes,
      photoIds: [...report.photoIds],
    };
  }
  return {
    siteId: siteId ?? "",
    date: todayISO(),
    weather: "sereno",
    temperature: null,
    workers: [],
    works: [{ id: uuid(), description: "", activityId: null, quantity: null, unit: "" }],
    materials: [],
    problems: "",
    delays: "",
    incident: { occurred: false, description: "" },
    notes: "",
    photoIds: [],
  };
}

/**
 * Form del rapportino giornaliero, pensato per lo smartphone del capocantiere.
 * "Salva bozza" accetta dati incompleti; "Invia" applica la validazione completa
 * e, nella stessa operazione, scarica dal magazzino i materiali "da magazzino".
 */
/** «Correggi e rinvia» di un salvataggio rifiutato nella coda: dati, rapportino e chiave della voce. */
export interface ReportCorrection {
  values: ReportInput;
  reportId: string;
  /** Il rapportino esiste già sul server (modifica di una bozza): altrimenti è nuovo con questo id. */
  existing: boolean;
  operationKey: string;
}

export function ReportForm({
  report,
  defaultSiteId,
  importIds,
  correction,
}: {
  report?: DailyReport;
  defaultSiteId?: string | null;
  importIds?: string[];
  correction?: ReportCorrection;
}) {
  const db = useDb();
  const me = useCurrentUser();
  const router = useRouter();
  const visible = useVisibleSiteIds();
  const { runAsync, pending } = useActions();

  const sites = db.sites.filter(
    (s) => !s.deletedAt && (!visible || visible.has(s.id)) && (["attivo", "in_ritardo", "sospeso", "pianificazione"].includes(s.status) || s.id === report?.siteId),
  );
  const initialSite = report?.siteId ?? (defaultSiteId && sites.some((s) => s.id === defaultSiteId) ? defaultSiteId : sites[0]?.id ?? null);

  const [reportId, setReportId] = useState<string | undefined>(correction?.existing ? correction.reportId : report?.id);
  // Id del nuovo rapportino, generato all'apertura del modulo: i reinvii usano sempre lo stesso.
  const [draftId] = useState(() => (correction && !correction.existing ? correction.reportId : uuid()));
  // Chiavi della coda offline: la stessa per ogni reinvio del salvataggio e dell'invio.
  const [saveKey, renewSaveKey] = useOperationKey(correction?.operationKey);
  const [submitKey, renewSubmitKey] = useOperationKey();
  const [photos, setPhotos] = useState<PickedPhoto[]>(() =>
    (report?.photoIds ?? []).flatMap((pid) => {
      const p = db.photos.find((x) => x.id === pid);
      return p
        ? [{ id: p.id, fileName: p.fileName, sizeBytes: p.sizeBytes, width: p.width, height: p.height, caption: p.caption, takenAt: p.takenAt, storage: p.storage, isNew: false }]
        : [];
    }),
  );
  const [busy, setBusy] = useState(false);
  const [defaults] = useState(() => correction?.values ?? initialValues(report, initialSite));
  /** Registrazioni degli operai usate per compilare il rapportino (salvate con il rapportino). */
  const [linkedIds, setLinkedIds] = useState<string[]>(() => [...(report?.workEntryIds ?? [])]);
  const [imported, setImported] = useState<Record<string, ImportedLines>>({});
  const [importNotice, setImportNotice] = useState<string | null>(null);
  /**
   * Registrazioni già salvate nel rapportino e tolte in questa sessione del form: le loro righe
   * (lavorazione, ore, materiali) sono rimaste nel rapportino. Reinserirle le ricollega soltanto,
   * senza aggiungere di nuovo le righe (eviterebbe materiali e ore doppi, quindi un doppio scarico).
   */
  const [detached, setDetached] = useState<string[]>([]);

  // Lo schema del modulo conosce l'unità del materiale scelto: precisione controllata come nel servizio.
  const resolver = useMemo(() => zodResolver(reportDraftFormSchema((id) => db.products.find((p) => p.id === id)?.unit)), [db.products]);
  const form = useForm<ReportInput>({ resolver, defaultValues: defaults, mode: "onTouched" });
  const { register, control, handleSubmit, formState, setError, getValues, setValue, clearErrors, getFieldState } = form;
  /**
   * Errore di una riga (squadra, lavorazioni, materiali) da mostrare: solo dopo che l'utente
   * ha toccato o modificato il campo, oppure ha provato a salvare/inviare. La validazione
   * resta attiva comunque: qui si decide solo quando renderla visibile.
   */
  const rowError = (name: FieldPath<ReportInput>): string | undefined => {
    const st = getFieldState(name, formState);
    return formState.isSubmitted || st.isTouched ? st.error?.message : undefined;
  };
  const errors = formState.errors;
  const workers = useFieldArray({ control, name: "workers" });
  const works = useFieldArray({ control, name: "works" });
  const materials = useFieldArray({ control, name: "materials" });

  const siteId = useWatch({ control, name: "siteId" });
  const watchedWorkers = useWatch({ control, name: "workers" });
  const watchedMaterials = useWatch({ control, name: "materials" });
  const incidentOccurred = useWatch({ control, name: "incident.occurred" });
  const reportDate = useWatch({ control, name: "date" });

  const activeEmployees = db.employees.filter((e) => availabilityOf(e) !== "non_attivo");
  const crew = activeEmployees.filter((e) => e.siteId === siteId);
  // Personale leggibile e, in prestito, le persone di altri cantieri dall'elenco dei nomi (modalità Supabase).
  const workerOptions = reportWorkerOptions(db);
  const siteActivities = db.activities.filter((a) => a.siteId === siteId && a.status !== "completata");
  const products = db.products.filter((p) => p.active || watchedMaterials?.some((m) => m.productId === p.id));
  const productOptions = products.map((p) => ({ value: p.id, label: p.name, description: `${p.sku} · ${UNIT[p.unit].label}`, keywords: [p.sku] }));
  const totalHours = (watchedWorkers ?? []).reduce((s, w) => s + (Number.isFinite(w.hours) ? w.hours : 0), 0);
  const posted = useMemo(() => (reportId ? postedLines(db, reportId) : new Map<string, PostedLine>()), [db, reportId]);
  const postedIds = new Set((report?.materials ?? []).filter((m) => m.movementId).map((m) => m.id));
  // Possibile doppio scarico (solo avvisi: nessuna modifica automatica, nessun blocco). I dati non bastano a
  // stabilire se è lo stesso materiale: si segnalano lo «Registra consumo» dello stesso giorno e il materiale
  // consegnato al cantiere (richieste, scarichi manuali) non ancora indicato come usato nei rapportini.
  const unloadOverlaps = useMemo(
    () => directUnloadOverlaps(db, { siteId, date: reportDate, materials: watchedMaterials ?? [] }),
    [db, siteId, reportDate, watchedMaterials],
  );
  const deliveredOpen = useMemo(
    () => deliveredNotDeclaredForLines(db, { siteId, reportId: reportId ?? null, materials: watchedMaterials ?? [] }),
    [db, siteId, reportId, watchedMaterials],
  );
  // Magazzini temporanei ammessi per questo rapportino (0017): mai un magazzino fisso.
  const [sources, setSources] = useState<MaterialSource[]>([]);
  const workerKey = (watchedWorkers ?? []).map((w) => w.employeeId).join(",");
  useEffect(() => {
    if (!siteId) return;
    let alive = true;
    const authorId = report?.authorId ?? me.id;
    const workersNow = workerKey ? workerKey.split(",").filter(Boolean).map((employeeId) => ({ employeeId, hours: 0 })) : [];
    appStore
      .materialSources(siteId, { id: reportId ?? "nuovo", siteId, authorId, workers: workersNow }, Boolean(reportId))
      .then((rows) => alive && setSources(rows))
      .catch(() => alive && setSources([]));
    return () => {
      alive = false;
    };
  }, [siteId, reportId, report?.authorId, me.id, workerKey, db.movements]);
  const sourceWarehouses = [...new Map(sources.map((x) => [x.warehouseId, x])).values()];
  const availableIn = (wh: string | null | undefined, pid: string | null | undefined) =>
    wh && pid ? (sources.find((x) => x.warehouseId === wh && x.productId === pid)?.available ?? 0) : null;
  const authorEmployee = report ? db.users.find((u) => u.id === report.authorId)?.employeeId ?? null : me.employeeId;
  const usedByOptions = [...new Set([...(watchedWorkers ?? []).map((w) => w.employeeId).filter(Boolean), ...(authorEmployee ? [authorEmployee] : [])])]
    .map((id) => ({ id, name: knownEmployee(db, id)?.name ?? "Persona" }));
  const siteLocked = postedIds.size > 0;

  const linkedOnSite = (site: string) => linkedIds.filter((id) => db.workEntries.find((w) => w.id === id)?.siteId === site);

  /** Operazioni di react-hook-form usate per applicare i piani di importazione/rimozione. */
  const formAdapter: ImportFormAdapter = {
    removeWorks: (idx) => works.remove(idx),
    appendWork: (line) => works.append(line, { shouldFocus: false }),
    appendMaterial: (line) => materials.append(line, { shouldFocus: false }),
    removeMaterials: (idx) => materials.remove(idx),
    setWorkerHours: (index, hours) => setValue(`workers.${index}.hours`, hours, { shouldDirty: true }),
    appendWorker: (worker) => workers.append(worker),
    removeWorker: (index) => workers.remove(index),
    setProblems: (text) => setValue("problems", text, { shouldDirty: true }),
  };

  /**
   * Inserisce nel form registrazioni confermate: lavorazione, ore dell'operaio, materiali
   * (da magazzino: lo scarico avverrà solo all'invio del rapportino), note e foto.
   * La registrazione resta collegata al rapportino: non può essere importata due volte.
   * La logica è in `planWorkEntryImport` (verificata dai test).
   */
  const importEntries = (entries: WorkEntry[]) => {
    const plan = planWorkEntryImport(
      db,
      entries,
      { works: getValues("works"), workers: getValues("workers"), problems: getValues("problems"), photoIds: photos.map((p) => p.id) },
      { linkedIds, detached },
      uuid,
    );
    if (plan.noop) return;
    applyImportPlan(plan, formAdapter);
    setLinkedIds(plan.linkedIds);
    setDetached(plan.detached);
    if (plan.freshIds.length) {
      const added = plan.addPhotoIds.flatMap((pid) => {
        const p = db.photos.find((x) => x.id === pid);
        return p ? [{ id: p.id, fileName: p.fileName, sizeBytes: p.sizeBytes, width: p.width, height: p.height, caption: p.caption, takenAt: p.takenAt, storage: p.storage, isNew: false }] : [];
      });
      setPhotos([...photos, ...added]);
      setImported((prev) => ({ ...prev, ...plan.imported }));
      clearErrors(["workers", "works"]);
    }
    if (plan.notice !== undefined) setImportNotice(plan.notice);
  };

  /** Toglie la registrazione dal rapportino e, se inserite ora, anche le righe che aveva aggiunto. */
  const removeEntry = (id: string) => {
    const plan = planWorkEntryRemoval(
      id,
      imported,
      { works: getValues("works"), materials: getValues("materials"), workers: getValues("workers"), problems: getValues("problems") },
      linkedIds,
    );
    applyRemovalPlan(plan, formAdapter);
    if (plan.detach) {
      setDetached((prev) => (prev.includes(id) ? prev : [...prev, id]));
    } else {
      if (plan.removePhotoIds.length) setPhotos((prev) => prev.filter((p) => !plan.removePhotoIds.includes(p.id)));
      setImported((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
    setImportNotice(plan.notice);
    setLinkedIds((prev) => prev.filter((x) => x !== id));
  };

  // Registrazioni preselezionate dalla pagina "Lavori degli operai" (?lavori=...)
  const preImported = useRef(false);
  useEffect(() => {
    if (preImported.current || !importIds?.length || !siteId) return;
    // Rinviato di un tick: il form è montato e il doppio avvio in sviluppo non importa due volte.
    const t = window.setTimeout(() => {
      if (preImported.current) return;
      preImported.current = true;
      const available = importableWorkEntries(db, siteId, reportId).filter((w) => importIds.includes(w.id));
      if (available.length) importEntries(available);
      if (available.length < importIds.length) {
        toast.warning("Alcune registrazioni non sono state inserite: non sono confermate, sono di un altro cantiere o sono già in un rapportino.");
      }
    }, 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo all'apertura del form
  }, [siteId]);

  const addCrew = () => {
    const present = new Set(getValues("workers").map((w) => w.employeeId));
    const missing = crew.filter((e) => !present.has(e.id));
    missing.forEach((e) => workers.append({ employeeId: e.id, hours: 8 }));
    if (missing.length) clearErrors("workers");
  };

  /** Salva la bozza. `queued`: salvata solo sul dispositivo (senza campo), non ancora sul server. */
  const persist = async (values: ReportInput): Promise<{ id: string; queued: boolean } | null> => {
    const links = linkedOnSite(values.siteId);
    const res = await runAsync(
      saveReportDraft,
      {
        id: reportId,
        newId: reportId ? undefined : draftId,
        values: { ...values, photoIds: photos.map((p) => p.id) },
        photos,
        workEntryIds: links.length || report?.workEntryIds?.length ? links : undefined,
      },
      { silent: true, operationKey: saveKey },
    );
    if (!res.ok) {
      if (isKeyConflict(res.error)) {
        // Stessa chiave con dati diversi: il salvataggio precedente può essere già arrivato. Nuova chiave e rilettura.
        renewSaveKey();
        void appStore.refresh("completo");
        toast.error(`${KEY_CONFLICT_TITLE}: ho riletto il rapportino dal server. Controlla i dati e salva di nuovo.`);
      }
      return null;
    }
    renewSaveKey();
    if ((res.value as { workNotLinked?: boolean }).workNotLinked) {
      // Ripiego su save_daily_report: rapportino salvato, lavori NON collegati (restano confermati e ricollegabili).
      toast.warning("Rapportino salvato, ma i lavori non sono stati collegati: il server non ha ancora la funzione dei lavori. Avvisa il titolare.", { duration: 20000 });
    }
    if (res.queued) {
      // Non è sul server: la pagina del rapportino non esiste ancora. Le modifiche successive restano sulla stessa bozza.
      if (!reportId) setReportId(res.value.id);
      return { id: res.value.id, queued: true };
    }
    await Promise.all(res.value.removedPhotoIds.map((pid) => blobRepository.delete(pid).catch(() => undefined)));
    setPhotos((prev) => prev.map((p) => ({ ...p, isNew: false })));
    if (!reportId) {
      setReportId(res.value.id);
      // Da qui in poi le modifiche aggiornano la stessa bozza (niente duplicati)
      window.history.replaceState(null, "", `/rapportini/${res.value.id}/modifica`);
    }
    return { id: res.value.id, queued: false };
  };

  const onSaveDraft = handleSubmit(async (values) => {
    if (busy) return;
    setBusy(true);
    const saved = await persist(values);
    setBusy(false);
    if (saved?.queued) {
      router.push("/rapportini");
    } else if (saved) {
      toast.success("Bozza salvata");
      router.push(`/rapportini/${saved.id}`);
    }
  });

  const onSubmitReport = handleSubmit(async (values) => {
    const full = reportSchema.safeParse({ ...values, photoIds: photos.map((p) => p.id) });
    if (!full.success) {
      for (const issue of full.error.issues) {
        const path = issue.path.join(".") as Parameters<typeof setError>[0];
        setError(path || "root", { message: issue.message });
      }
      toast.error(full.error.issues[0]?.message ?? "Completa i campi obbligatori");
      return;
    }
    if (busy) return;
    setBusy(true);
    const saved = await persist(values);
    if (!saved) {
      setBusy(false);
      return;
    }
    const id = saved.id;
    const res = await runAsync(submitReport, { id }, {
      success: submittedMessage,
      operationKey: submitKey,
    });
    setBusy(false);
    if (!res.ok) return; // invio non riuscito: il passo del percorso demo resta da completare
    renewSubmitKey();
    if (saved.queued || res.queued) {
      // Salvataggio e invio restano in coda, nell'ordine: il rapportino compare «In attesa di invio» nell'elenco.
      router.push("/rapportini");
      return;
    }
    markDemoStep(DEMO_STEP_REPORT_SENT);
    router.push(`/rapportini/${id}`);
  });

  const cancel = async () => {
    await Promise.all(photos.filter((p) => p.isNew).map((p) => blobRepository.delete(p.id).catch(() => undefined)));
    router.back();
  };

  return (
    <form noValidate onSubmit={(e) => e.preventDefault()} className="grid grid-cols-1 gap-4 pb-28 lg:pb-4">
      {report?.status === "respinto" && report.rejectionReason && (
        <InlineNote tone="danger" icon={CircleX} title="Rapportino respinto dal titolare">
          {report.rejectionReason}
        </InlineNote>
      )}

      <FormSection title="1. Dati generali">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Cantiere" required error={errors.siteId?.message} className="sm:col-span-2" hint={siteLocked ? "Non modificabile: i materiali sono già stati scaricati" : undefined}>
            <Controller
              control={control}
              name="siteId"
              render={({ field }) => (
                <Select value={field.value || undefined} onValueChange={field.onChange} disabled={siteLocked}>
                  <SelectTrigger className="w-full" aria-invalid={Boolean(errors.siteId)}><SelectValue placeholder="Seleziona il cantiere" /></SelectTrigger>
                  <SelectContent>
                    {sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              )}
            />
          </Field>
          <Field label="Data" required error={errors.date?.message} htmlFor="r-date">
            <Input id="r-date" type="date" max={todayISO()} {...register("date")} aria-invalid={Boolean(errors.date)} />
          </Field>
          <Field label="Temperatura (°C)" error={errors.temperature?.message} htmlFor="r-temp" hint="Facoltativa">
            <Input
              id="r-temp"
              type="number"
              inputMode="numeric"
              step="1"
              {...register("temperature", { setValueAs: (v) => (v === "" || v === null || v === undefined ? null : Number(v)) })}
            />
          </Field>
        </div>
        <Field label="Meteo">
          <Controller
            control={control}
            name="weather"
            render={({ field }) => (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6" role="radiogroup" aria-label="Meteo">
                {(Object.keys(WEATHER) as Weather[]).map((w) => (
                  <Button key={w} type="button" role="radio" aria-checked={field.value === w} variant={field.value === w ? "default" : "outline"} onClick={() => field.onChange(w)}>
                    {WEATHER[w]}
                  </Button>
                ))}
              </div>
            )}
          />
        </Field>
      </FormSection>

      <WorkEntriesImport
        siteId={siteId}
        reportId={reportId}
        linkedIds={linkedOnSite(siteId)}
        notice={importNotice}
        disabled={busy}
        onImport={importEntries}
        onRemove={removeEntry}
      />

      <FormSection title="2. Personale presente" description={`${workers.fields.length} persone · ${totalHours.toLocaleString("it-IT")} ore totali. Le ore servono alla stima dei costi: non sono una rilevazione presenze certificata.`}>
        {workers.fields.length === 0 && <p className="text-sm text-muted-foreground">Nessuna persona indicata.</p>}
        <ul className="grid grid-cols-1 gap-2">
          {workers.fields.map((f, i) => {
            const chosen = new Set((watchedWorkers ?? []).map((w, j) => (j === i ? null : w.employeeId)));
            return (
              <li key={f.id} className="grid grid-cols-[1fr_5.5rem_auto] items-start gap-2">
                <div className="min-w-0">
                <Controller
                  control={control}
                  name={`workers.${i}.employeeId`}
                  render={({ field }) => (
                    <Select value={field.value || undefined} onValueChange={field.onChange} onOpenChange={(o) => { if (!o) field.onBlur(); }}>
                      <SelectTrigger className="w-full" aria-label="Persona" aria-invalid={Boolean(rowError(`workers.${i}.employeeId`))}><SelectValue placeholder="Seleziona persona" /></SelectTrigger>
                      <SelectContent>
                        {workerOptions.map((o) => (
                          <SelectItem key={o.id} value={o.id} disabled={chosen.has(o.id)}>
                            {o.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                {rowError(`workers.${i}.employeeId`) && <p className="mt-1 text-xs text-danger">{rowError(`workers.${i}.employeeId`)}</p>}
                </div>
                <div>
                  <Input type="number" inputMode="decimal" step="0.5" min={0.5} max={16} aria-label="Ore lavorate" {...register(`workers.${i}.hours`, { valueAsNumber: true })} aria-invalid={Boolean(rowError(`workers.${i}.hours`))} />
                  {rowError(`workers.${i}.hours`) && <p className="mt-1 text-xs text-danger">{rowError(`workers.${i}.hours`)}</p>}
                </div>
                <Button type="button" variant="ghost" size="icon" onClick={() => workers.remove(i)} aria-label="Rimuovi persona"><Trash2 className="text-muted-foreground" /></Button>
              </li>
            );
          })}
        </ul>
        {errors.workers?.message && <p className="text-xs font-medium text-danger" role="alert">{errors.workers.message}</p>}
        {errors.workers?.root?.message && <p className="text-xs font-medium text-danger" role="alert">{errors.workers.root.message}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => workers.append({ employeeId: "", hours: 8 })}><Plus /> Aggiungi persona</Button>
          {crew.length > 0 && <Button type="button" variant="outline" onClick={addCrew}><Users /> Aggiungi squadra del cantiere ({crew.length})</Button>}
        </div>
      </FormSection>

      <FormSection title="3. Lavorazioni svolte">
        <ul className="grid grid-cols-1 gap-3">
          {works.fields.map((f, i) => (
            <li key={f.id} className="grid grid-cols-1 gap-2 rounded-md border bg-muted/20 p-3">
              <div className="flex items-start gap-2">
                <Textarea rows={2} placeholder="Descrivi la lavorazione (es. posa blocchi forati piano primo, lato nord)" {...register(`works.${i}.description`)} aria-invalid={Boolean(rowError(`works.${i}.description`))} aria-label="Descrizione lavorazione" />
                <Button type="button" variant="ghost" size="icon" onClick={() => works.remove(i)} aria-label="Rimuovi lavorazione"><Trash2 className="text-muted-foreground" /></Button>
              </div>
              {rowError(`works.${i}.description`) && <p className="text-xs text-danger">{rowError(`works.${i}.description`)}</p>}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_7rem_6rem]">
                <Controller
                  control={control}
                  name={`works.${i}.activityId`}
                  render={({ field }) => (
                    <Select value={field.value ?? NONE} onValueChange={(v) => field.onChange(v === NONE ? null : v)}>
                      <SelectTrigger className="col-span-2 w-full sm:col-span-1" aria-label="Attività collegata"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Nessuna attività collegata</SelectItem>
                        {siteActivities.map((a) => <SelectItem key={a.id} value={a.id}>{a.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  )}
                />
                <Input type="number" inputMode="decimal" step="any" min={0} placeholder="Quantità" aria-label="Quantità eseguita" {...register(`works.${i}.quantity`, { setValueAs: (v) => (v === "" || v === null || v === undefined ? null : Number(v)) })} />
                <Input placeholder="Unità (m², m…)" aria-label="Unità di misura" maxLength={20} {...register(`works.${i}.unit`)} />
              </div>
            </li>
          ))}
        </ul>
        {errors.works?.message && <p className="text-xs font-medium text-danger" role="alert">{errors.works.message}</p>}
        {errors.works?.root?.message && <p className="text-xs font-medium text-danger" role="alert">{errors.works.root.message}</p>}
        <div>
          <Button type="button" variant="outline" onClick={() => works.append({ id: uuid(), description: "", activityId: null, quantity: null, unit: "" })}><Plus /> Aggiungi lavorazione</Button>
        </div>
      </FormSection>

      <FormSection
        title="4. Materiali utilizzati"
        description="«Materiale affidato»: dal furgone, dalla squadra o dal magazzino del cantiere; all'invio viene registrato il consumo con chi l'ha usato. «Già presente in cantiere»: solo informazione, senza movimenti. Dal magazzino fisso non si preleva più: serve prima un affidamento."
      >
        {materials.fields.length === 0 && <p className="text-sm text-muted-foreground">Nessun materiale indicato.</p>}
        {sourceWarehouses.length === 0 && (
          <InlineNote tone="info">Nessun materiale affidato disponibile per questo cantiere: chiedi al titolare un affidamento (al furgone, alla squadra o al magazzino del cantiere).</InlineNote>
        )}
        <ul className="grid grid-cols-1 gap-3">
          {materials.fields.map((f, i) => {
            const line = watchedMaterials?.[i];
            const locked = postedIds.has(f.id) || postedIds.has(line?.id ?? "");
            const already = posted.get(line?.id ?? "")?.net ?? 0;
            const product = db.products.find((p) => p.id === line?.productId);
            const available = line?.source === "affidato" ? availableIn(line.warehouseId, line.productId) : null;
            const delta = Number.isFinite(line?.quantity) ? (line?.quantity ?? 0) - already : 0;
            const over = line?.source === "affidato" && available !== null && delta > available;
            const legacy = line?.source === "magazzino";
            const lockedWh = locked ? db.warehouses.find((w) => w.id === line?.warehouseId)?.name ?? "magazzino" : null;
            return (
              <li key={f.id} className={cn("grid grid-cols-1 gap-2 rounded-md border p-3", locked ? "bg-muted/40" : "bg-muted/20")}>
                {locked && (
                  <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                    <Lock className="size-3.5" /> Già scaricati {product ? formatQty(already, product.unit) : already} da {lockedWh}: articolo, magazzino e persona sono bloccati. Se cambi la quantità o togli la riga, all&apos;invio la differenza sarà registrata come rettifica tracciabile.
                  </p>
                )}
                {legacy && !locked && (
                  <p role="alert" className="flex items-start gap-1.5 text-xs font-medium text-danger">
                    <TriangleAlert className="mt-px size-3.5 shrink-0" /> Prelievo diretto dal magazzino fisso: non è più ammesso. Sostituisci la riga con materiale affidato prima di inviare.
                  </p>
                )}
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <Controller
                      control={control}
                      name={`materials.${i}.productId`}
                      render={({ field }) => (
                        <Combobox value={field.value || null} onChange={field.onChange} onBlur={field.onBlur} options={productOptions} placeholder="Cerca prodotto…" disabled={locked} invalid={Boolean(rowError(`materials.${i}.productId`))} />
                      )}
                    />
                  </div>
                  <Button type="button" variant="ghost" size="icon" onClick={() => materials.remove(i)} aria-label={locked ? "Rimuovi materiale (verrà registrato il reso)" : "Rimuovi materiale"}><Trash2 className="text-muted-foreground" /></Button>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-[8rem_1fr_1fr]">
                  <div>
                    <div className="relative">
                      <Input type="number" {...quantityInputProps(product?.unit)} min={0} aria-label="Quantità" {...register(`materials.${i}.quantity`, { valueAsNumber: true })} aria-invalid={Boolean(rowError(`materials.${i}.quantity`)) || over} className="pr-12" />
                      {product && <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-xs text-muted-foreground">{UNIT[product.unit].short}</span>}
                    </div>
                    {rowError(`materials.${i}.quantity`) && <p className="mt-1 text-xs text-danger">{rowError(`materials.${i}.quantity`)}</p>}
                  </div>
                  <Controller
                    control={control}
                    name={`materials.${i}.source`}
                    render={({ field }) => (
                      <div className="grid grid-cols-2 gap-1 rounded-md border bg-white p-0.5" role="radiogroup" aria-label="Provenienza">
                        {(["affidato", "cantiere"] as const).map((src) => (
                          <button
                            key={src}
                            type="button"
                            role="radio"
                            aria-checked={field.value === src}
                            disabled={locked}
                            onClick={() => {
                              field.onChange(src);
                              if (src === "cantiere") {
                                setValue(`materials.${i}.warehouseId`, null);
                                setValue(`materials.${i}.employeeId`, null);
                              } else if (!getValues(`materials.${i}.warehouseId`) || legacy) {
                                setValue(`materials.${i}.warehouseId`, sourceWarehouses[0]?.warehouseId ?? null);
                              }
                            }}
                            className={cn("min-h-9 rounded px-2 py-1.5 text-xs font-medium disabled:opacity-60", field.value === src ? "bg-navy text-white" : "text-muted-foreground hover:bg-muted")}
                          >
                            {src === "affidato" ? "Affidato" : MATERIAL_SOURCE.cantiere}
                          </button>
                        ))}
                      </div>
                    )}
                  />
                  {line?.source === "affidato" && !locked ? (
                    <Controller
                      control={control}
                      name={`materials.${i}.warehouseId`}
                      render={({ field }) => (
                        <Select value={field.value ?? undefined} onValueChange={field.onChange}>
                          <SelectTrigger className="col-span-2 w-full sm:col-span-1" aria-label="Da dove arriva"><SelectValue placeholder="Furgone, squadra o cantiere" /></SelectTrigger>
                          <SelectContent>
                            {sourceWarehouses.map((w) => (
                              <SelectItem key={w.warehouseId} value={w.warehouseId}>
                                {w.warehouseName}{w.responsibleName ? ` · ${w.responsibleName}` : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    />
                  ) : (
                    <p className="col-span-2 self-center text-xs text-muted-foreground sm:col-span-1">
                      {line?.source === "cantiere" ? "Nessun movimento di magazzino" : lockedWh ?? (legacy ? "Magazzino fisso" : "")}
                    </p>
                  )}
                </div>
                {!locked && (line?.source === "affidato" || line?.source === "magazzino") && product && (unloadOverlaps.has(line.id) || deliveredOpen.has(line.id)) && (
                  <div role="status" className="flex flex-col gap-2 rounded-md border border-l-[3px] border-l-amber bg-white px-3 py-2 text-xs sm:flex-row sm:items-center">
                    <p className="flex min-w-0 flex-1 gap-1.5">
                      <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
                      <span>
                        <span className="font-medium">Possibile doppio scarico.</span>{" "}
                        {unloadOverlaps.has(line.id) && (
                          <>
                            Il {formatDate(reportDate)} su questo cantiere risultano già scaricati {formatQty(unloadOverlaps.get(line.id)!.quantity, product.unit)} di {product.name} con «Registra consumo».{" "}
                          </>
                        )}
                        {deliveredOpen.has(line.id) && (
                          <>
                            Al cantiere risultano consegnati {formatQty(deliveredOpen.get(line.id)!.unaccounted, product.unit)} di {product.name}
                            {deliveredOpen.get(line.id)!.lastDeliveryAt ? ` (ultima consegna il ${formatDate(deliveredOpen.get(line.id)!.lastDeliveryAt!)})` : ""} non ancora indicati come usati nei rapportini.{" "}
                          </>
                        )}
                        Se è lo stesso materiale, indicalo come «Già presente in cantiere»; se l&apos;hai preso davvero dal materiale affidato, lascia la riga così.
                      </span>
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="shrink-0"
                      onClick={() => setValue(`materials.${i}.source`, "cantiere", { shouldDirty: true, shouldTouch: true })}
                    >
                      Segna «{MATERIAL_SOURCE.cantiere}»
                    </Button>
                  </div>
                )}
                {line?.source === "affidato" && (
                  <Controller
                    control={control}
                    name={`materials.${i}.employeeId`}
                    render={({ field }) => (
                      <Field label="Chi l'ha usato" htmlFor={`m-emp-${i}`}>
                        <Select value={field.value ?? undefined} onValueChange={field.onChange} disabled={locked}>
                          <SelectTrigger id={`m-emp-${i}`} className="w-full"><SelectValue placeholder="Scegli tra i presenti" /></SelectTrigger>
                          <SelectContent>
                            {(locked && field.value && !usedByOptions.some((o) => o.id === field.value)
                              ? [...usedByOptions, { id: field.value, name: knownEmployee(db, field.value)?.name ?? "Persona" }]
                              : usedByOptions
                            ).map((o) => <SelectItem key={o.id} value={o.id}>{o.name}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      </Field>
                    )}
                  />
                )}
                {line?.source === "affidato" && product && available !== null && !locked && (
                  <p className={cn("text-xs", over ? "font-medium text-danger" : "text-muted-foreground")}>
                    Disponibile: {formatQty(available, product.unit)}
                    {over ? " — quantità superiore alla disponibilità: riducila per poter inviare il rapportino." : ""}
                  </p>
                )}
                {locked && product && delta !== 0 && (
                  <p className="text-xs text-muted-foreground">
                    Rettifica all&apos;invio: {delta > 0 ? "consumo aggiuntivo di" : "reso di"} {formatQty(Math.abs(delta), product.unit)}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              materials.append(
                { id: uuid(), productId: "", quantity: Number.NaN, source: "affidato", warehouseId: sourceWarehouses[0]?.warehouseId ?? null, employeeId: authorEmployee ?? usedByOptions[0]?.id ?? null, movementId: null },
                { shouldFocus: false },
              )
            }
          >
            <Plus /> Aggiungi materiale
          </Button>
        </div>
      </FormSection>

      <FormSection title="5. Problemi e ritardi">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Field label="Problemi riscontrati" htmlFor="r-problems">
            <Textarea id="r-problems" rows={3} {...register("problems")} placeholder="Es. infiltrazione dal solaio del bagno" />
          </Field>
          <Field label="Ritardi e cause" htmlFor="r-delays">
            <Textarea id="r-delays" rows={3} {...register("delays")} placeholder="Es. consegna blocchi rinviata di un giorno" />
          </Field>
        </div>
      </FormSection>

      <FormSection title="6. Infortuni o incidenti (riservato)" description="Visibile solo al titolare e all'autore. È una nota interna: non sostituisce le comunicazioni e le procedure previste dalla normativa.">
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <Controller
            control={control}
            name="incident.occurred"
            render={({ field }) => <Checkbox checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />}
          />
          Si è verificato un infortunio o un incidente
        </label>
        {incidentOccurred && (
          <Field label="Descrizione dell'accaduto" htmlFor="r-incident">
            <Textarea id="r-incident" rows={3} {...register("incident.description")} />
          </Field>
        )}
      </FormSection>

      <FormSection title="7. Fotografie" description="Fino a 12 foto. Le immagini vengono ridimensionate e salvate solo in questo browser.">
        <PhotoPicker value={photos} onChange={setPhotos} max={12} disabled={busy} />
      </FormSection>

      <FormSection title="8. Note">
        <Textarea rows={3} {...register("notes")} aria-label="Note" placeholder="Altre informazioni utili per il titolare" />
      </FormSection>

      <StickyActionBar className="lg:[&>div]:justify-end">
        <Button type="button" variant="ghost" className="hidden sm:inline-flex" onClick={cancel} disabled={busy}>Annulla</Button>
        <Button type="button" variant="outline" size="lg" className="flex-1 lg:flex-none" onClick={onSaveDraft} disabled={busy || pending}>{busy ? "Invio…" : "Salva bozza"}</Button>
        <Button type="button" size="lg" className="flex-1 lg:flex-none" onClick={onSubmitReport} disabled={busy || pending}><Send /> {busy ? "Invio…" : "Invia rapportino"}</Button>
      </StickyActionBar>
    </form>
  );
}
