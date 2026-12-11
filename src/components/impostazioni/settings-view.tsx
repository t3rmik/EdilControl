"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Building, Check, Database, Download, HardDrive, KeyRound, LogOut, Mail, MessageSquare, PlugZap, RotateCcw, SlidersHorizontal, Sparkles, UserCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard, InfoItem } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DemoTag } from "@/components/shared/misc";
import { appStore } from "@/store/app-store";
import { blobRepository } from "@/repositories/local/indexeddb-blob-repository";
import { useCurrentUser, useDb, usePermission } from "@/store/hooks";
import { visibleSiteIds } from "@/lib/permissions";
import { env, isAuthEnabled, isSupabaseConfigured } from "@/config/env";
import { signOut } from "@/lib/auth/actions";
import { useSignOutGuard } from "@/components/auth/sign-out-guard";
import { UPDATE_PASSWORD_PATH } from "@/lib/auth/paths";
import { ROLE_LABELS, type Tone } from "@/config/labels";
import { downloadBlob } from "@/lib/utils/csv";
import { formatBytes, formatDateTime, initials } from "@/lib/utils/format";
import { toISODate } from "@/lib/utils/dates";
import { cn } from "@/lib/utils";
import type { AppRole } from "@/types/domain";

const ROLE_TONE: Record<AppRole, Tone> = { admin: "navy", capocantiere: "info", operaio: "neutral" };
const ROLE_SCOPE: Record<AppRole, string> = {
  admin: "Tutti i cantieri, costi, magazzino, approvazioni e impostazioni.",
  capocantiere: "Solo i cantieri assegnati: rapportini, attività, consumi, richieste materiali.",
  operaio: "Il proprio cantiere: attività assegnate, lavori registrati con i materiali usati, segnalazioni.",
};
/** Quota indicativa di localStorage nei browser più diffusi. */
const LOCAL_STORAGE_QUOTA = 5 * 1024 * 1024;

function IntegrationRow({ icon: Icon, name, status, tone, detail }: { icon: typeof Mail; name: string; status: string; tone: Tone; detail: string }) {
  const [main, rest] = status.split(" — ");
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"><Icon className="size-4" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">{name}</p>
          <StatusBadge label={main} tone={tone} />
          {rest && <span className="text-xs font-medium text-warning">{rest}</span>}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
      </div>
    </li>
  );
}

