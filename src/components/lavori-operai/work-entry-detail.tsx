"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ClipboardList, Info, MessageSquareWarning, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { PageHeader } from "@/components/shared/page-header";
import { InfoItem, SectionCard } from "@/components/shared/section-card";
import { InlineNote } from "@/components/shared/inline-note";
import { StickyActionBar } from "@/components/shared/sticky-action-bar";
import { StatusBadge } from "@/components/shared/status-badge";
import { PhotoGallery } from "@/components/shared/photos";
import { Field } from "@/components/shared/form-field";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { NotFoundState } from "@/components/shared/misc";
import { WORK_ENTRY_REVIEW_ACTION, WORK_ENTRY_STATUS, WORKER_ENTRY_STATE } from "@/config/labels";
import { confirmWorkEntry, markWorkEntryViewed, requestWorkEntryCorrection, visibleWorkEntries, workerEntryState } from "@/features/worker/service";
import { stockFromIndex, stockIndexOf } from "@/lib/domain/inventory";
import { userName } from "@/lib/domain/core";
import { useActions, useCurrentUser, useDb, usePermission, useVisibleSiteIds } from "@/store/hooks";
import { formatDate, formatDateTime, formatQty } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import { useOperationKey } from "@/hooks/use-operation-key";
import { appStore } from "@/store/app-store";
import { KEY_CONFLICT_TITLE, isKeyConflict } from "@/lib/domain/key-conflict";
import { workChanges, type WorkChange } from "@/lib/domain/work-history";
import type { PhotoRecord, WorkEntry } from "@/types/domain";

