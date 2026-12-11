"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, CircleX, ClipboardCheck, CloudUpload, Eye, Lock, Pencil, Send, ShieldAlert, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/shared/page-header";
import { MoreActions } from "@/components/shared/more-actions";
import { StickyActionBar } from "@/components/shared/sticky-action-bar";
import { SectionCard, InfoItem } from "@/components/shared/section-card";
import { ListGroup, ListRow } from "@/components/shared/list-row";
import { InlineNote } from "@/components/shared/inline-note";
import { StatusBadge } from "@/components/shared/status-badge";
import { EmptyState } from "@/components/shared/empty-state";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { Field } from "@/components/shared/form-field";
import { AccessDenied, NotFoundState } from "@/components/shared/misc";
import { PhotoGallery } from "@/components/shared/photos";
import { approveReport, canSeeIncident, pendingReturns, regularizeReportReturn, deleteReportDraft, rejectReport, submitReport, takeReportInReview, submittedMessage } from "@/features/reports/service";
import { DEMO_STEP_REPORT_SENT, markDemoStep } from "@/components/layout/demo-tour";
import { blobRepository } from "@/repositories/local/indexeddb-blob-repository";
import { useActions, useCurrentUser, useDb, useOutbox, usePermission } from "@/store/hooks";
import { useOperationKey } from "@/hooks/use-operation-key";
import { canAccessSite } from "@/lib/permissions";
import { reportHours } from "@/lib/domain/metrics";
import { employeeName, userName } from "@/lib/domain/core";
import { MATERIAL_SOURCE, REPORT_STATUS, WEATHER } from "@/config/labels";
import { formatDate, formatDateLong, formatDateTime, formatNumber, formatQty } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { DailyReport } from "@/types/domain";

/** Celle delle tabelle di dettaglio (stesso aspetto di DataTable, allineate al titolo della sezione). */
const TH = "h-10 px-3 text-left text-xs font-semibold whitespace-nowrap text-muted-foreground-strong first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5";
const TD = "px-3 py-2.5 align-middle first:pl-4 last:pr-4 md:first:pl-5 md:last:pr-5";