export function SettingsView() {
  const db = useDb();
  const user = useCurrentUser();
  const can = usePermission();
  const signOutGuard = useSignOutGuard();
  const canManage = can("settings.manage");
  /** Modalità Supabase: dati dal database, nulla nel browser; si scrivono solo magazzino e rapportini. */
  const remote = appStore.isRemote;
  const [blobStats, setBlobStats] = useState<{ count: number; bytes: number } | null>(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    blobRepository
      .stats()
      .then((s) => {
        if (!cancelled) setBlobStats(s);
      })
      .catch(() => {
        if (!cancelled) setBlobStats(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refresh, db.photos.length, db.documents.length]);

  const usage = appStore.storageUsage();
  const usagePct = usage !== null ? Math.min(100, (usage / LOCAL_STORAGE_QUOTA) * 100) : null;

  const switchUser = (id: string) => {
    if (id === user.id) return;
    const next = db.users.find((u) => u.id === id);
    if (!next || !appStore.setCurrentUser(id)) {
      toast.error("Impossibile cambiare profilo: verifica che il browser consenta l'archiviazione locale.");
      return;
    }
    toast.success(`Ora stai simulando: ${next.fullName} (${ROLE_LABELS[next.role]})`);
  };

  const exportJson = () => {
    try {
      const payload = JSON.stringify({ exportedAt: new Date().toISOString(), note: remote ? "Copia dei dati EDILCONTROL letti dal database (quelli visibili al tuo ruolo). Le foto e i file non sono inclusi." : "Backup dati dimostrativi EDILCONTROL. Le foto e i file caricati non sono inclusi.", data: db }, null, 2);
      downloadBlob(`edilcontrol-backup-${toISODate(new Date())}.json`, new Blob([payload], { type: "application/json" }));
      toast.success("Copia di backup scaricata");
    } catch {
      toast.error("Esportazione non riuscita: il backup non è stato scaricato.");
    }
  };

  const reset = async () => {
    try {
      await appStore.resetDemo();
    } catch {
      toast.error("Ripristino non riuscito: i dati non sono stati modificati.");
      return;
    }
    setRefresh((r) => r + 1);
    toast.success(isAuthEnabled ? "Dati di prova ripristinati" : "Dati demo ripristinati: profilo attivo Titolare");
  };

  const org = db.organization;

  return (
    <>
      <PageHeader
        title="Impostazioni"
        description={isAuthEnabled ? "Il tuo account, i dati di prova locali e lo stato delle integrazioni." : "Simulazione dei ruoli, gestione dei dati dimostrativi e stato delle integrazioni."}
      />

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {isAuthEnabled ? (
          <SectionCard
            className="min-w-0 xl:col-span-2"
            title={<span className="flex items-center gap-2"><UserCog className="size-4" /> Il tuo account</span>}
            description="Nome e ruolo sono quelli del tuo profilo aziendale: può modificarli solo il titolare."
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-navy text-sm font-semibold text-white sm:flex">{initials(user.fullName)}</span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{user.fullName}</p>
                  <StatusBadge label={ROLE_LABELS[user.role]} tone={ROLE_TONE[user.role]} />
                </div>
                <p className="truncate text-xs text-muted-foreground">{user.email}{user.title ? ` · ${user.title}` : ""}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{ROLE_SCOPE[user.role]}</p>
              </div>
              <div className="flex flex-col gap-2 sm:w-44">
                <Button asChild variant="outline">
                  <Link href={UPDATE_PASSWORD_PATH}><KeyRound /> Cambia password</Link>
                </Button>
                <form action={signOut} onSubmit={signOutGuard.onSubmit}>
                  <Button type="submit" variant="outline" className="w-full"><LogOut /> Esci</Button>
                </form>
                {signOutGuard.dialog}
              </div>
            </div>
          </SectionCard>
        ) : (
        <SectionCard
          className="min-w-0 xl:col-span-2"
          title={<span className="flex items-center gap-2"><UserCog className="size-4" /> Simulazione ruolo</span>}
          description="Cambia profilo per provare le schermate di titolare, capocantiere e operaio."
          contentClassName="p-0"
        >
          <div className="border-b bg-amber-soft/60 px-4 py-2.5 text-xs text-amber-ink">
            Simulazione: il ruolo scelto qui serve solo a provare le schermate ed è salvato solo in questo browser.
            Non protegge l&apos;accesso ai dati.
          </div>
          <ul className="divide-y">
            {db.users.map((u) => {
              const active = u.id === user.id;
              const scope = visibleSiteIds(db, u);
              return (
                <li key={u.id} className={cn("flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center", active && "bg-navy/[0.03]")}>
                  <span className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-navy text-sm font-semibold text-white sm:flex">{initials(u.fullName)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-medium">{u.fullName}</p>
                      <StatusBadge label={ROLE_LABELS[u.role]} tone={ROLE_TONE[u.role]} />
                      {active && <span className="text-xs font-semibold text-success">Profilo attivo</span>}
                    </div>
                    <p className="text-xs text-muted-foreground">{u.title}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {ROLE_SCOPE[u.role]}
                      {scope ? ` Cantieri visibili: ${scope.size}.` : ""}
                    </p>
                  </div>
                  <Button variant={active ? "secondary" : "outline"} disabled={active} onClick={() => switchUser(u.id)} className="sm:w-40">
                    {active ? <><Check /> In uso</> : "Usa questo profilo"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </SectionCard>
        )}

        {can("warehouses.manage") && can("inventory.manage") && (
          <SectionCard
            className="min-w-0"
            title={<span className="flex items-center gap-2"><SlidersHorizontal className="size-4" /> Magazzino</span>}
            description="Magazzini fissi, ubicazioni e categorie degli articoli: crea, rinomina, disattiva."
          >
            <Button asChild variant="outline" className="w-full sm:w-auto">
              <Link href="/impostazioni/magazzino">Apri le impostazioni del magazzino</Link>
            </Button>
          </SectionCard>
        )}

        <SectionCard className="min-w-0" title={<span className="flex items-center gap-2"><Building className="size-4" /> Azienda</span>}>
          <dl className="grid grid-cols-1 gap-3">
            <InfoItem label="Ragione sociale">{org.name}</InfoItem>
            <InfoItem label="Partita IVA">
              <span className="inline-flex flex-wrap items-center gap-2">{org.vatNumber} <DemoTag /> <span className="text-xs font-normal text-muted-foreground">fittizia</span></span>
            </InfoItem>
            <InfoItem label="Sede">{org.address}, {org.city}</InfoItem>
            <InfoItem label="Contatti">{org.phone} · {org.email}</InfoItem>
          </dl>
          <p className="mt-3 text-xs text-muted-foreground">Dati aziendali dimostrativi e chiaramente fittizi: nessun dato aziendale reale è presente nella demo.</p>
        </SectionCard>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SectionCard
          id="dati-demo"
          className="min-w-0 scroll-mt-24"
          title={<span className="flex items-center gap-2"><Database className="size-4" /> {remote ? "Dati" : "Dati dimostrativi"}</span>}
          description={remote ? "I dati arrivano dal database aziendale e non vengono salvati in questo browser." : "I dati, le foto e i documenti sono salvati solo in questo browser."}
        >
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <InfoItem label="Modalità">{remote ? "Database aziendale (magazzino e rapportini; il resto a breve)" : env.demoMode ? "Demo: dati di esempio" : "Accesso con account personale: i dati sono ancora salvati in questo browser"}</InfoItem>
            <InfoItem label="Versione dei dati">v{db.schemaVersion}</InfoItem>
            <InfoItem label={remote ? "Letti dal database il" : "Dati generati il"}>{formatDateTime(db.seededAt)}</InfoItem>
            {/* Conteggi aziendali (tutti i cantieri): solo per chi gestisce le impostazioni. */}
            {canManage && (
              <InfoItem label="Dati principali">
                {db.sites.length} cantieri · {db.dailyReports.length} rapportini · {db.movements.length} movimenti
              </InfoItem>
            )}
          </dl>
          {!remote && <div className="mt-4 grid grid-cols-1 gap-3 rounded-md border bg-muted/20 p-3">
            <div>
              <div className="flex items-center justify-between text-xs">
                <span className="flex items-center gap-1.5 text-muted-foreground"><HardDrive className="size-3.5" /> Dati salvati nel browser</span>
                <span className="font-medium tabular">{usage !== null ? `${formatBytes(usage)} di circa ${formatBytes(LOCAL_STORAGE_QUOTA)}` : "Non disponibile"}</span>
              </div>
              {usagePct !== null && (
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className={cn("h-full rounded-full", usagePct > 80 ? "bg-danger" : "bg-navy-2")} style={{ width: `${Math.max(2, usagePct)}%` }} />
                </div>
              )}
            </div>
            <div className="flex items-center justify-between text-xs">
              <span className="text-muted-foreground">Foto e documenti salvati nel browser</span>
              <span className="font-medium tabular">{blobStats ? `${blobStats.count} file · ${formatBytes(blobStats.bytes)}` : "Non disponibile"}</span>
            </div>
          </div>}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Button variant="outline" onClick={exportJson} disabled={!canManage}><Download /> Scarica copia di backup (JSON)</Button>
            {!remote && <ConfirmDialog
              trigger={<Button variant="destructive" disabled={!canManage}><RotateCcw /> Ripristina dati demo</Button>}
              title="Ripristinare i dati dimostrativi?"
              description="Tutte le modifiche fatte in questo browser (cantieri, rapportini, movimenti, foto e documenti caricati) verranno eliminate e sostituite dai dati iniziali. L'operazione non è reversibile: scarica prima una copia di backup se ti serve."
              confirmLabel="Ripristina"
              destructive
              onConfirm={reset}
            />}
          </div>
          {!canManage && (
            <p className="mt-2 text-xs text-muted-foreground">
              {remote ? "La copia dei dati è riservata al titolare." : isAuthEnabled ? "Backup e ripristino sono riservati al titolare." : "Backup e ripristino sono riservati al titolare: passa al profilo Titolare per usarli."}
            </p>
          )}
        </SectionCard>

        <SectionCard className="min-w-0" title={<span className="flex items-center gap-2"><PlugZap className="size-4" /> Integrazioni</span>} description="Stato dei servizi esterni collegati al gestionale." contentClassName="p-0">
          <ul className="divide-y">
            <IntegrationRow
              icon={Database}
              name="Database e accesso (Supabase)"
              status={
                remote && isSupabaseConfigured
                  ? "Database collegato: magazzino e rapportini"
                  : isSupabaseConfigured
                    ? "Configurato — non ancora attivo"
                    : "Non configurato"
              }
              tone={isSupabaseConfigured ? "warning" : "neutral"}
              detail={
                remote && isSupabaseConfigured
                  ? "Accesso, ruolo e dati arrivano dal database aziendale, filtrati per ruolo. Le modifiche (e il caricamento di foto e documenti) saranno disponibili a breve."
                  : isSupabaseConfigured
                  ? "Il collegamento è impostato, ma la demo usa ancora i dati salvati in questo browser. Per attivarlo serve completare la configurazione tecnica del database."
                  : "Database non collegato: i dati restano in questo browser. Il collegamento richiede una configurazione tecnica."
              }
            />
            <IntegrationRow icon={Mail} name="Email (invio ordini e notifiche)" status="Non configurato" tone="neutral" detail="Gli ordini «Inviati» sono solo un cambio di stato: nessuna email parte verso i fornitori." />
            <IntegrationRow icon={MessageSquare} name="SMS / messaggistica" status="Non configurato" tone="neutral" detail="Nessun messaggio viene inviato al personale." />
            <IntegrationRow icon={Sparkles} name="Assistente digitale" status="Solo consultazione" tone="neutral" detail="Consulta i dati del gestionale e non esegue operazioni. Lo stato di AI Cloud è indicato nella pagina Assistente digitale." />
          </ul>
        </SectionCard>
      </div>
    </>
  );
}