function CorrectionDialog({ entry }: { entry: WorkEntry }) {
  const db = useDb();
  const { runAsync, pending } = useActions();
  // Una chiave per richiesta: resta uguale ai nuovi tentativi (rete caduta), si rinnova dopo l'invio riuscito.
  const [key, renewKey] = useOperationKey();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | undefined>();

  const save = async () => {
    if (pending) return;
    if (reason.trim().length < 5) {
      setError("Spiega cosa va corretto (almeno 5 caratteri).");
      return;
    }
    const res = await runAsync(requestWorkEntryCorrection, { id: entry.id, reason, operationKey: key }, { success: "Correzione richiesta all'operaio", duplicate: "Già inviato: nulla è stato registrato due volte." });
    if (res.ok) {
      renewKey();
      setOpen(false);
    } else if (isKeyConflict(res.error)) {
      // Stessa chiave, motivo diverso: la richiesta precedente può essere già arrivata. Nuova chiave e rilettura.
      renewKey();
      void appStore.refresh("completo");
      setError(`${KEY_CONFLICT_TITLE}. Ho riletto il lavoro dal server: controlla lo stato prima di inviare di nuovo.`);
    } else setError(res.error);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setReason("");
          setError(undefined);
        }
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Undo2 /> Richiedi correzione
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Richiedi una correzione</DialogTitle>
          <DialogDescription>
            {entry.number} · {userName(db, entry.authorId)}. L&apos;operaio vede il motivo e può correggere e inviare di nuovo.
          </DialogDescription>
        </DialogHeader>
        <Field label="Cosa va corretto?" required error={error} hint="Almeno 5 caratteri. Esempio: «Le ore erano 4, non 6».">
          <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        </Field>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            Annulla
          </Button>
          <Button onClick={() => void save()} disabled={pending}>{pending ? "Invio…" : "Invia richiesta"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Dettaglio di una registrazione dell'operaio: testo, ore, materiali, tutte le foto, note,
 * storico della verifica e azioni (conferma, correzione, uso nel rapportino).
 */
export function WorkEntryDetail({ id }: { id: string }) {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const siteIds = useVisibleSiteIds();
  const { run, runAsync } = useActions();
  const [confirmKey, renewConfirmKey] = useOperationKey();
  const entry = useMemo(() => visibleWorkEntries(db, user, siteIds).find((w) => w.id === id) ?? null, [db, user, siteIds, id]);
  const reviewer = Boolean(entry) && user.role !== "operaio" && can("reports.create");

  // Prima apertura da parte di chi verifica: l'operaio vede "In verifica"
  // «Vista» non esiste sul database: solo in demo.
  const needsView = !appStore.isRemote && reviewer && entry?.status === "da_verificare" && !entry.viewedAt;
  useEffect(() => {
    if (needsView) run(markWorkEntryViewed, { id }, { silent: true });
  }, [needsView, id, run]);

  const stock = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);

  if (!entry) return <NotFoundState what="Lavoro" backHref="/lavori-operai" backLabel="Torna ai lavori" />;

  const site = db.sites.find((s) => s.id === entry.siteId);
  const activity = db.activities.find((a) => a.id === entry.activityId);
  const warehouse = db.warehouses.find((w) => w.id === entry.warehouseId);
  const report = entry.reportId ? db.dailyReports.find((r) => r.id === entry.reportId) : null;
  const photos = entry.photoIds.map((pid) => db.photos.find((p) => p.id === pid)).filter((p): p is PhotoRecord => Boolean(p));
  const state = workerEntryState(entry);
  const isAuthor = entry.authorId === user.id;
  const lines = entry.materials.map((m) => {
    const p = db.products.find((x) => x.id === m.productId);
    const available = entry.warehouseId ? stockFromIndex(stock, m.productId, entry.warehouseId) : null;
    return { m, p, available, short: available !== null && available < m.quantity };
  });

  const confirm = async () => {
    const res = await runAsync(confirmWorkEntry, { id: entry.id, operationKey: confirmKey }, { success: "Lavoro confermato: ora puoi usarlo nel rapportino", duplicate: "Già inviato: nulla è stato registrato due volte." });
    if (res.ok || isKeyConflict(res.error)) renewConfirmKey();
    if (!res.ok && isKeyConflict(res.error)) void appStore.refresh("completo");
    return res.ok;
  };
  const isOwner = can("settings.manage");
  // Azione della fase di verifica: su smartphone in una barra fissa in basso, da desktop nella testata.
  const phase = !reviewer ? null : entry.status === "da_verificare" ? "conferma" : entry.status === "verificato" && !report ? "rapportino" : null;

  return (
    <>
      <PageHeader
        back={{ href: "/lavori-operai", label: user.role === "operaio" ? "I miei lavori registrati" : "Lavori degli operai" }}
        eyebrow={site?.name}
        title={`Lavoro ${entry.number}`}
        description={activity?.title}
        meta={user.role === "operaio" ? <StatusBadge def={WORKER_ENTRY_STATE[state]} /> : <StatusBadge def={WORK_ENTRY_STATUS[entry.status]} />}
        actions={
          phase && (
            <>
              <CorrectionDialog entry={entry} />
              <StickyActionBar>
                {phase === "conferma" ? (
                  <ConfirmDialog
                    trigger={
                      <Button className="flex-1">
                        <CheckCircle2 /> Conferma lavoro
                      </Button>
                    }
                    title={`Confermare il lavoro ${entry.number}?`}
                    description="La registrazione diventa utilizzabile nel rapportino giornaliero. Non vengono registrati movimenti di magazzino né ore: avverrà con l'invio del rapportino."
                    confirmLabel="Conferma lavoro"
                    onConfirm={confirm}
                  />
                ) : (
                  <Button asChild className="flex-1">
                    <Link href={`/rapportini/nuovo?cantiere=${entry.siteId}&lavori=${entry.id}`}>
                      <ClipboardList /> Usa nel rapportino
                    </Link>
                  </Button>
                )}
              </StickyActionBar>
            </>
          )
        }
      />

      <div className={cn("space-y-4 md:space-y-6", phase && "pb-20 lg:pb-0")}>
        {entry.status === "da_correggere" && (
          <InlineNote
            tone="danger"
            icon={Undo2}
            title="Correzione richiesta"
            action={
              isAuthor && (
                <Button asChild className="w-full sm:w-auto">
                  <Link href={`/lavoro?modifica=${entry.id}`}>Correggi e invia di nuovo</Link>
                </Button>
              )
            }
          >
            {entry.correctionReason}
          </InlineNote>
        )}

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="grid min-w-0 grid-cols-1 content-start gap-4 xl:col-span-2">
            <SectionCard title="Cosa è stato fatto">
              <p className="text-sm whitespace-pre-line">{entry.description}</p>
              {entry.notes && (
                <InlineNote tone="warning" icon={MessageSquareWarning} title="Note e problemi segnalati" className="mt-4">
                  <p className="whitespace-pre-line">{entry.notes}</p>
                </InlineNote>
              )}
            </SectionCard>

            <SectionCard
              title="Materiali dichiarati"
              description={entry.materials.length ? `Presi da: ${warehouse?.name ?? "magazzino non indicato"}` : undefined}
              contentClassName="p-0"
            >
              {entry.materials.length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground md:px-5">Nessun materiale dichiarato.</p>
              ) : (
                <>
                  {/* Da tablet: tabella. */}
                  <div className="hidden md:block">
                    <table className="w-full text-sm">
                      <caption className="sr-only">Materiali dichiarati dall&apos;operaio</caption>
                      <thead>
                        <tr className="border-b bg-surface-subtle/80 text-left text-xs font-semibold text-muted-foreground-strong">
                          <th scope="col" className="h-10 px-5">Materiale</th>
                          <th scope="col" className={cn("h-10 text-right", reviewer ? "px-3" : "pr-5 pl-3")}>Quantità</th>
                          {reviewer && <th scope="col" className="h-10 pr-5 pl-3 text-right">In magazzino ora</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/70">
                        {lines.map(({ m, p, available, short }) => (
                          <tr key={m.id}>
                            <td className="px-5 py-2.5">
                              <span className="font-medium text-foreground">{p?.name ?? "Prodotto non trovato"}</span>
                              {p && <span className="block text-xs text-muted-foreground">{p.sku}</span>}
                            </td>
                            <td className={cn("py-2.5 text-right tabular", reviewer ? "px-3" : "pr-5 pl-3")}>{p ? formatQty(m.quantity, p.unit) : m.quantity}</td>
                            {reviewer && (
                              <td className={cn("py-2.5 pr-5 pl-3 text-right tabular", short && "font-medium text-danger")}>
                                {p && available !== null ? formatQty(available, p.unit) : "—"}
                                {short && <span className="block text-xs">Giacenza insufficiente</span>}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {/* Smartphone: una riga per materiale. */}
                  <ul className="divide-y md:hidden" aria-label="Materiali dichiarati dall'operaio">
                    {lines.map(({ m, p, available, short }) => (
                      <li key={m.id} className="px-4 py-3">
                        <p className="text-sm font-medium text-foreground">{p?.name ?? "Prodotto non trovato"}</p>
                        <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs">
                          <div className="flex min-w-0 gap-1">
                            <dt className="text-muted-foreground">Quantità</dt>
                            <dd className="font-medium text-foreground tabular">{p ? formatQty(m.quantity, p.unit) : m.quantity}</dd>
                          </div>
                          {reviewer && (
                            <div className="flex min-w-0 gap-1">
                              <dt className="text-muted-foreground">In magazzino</dt>
                              <dd className={cn("tabular", short ? "font-medium text-danger" : "text-foreground")}>
                                {p && available !== null ? formatQty(available, p.unit) : "—"}
                                {short && " · giacenza insufficiente"}
                              </dd>
                            </div>
                          )}
                        </dl>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <p className="flex items-start gap-2 border-t px-4 py-3 text-xs text-muted-foreground md:px-5">
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                Dichiarazione dell&apos;operaio: il magazzino viene scaricato solo all&apos;invio del rapportino che usa questa registrazione.
              </p>
            </SectionCard>

            <SectionCard title={`Fotografie (${photos.length})`}>
              <PhotoGallery photos={photos} empty={<p className="text-sm text-muted-foreground">Nessuna foto allegata.</p>} />
            </SectionCard>
          </div>

          <div className="grid min-w-0 grid-cols-1 content-start gap-4">
            {reviewer && (
              <SectionCard title="Verifica">
                {entry.status === "da_verificare" && (
                  <p className="text-sm">Controlla descrizione, ore, materiali e foto, poi conferma il lavoro o chiedi una correzione all&apos;operaio.</p>
                )}
                {entry.status === "verificato" && !report && <p className="text-sm">Confermato. Puoi usarlo per compilare il rapportino del cantiere.</p>}
                {report && (
                  <p className="text-sm">
                    Usato nel rapportino{" "}
                    <Link href={`/rapportini/${report.id}`} className="font-medium text-navy underline underline-offset-2">
                      {report.number}
                    </Link>
                    . Per modificarlo, toglilo prima dal rapportino.
                  </p>
                )}
                {entry.status === "da_correggere" && <p className="text-sm text-muted-foreground">In attesa della correzione dell&apos;operaio.</p>}
              </SectionCard>
            )}

            {!reviewer && report && (
              <SectionCard title="Rapportino">
                <p className="text-sm">Il lavoro è stato inserito nel rapportino {report.number} del {formatDate(report.date)}.</p>
              </SectionCard>
            )}

            <SectionCard title="Riepilogo">
              <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
                <InfoItem label="Operaio">{userName(db, entry.authorId)}</InfoItem>
                <InfoItem label="Inviato il">
                  <span className="tabular">{formatDateTime(entry.createdAt)}</span>
                </InfoItem>
                <InfoItem label="Cantiere" className="col-span-2">
                  {site?.name ?? "—"}
                </InfoItem>
                <InfoItem label="Attività" className="col-span-2">
                  {activity?.title ?? "—"}
                </InfoItem>
                <InfoItem label="Ore dichiarate">
                  <span className="tabular">{entry.hours.toLocaleString("it-IT")} h</span>
                </InfoItem>
                <InfoItem label="Avanzamento">
                  <span className="tabular">
                    {entry.progressBefore}% → {entry.progressAfter}%
                  </span>
                </InfoItem>
                <InfoItem label="Materiali">{entry.materials.length ? `${entry.materials.length}` : "Nessuno"}</InfoItem>
              </dl>
            </SectionCard>

            <SectionCard title="Storico della verifica">
              <ol className="grid gap-3">
                {[...entry.reviews].reverse().map((r, i) => (
                  <li key={`${r.at}-${i}`} className="border-l-2 border-border pl-3">
                    <p className="text-sm font-medium">
                      {WORK_ENTRY_REVIEW_ACTION[r.action]}
                      {r.action === "usata_nel_rapportino" || r.action === "scollegata_dal_rapportino" ? ` ${r.note}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {userName(db, r.userId)} · <time dateTime={r.at}>{formatDateTime(r.at)}</time>
                    </p>
                    {r.note && r.action !== "usata_nel_rapportino" && r.action !== "scollegata_dal_rapportino" && <p className="mt-0.5 text-sm">{r.note}</p>}
                    {/* Titolare: numero dell'evento e campi cambiati (eventi immutabili del server). */}
                    {isOwner && (
                      <HistoryDetail
                        seq={r.seq}
                        changes={workChanges(r.before, r.after, (field, rid) =>
                          field === "warehouse_id" ? (db.warehouses.find((w) => w.id === rid)?.name ?? "Magazzino") : (db.dailyReports.find((x) => x.id === rid)?.number ?? "Rapportino"),
                        )}
                      />
                    )}
                  </li>
                ))}
              </ol>
            </SectionCard>
          </div>
        </div>
      </div>
    </>
  );
}

function HistoryDetail({ seq, changes }: { seq?: number; changes: WorkChange[] }) {
  if (seq === undefined && changes.length === 0) return null;
  return (
    <div className="mt-1 text-xs text-muted-foreground">
      {seq !== undefined && <p>Evento n. {seq}</p>}
      {changes.length > 0 && (
        <ul className="mt-0.5 space-y-0.5">
          {changes.map((c) => (
            <li key={c.field} className="break-words">
              {c.label}: <span className="line-through">{c.before}</span> → <span className="font-medium text-foreground">{c.after}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
