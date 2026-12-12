"use client";

import { useState } from "react";
import { Database, Download, Eye, RefreshCw, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { appStore } from "@/store/app-store";
import { useAppState, useOutbox } from "@/store/hooks";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { IndexedDbBlobRepository, deleteBlobDatabase } from "@/repositories/local/indexeddb-blob-repository";
import { downloadBlob } from "@/lib/utils/csv";
import { formatDate } from "@/lib/utils/format";
import { toISODate } from "@/lib/utils/dates";

/**
 * Striscia della modalità Supabase: i dati arrivano dal database; si registrano sul server solo magazzino e
 * rapportini (lista bianca in `src/store/remote-commands.ts`), lavori degli operai, il resto è «Disponibile a breve».
 * Mostra l'ora dell'ultimo aggiornamento riuscito (e l'eventuale errore dell'ultimo tentativo).
 */
export function ReadOnlyBanner({ className }: { className: string }) {
  const { lastUpdatedAt, refreshError } = useAppState();
  return (
    <div className={className} role="note">
      <Eye className="size-3.5 shrink-0" aria-hidden />
      <span className="font-semibold">Database aziendale</span>
      <span className="hidden sm:inline">· magazzino e rapportini si registrano sul server; le altre modifiche saranno disponibili a breve</span>
      <span aria-hidden>·</span>
      <span aria-live="polite">
        {refreshError ? (
          <span className="inline-flex items-center gap-1">
            <TriangleAlert className="size-3.5" aria-hidden /> Aggiornamento non riuscito{lastUpdatedAt ? ` · dati delle ${formatDate(lastUpdatedAt, "HH:mm")}` : ""}
          </span>
        ) : lastUpdatedAt ? (
          `Aggiornato alle ${formatDate(lastUpdatedAt, "HH:mm")}`
        ) : null}
      </span>
    </div>
  );
}

/** Lettura dal database non riuscita: nessun dato mostrato (mai la demo), solo il motivo e «Riprova». */
export function RemoteLoadError({ error }: { error: string | null }) {
  const [busy, setBusy] = useState(false);
  const outbox = useOutbox();
  const retry = async () => {
    setBusy(true);
    try {
      await appStore.retry();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="mx-auto mt-20 max-w-md rounded-lg border border-danger/30 bg-card p-6 text-center">
      <h1 className="text-base font-semibold text-navy">Impossibile caricare i dati dal server</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {error ? `${error.replace(/\.$/, "")}. ` : ""}Controlla la connessione e riprova. Se il problema continua, contatta l&apos;assistenza.
      </p>
      {outbox.pending > 0 && (
        <p className="mt-2 text-sm font-medium text-amber-ink">
          {outbox.pending === 1
            ? "1 operazione non ancora inviata è salvata su questo dispositivo: parte da sola appena il server risponde."
            : `${outbox.pending} operazioni non ancora inviate sono salvate su questo dispositivo: partono da sole appena il server risponde.`}
        </p>
      )}
      <Button className="mt-4" onClick={retry} disabled={busy}>
        <RefreshCw className={busy ? "animate-spin" : undefined} /> Riprova
      </Button>
    </div>
  );
}

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/**
 * Dati di prova rimasti nel browser da quando l'app salvava tutto in locale. Con il database reale non devono
 * restare: prima si propone di scaricarli (documento più foto e file in base64), poi si cancellano.
 */
export function LegacyDataScreen() {
  const [downloaded, setDownloaded] = useState(false);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    const raw = appStore.legacyData();
    if (!raw) return;
    setBusy(true);
    try {
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        data = raw;
      }
      let files: { id: string; type: string; createdAt: string; base64: string }[] = [];
      let filesNote = "";
      try {
        const entries = await new IndexedDbBlobRepository().entries();
        files = await Promise.all(entries.map(async (f) => ({ id: f.id, type: f.type, createdAt: f.createdAt, base64: await blobToBase64(f.blob) })));
      } catch {
        filesNote = "Le foto e i file salvati nel browser non erano leggibili e non sono inclusi.";
      }
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), note: `Copia dei dati di prova salvati in questo browser prima del collegamento al database. ${filesNote}`.trim(), data, files }, null, 2);
      downloadBlob(`edilcontrol-dati-locali-${toISODate(new Date())}.json`, new Blob([payload], { type: "application/json" }));
      setDownloaded(true);
      toast.success("Copia scaricata: ora puoi eliminare i dati dal browser.");
    } catch {
      toast.error("Copia non riuscita: i dati non sono stati eliminati.");
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    setBusy(true);
    try {
      await appStore.discardLegacyData(deleteBlobDatabase);
      toast.success("Dati di prova eliminati da questo browser.");
    } catch {
      toast.error("Eliminazione non riuscita: riprova.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="alertdialog" aria-labelledby="legacy-title" aria-describedby="legacy-desc" className="mx-auto mt-16 max-w-lg rounded-lg border bg-card p-6">
      <h1 id="legacy-title" className="flex items-center gap-2 text-base font-semibold text-navy">
        <Database className="size-4" aria-hidden /> Dati di prova in questo browser
      </h1>
      <div id="legacy-desc" className="mt-2 space-y-2 text-sm text-muted-foreground">
        <p>Questo browser contiene ancora i dati di prova salvati prima del collegamento al database aziendale.</p>
        <p>Ora i dati arrivano dal database e nel browser non deve restarne una copia. Scarica prima una copia (file JSON con foto e documenti), poi elimina i dati dal browser.</p>
      </div>
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <Button variant={downloaded ? "outline" : "default"} onClick={download} disabled={busy}>
          <Download /> Scarica copia (JSON)
        </Button>
        {downloaded ? (
          <Button variant="destructive" onClick={discard} disabled={busy}>
            <Trash2 /> Elimina dal browser
          </Button>
        ) : (
          <ConfirmDialog
            trigger={
              <Button variant="ghost" disabled={busy}>
                <Trash2 /> Elimina senza scaricare
              </Button>
            }
            title="Eliminare i dati senza scaricarli?"
            description="I dati di prova, le foto e i documenti salvati in questo browser verranno eliminati senza copia. L'operazione non è reversibile."
            confirmLabel="Elimina"
            destructive
            onConfirm={discard}
          />
        )}
      </div>
    </div>
  );
}