function RejectDialog({ reportId, number, trigger }: { reportId: string; number: string; trigger: React.ReactNode }) {
  const { run } = useActions();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const save = () => {
    const res = run(rejectReport, { id: reportId, reason }, { success: `Rapportino ${number} respinto: il capocantiere riceverà la motivazione` });
    if (res.ok) setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={(o) => { if (o) setReason(""); setOpen(o); }}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Respingi rapportino {number}</DialogTitle>
          <DialogDescription>Il rapportino torna modificabile dall&apos;autore. I materiali già scaricati restano registrati.</DialogDescription>
        </DialogHeader>
        <Field label="Motivazione" required hint="Scrivi almeno 5 caratteri: la motivazione verrà mostrata al capocantiere.">
          <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Es. Mancano le ore di Paolo Conti e la quantità di intonaco." />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Annulla</Button>
          <Button variant="destructive" onClick={save}>Respingi</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * «Regolarizza reso» (solo titolare): resi del rapportino che l'invio non registra perché il magazzino d'origine
 * è chiuso. Il titolare sceglie un magazzino aperto e scrive il motivo; articolo, quantità e persona vengono dal
 * registro dei movimenti.
 */
function RegularizeReturns({ report }: { report: DailyReport }) {
  const db = useDb();
  const { runAsync } = useActions();
  const pending = pendingReturns(db, report);
  const [to, setTo] = useState<string>("");
  const [reason, setReason] = useState("");
  const [opKey, renewKey] = useOperationKey();
  if (pending.length === 0) return null;
  const open = db.warehouses.filter((w) => w.active);
  return (
    <SectionCard title="Regolarizza reso">
      <div className="grid gap-3">
        <InlineNote tone="warning">Il magazzino da cui era uscito il materiale è chiuso: il reso non si registra con l&apos;invio. Scegli dove rientra e scrivi il motivo.</InlineNote>
        {pending.map((p) => {
          const product = db.products.find((x) => x.id === p.productId);
          const origin = db.warehouses.find((w) => w.id === p.originWarehouseId)?.name ?? "magazzino chiuso";
          return (
            <div key={p.lineId} className="grid gap-2 rounded-md border p-3">
              <p className="text-sm">
                Reso di <strong>{product ? formatQty(p.quantity, product.unit) : p.quantity} {product?.name}</strong> uscito da {origin}
              </p>
              <Field label="Rientra in" htmlFor={`reg-to-${p.lineId}`}>
                <Select value={to || undefined} onValueChange={setTo}>
                  <SelectTrigger id={`reg-to-${p.lineId}`} className="w-full"><SelectValue placeholder="Magazzino aperto" /></SelectTrigger>
                  <SelectContent>{open.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              <Field label="Motivo" htmlFor={`reg-reason-${p.lineId}`}>
                <Textarea id={`reg-reason-${p.lineId}`} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Es. furgone dismesso, materiale riportato in magazzino" />
              </Field>
              <div>
                <Button
                  disabled={!to || reason.trim().length < 5}
                  onClick={async () => {
                    const res = await runAsync(regularizeReportReturn, { reportId: report.id, lineId: p.lineId, toWarehouseId: to, quantity: p.quantity, reason, operationKey: opKey }, { success: "Reso regolarizzato" });
                    if (res.ok) {
                      renewKey();
                      setReason("");
                    }
                  }}
                >
                  Regolarizza reso
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </SectionCard>
  );
}

/** Stato di magazzino di una riga materiale: nessun movimento, già scaricata o scarico previsto all'invio. */
function MovementInfo({ line }: { line: DailyReport["materials"][number] }) {
  const db = useDb();
  if (line.source === "cantiere") return <span className="text-muted-foreground">Nessun movimento di magazzino</span>;
  const mv = line.movementId ? db.movements.find((x) => x.id === line.movementId) : null;
  const wh = line.warehouseId ? db.warehouses.find((w) => w.id === line.warehouseId) : null;
  return mv ? (
    <span className="inline-flex items-center gap-1 text-success">
      <Lock className="size-3.5 shrink-0" aria-hidden /> Scaricato da {wh?.name} il {formatDate(mv.occurredAt)}
    </span>
  ) : (
    <span className="text-warning">{wh?.name ?? "—"} · scarico all&apos;invio</span>
  );
}

export function ReportDetail({ id }: { id: string }) {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const router = useRouter();
  const { run, runAsync } = useActions();
  const outbox = useOutbox();
  // Chiave dell'invio: la stessa per ogni reinvio dalla coda (il server non invia due volte).
  const [submitKey, renewSubmitKey] = useOperationKey();
  const queuedHere = outbox.entries.filter((e) => e.group === id);

  const report = db.dailyReports.find((r) => r.id === id);
  if (!report) return <NotFoundState what="Rapportino" backHref="/rapportini" backLabel="Torna ai rapportini" />;
  if (!(can("reports.create") || can("reports.review")) || !canAccessSite(db, user, report.siteId)) {
    return <AccessDenied message="Non hai accesso a questo rapportino." />;
  }

  const site = db.sites.find((s) => s.id === report.siteId);
  const editable = (report.status === "bozza" || report.status === "respinto") && (user.role === "admin" || report.authorId === user.id) && can("reports.create");
  const reviewable = can("reports.review") && (report.status === "inviato" || report.status === "da_revisionare");
  const canDelete = editable && report.status === "bozza";
  const photos = db.photos.filter((p) => report.photoIds.includes(p.id));
  const history = db.auditLogs.filter((l) => l.entityId === report.id).sort((a, b) => b.at.localeCompare(a.at));
  const showIncident = canSeeIncident(report, user);
  const hours = reportHours(report);
  // Azione principale della fase: su smartphone resta in una barra fissa in basso, da desktop nella testata.
  const hasPrimary = editable || reviewable;

  const onSubmit = async () => {
    const res = await runAsync(submitReport, { id: report.id }, {
      success: submittedMessage,
      operationKey: submitKey,
    });
    if (res.ok) renewSubmitKey();
    if (res.ok && !res.queued) markDemoStep(DEMO_STEP_REPORT_SENT);
    return res.ok;
  };

  const onDelete = async () => {
    const res = run(deleteReportDraft, { id: report.id }, { success: "Bozza eliminata" });
    if (res.ok) {
      await Promise.all(res.value.removedPhotoIds.map((pid) => blobRepository.delete(pid).catch(() => undefined)));
      router.push("/rapportini");
    }
  };

  return (
    <>
      <PageHeader
        back={{ href: "/rapportini", label: "Rapportini" }}
        title={`Rapportino ${report.number}`}
        meta={
          <>
            <StatusBadge def={REPORT_STATUS[report.status]} />
            <span className="text-muted-foreground">
              {formatDateLong(report.date)} ·{" "}
              {site ? (
                <Link href={`/cantieri/${site.id}`} className="underline-offset-2 hover:text-navy hover:underline">
                  {site.name}
                </Link>
              ) : (
                "—"
              )}{" "}
              · {userName(db, report.authorId)}
            </span>
          </>
        }
        actions={
          (hasPrimary || canDelete) && (
            <>
              {editable && (
                <Button asChild variant="outline">
                  <Link href={`/rapportini/${report.id}/modifica`}>
                    <Pencil /> Modifica
                  </Link>
                </Button>
              )}
              {reviewable && report.status === "inviato" && (
                <Button variant="outline" onClick={() => run(takeReportInReview, { id: report.id }, { success: "Rapportino preso in revisione" })}>
                  <Eye /> Prendi in revisione
                </Button>
              )}
              {hasPrimary && (
                <StickyActionBar>
                  {editable ? (
                    <ConfirmDialog
                      trigger={
                        <Button className="flex-1">
                          <Send /> Invia rapportino
                        </Button>
                      }
                      title="Inviare il rapportino?"
                      description={
                        report.materials.some((m) => m.source === "affidato" && !m.movementId)
                          ? "Dopo l'invio non sarà più modificabile. I materiali affidati verranno registrati come consumati sul cantiere."
                          : "Dopo l'invio non sarà più modificabile e verrà notificato al titolare."
                      }
                      confirmLabel="Invia rapportino"
                      onConfirm={onSubmit}
                    />
                  ) : (
                    <Button className="flex-1" onClick={() => run(approveReport, { id: report.id }, { success: `Rapportino ${report.number} approvato` })}>
                      <Check /> Approva rapportino
                    </Button>
                  )}
                </StickyActionBar>
              )}
              {(reviewable || canDelete) && (
                <MoreActions>
                  {reviewable && (
                    <RejectDialog
                      reportId={report.id}
                      number={report.number}
                      trigger={
                        <DropdownMenuItem variant="destructive" onSelect={(e) => e.preventDefault()}>
                          <X /> Respingi rapportino
                        </DropdownMenuItem>
                      }
                    />
                  )}
                  {canDelete && (
                    <ConfirmDialog
                      trigger={
                        <DropdownMenuItem variant="destructive" onSelect={(e) => e.preventDefault()}>
                          <Trash2 /> Elimina bozza
                        </DropdownMenuItem>
                      }
                      title="Eliminare la bozza?"
                      description="La bozza e le sue foto verranno eliminate definitivamente da questo browser."
                      confirmLabel="Elimina"
                      destructive
                      onConfirm={onDelete}
                    />
                  )}
                </MoreActions>
              )}
            </>
          )
        }
      />

      <div className={cn("space-y-4 md:space-y-6", hasPrimary && "pb-20 lg:pb-0")}>
        {queuedHere.length > 0 && (
          <InlineNote
            tone={queuedHere.some((e) => e.status !== "in_attesa") ? "danger" : "amber"}
            icon={CloudUpload}
            title={queuedHere.some((e) => e.status !== "in_attesa") ? "Operazione rifiutata su questo rapportino" : "In attesa di invio"}
            action={
              <Button size="sm" variant="outline" asChild>
                <Link href="/invii-in-attesa">Dettagli</Link>
              </Button>
            }
          >
            {queuedHere.map((e) => e.summary).join(" · ")}. Finché il server non conferma, qui vedi l&apos;ultima versione registrata.
          </InlineNote>
        )}
        {report.status === "respinto" && report.rejectionReason && (
          <InlineNote tone="danger" icon={CircleX} title={`Respinto da ${report.reviewedBy ? userName(db, report.reviewedBy) : "titolare"} il ${formatDateTime(report.reviewedAt)}`}>
            {report.rejectionReason}
          </InlineNote>
        )}
        {report.status === "approvato" && (
          <InlineNote
            tone="success"
            icon={ClipboardCheck}
            title={`Approvato da ${report.reviewedBy ? userName(db, report.reviewedBy) : "titolare"} il ${formatDateTime(report.reviewedAt)}`}
          />
        )}

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="grid min-w-0 grid-cols-1 content-start gap-4 xl:col-span-2">
            <SectionCard title="Dati generali">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-3">
                <InfoItem label="Cantiere" className="col-span-2">{site?.name ?? "—"}</InfoItem>
                <InfoItem label="Data">{formatDate(report.date)}</InfoItem>
                <InfoItem label="Meteo">{WEATHER[report.weather]}{report.temperature !== null ? ` · ${report.temperature} °C` : ""}</InfoItem>
                <InfoItem label="Compilato da">{userName(db, report.authorId)}</InfoItem>
                <InfoItem label="Inviato il">{report.submittedAt ? formatDateTime(report.submittedAt) : "Non ancora inviato"}</InfoItem>
              </dl>
            </SectionCard>

            <SectionCard title="Lavorazioni svolte" contentClassName="p-0">
              {report.works.length === 0 ? (
                <EmptyState compact title="Nessuna lavorazione indicata" />
              ) : (
                <ol className="divide-y">
                  {report.works.map((w, i) => {
                    const act = w.activityId ? db.activities.find((a) => a.id === w.activityId) : null;
                    return (
                      <li key={w.id} className="flex gap-3 px-4 py-3 md:px-5">
                        <span className="w-5 shrink-0 text-sm font-semibold text-muted-foreground tabular" aria-hidden>
                          {i + 1}.
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm text-foreground">{w.description || <span className="text-muted-foreground">Descrizione mancante</span>}</p>
                          <p className="mt-0.5 text-xs text-muted-foreground">{act ? `Attività: ${act.title}` : "Nessuna attività collegata"}</p>
                        </div>
                        {w.quantity !== null && (
                          <span className="shrink-0 text-sm font-medium tabular">
                            {formatNumber(w.quantity, 2)} {w.unit}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ol>
              )}
            </SectionCard>

            {user.role === "admin" && <RegularizeReturns report={report} />}
            <SectionCard title="Materiali utilizzati" contentClassName="p-0">
              {report.materials.length === 0 ? (
                <EmptyState compact title="Nessun materiale indicato" />
              ) : (
                <>
                  <div className="hidden md:block">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-surface-subtle/80">
                          <th scope="col" className={TH}>Prodotto</th>
                          <th scope="col" className={cn(TH, "text-right")}>Quantità</th>
                          <th scope="col" className={TH}>Provenienza</th>
                          <th scope="col" className={TH}>Magazzino</th>
                        </tr>
                      </thead>
                      <tbody>
                        {report.materials.map((m) => {
                          const p = db.products.find((x) => x.id === m.productId);
                          return (
                            <tr key={m.id} className="border-b border-border/70 last:border-0">
                              <td className={TD}>
                                <p className="font-medium text-foreground">{p?.name ?? "Prodotto non trovato"}</p>
                                {p && <p className="text-xs text-muted-foreground">{p.sku}</p>}
                              </td>
                              <td className={cn(TD, "text-right font-medium whitespace-nowrap tabular")}>{p ? formatQty(m.quantity, p.unit) : m.quantity}</td>
                              <td className={cn(TD, "whitespace-nowrap")}>{MATERIAL_SOURCE[m.source]}</td>
                              <td className={cn(TD, "text-xs")}>
                                <MovementInfo line={m} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <ul className="divide-y md:hidden">
                    {report.materials.map((m) => {
                      const p = db.products.find((x) => x.id === m.productId);
                      return (
                        <li key={m.id} className="px-4 py-3">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-sm font-medium text-foreground">{p?.name ?? "Prodotto non trovato"}</p>
                              <p className="text-xs text-muted-foreground">
                                {p ? `${p.sku} · ` : ""}
                                {MATERIAL_SOURCE[m.source]}
                              </p>
                            </div>
                            <p className="shrink-0 text-sm font-semibold tabular">{p ? formatQty(m.quantity, p.unit) : m.quantity}</p>
                          </div>
                          {m.source !== "cantiere" && (
                            <p className="mt-1 text-xs">
                              <MovementInfo line={m} />
                            </p>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </SectionCard>

            {(report.problems || report.delays || report.notes) && (
              <SectionCard title="Problemi, ritardi e note">
                <dl className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <InfoItem label="Problemi">{report.problems || "—"}</InfoItem>
                  <InfoItem label="Ritardi">{report.delays || "—"}</InfoItem>
                  <InfoItem label="Note">{report.notes || "—"}</InfoItem>
                </dl>
              </SectionCard>
            )}

            {showIncident && report.incident.occurred && (
              <SectionCard
                title={
                  <span className="flex items-center gap-2">
                    <ShieldAlert className="size-4 text-danger" aria-hidden /> Infortunio / incidente (riservato)
                  </span>
                }
              >
                <p className="text-sm">{report.incident.description || "Nessuna descrizione."}</p>
                <p className="mt-2 text-xs text-muted-foreground">Visibile solo al titolare e all&apos;autore del rapportino.</p>
              </SectionCard>
            )}

            {(report.workEntryIds?.length ?? 0) > 0 && (
              <SectionCard title="Lavori degli operai usati" description="Registrazioni confermate da cui è stato compilato il rapportino" contentClassName="p-0">
                <ListGroup>
                  {(report.workEntryIds ?? []).map((wid) => {
                    const w = db.workEntries.find((x) => x.id === wid);
                    if (!w) return null;
                    return (
                      <ListRow
                        key={wid}
                        href={`/lavori-operai/${w.id}`}
                        title={`${w.number} · ${userName(db, w.authorId)}`}
                        meta={`${w.hours.toLocaleString("it-IT")} h · ${w.description}`}
                      />
                    );
                  })}
                </ListGroup>
              </SectionCard>
            )}

            <SectionCard title={`Fotografie (${photos.length})`}>
              <PhotoGallery photos={photos} empty={<EmptyState compact title="Nessuna foto allegata" />} />
            </SectionCard>
          </div>

          <div className="grid min-w-0 grid-cols-1 content-start gap-4">
            <SectionCard title="Personale presente" description={`${report.workers.length} ${report.workers.length === 1 ? "persona" : "persone"} · ${formatNumber(hours, 1)} ore`} contentClassName="p-0">
              {report.workers.length === 0 ? (
                <EmptyState compact title="Nessuna persona indicata" />
              ) : (
                <ul className="divide-y">
                  {report.workers.map((w) => (
                    <li key={w.employeeId} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm md:px-5">
                      <span className="min-w-0 truncate">{employeeName(db, w.employeeId)}</span>
                      <span className="shrink-0 font-medium tabular">{formatNumber(w.hours, 1)} h</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="border-t px-4 py-3 text-xs text-muted-foreground md:px-5">Ore dichiarate nel rapportino: non costituiscono rilevazione presenze certificata.</p>
            </SectionCard>
            <SectionCard title="Storico" contentClassName="p-0">
              {history.length === 0 ? (
                <EmptyState compact title="Nessun evento" />
              ) : (
                <ol className="divide-y">
                  {history.map((h) => (
                    <li key={h.id} className="px-4 py-2.5 md:px-5">
                      <p className="text-sm">{h.summary}</p>
                      <p className="text-xs text-muted-foreground">{formatDateTime(h.at)} · {userName(db, h.userId)}</p>
                    </li>
                  ))}
                </ol>
              )}
            </SectionCard>
          </div>
        </div>
      </div>
    </>
  );
}
