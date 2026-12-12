"use client";

import { useState } from "react";
import Link from "next/link";
import { FolderTree, Lock, MapPin, Pencil, Plus, Power, PowerOff, Truck, Warehouse as WarehouseIcon, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PageHeader } from "@/components/shared/page-header";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { InlineNote } from "@/components/shared/inline-note";
import { Field } from "@/components/shared/form-field";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { AccessDenied, Mono } from "@/components/shared/misc";
import {
  activeSublocations,
  closeWarehouse,
  createLocation,
  createWarehouse,
  renameLocation,
  renameWarehouse,
  setLocationActive,
} from "@/features/inventory/warehouses";
import { activeSubcategories, createProductCategory, findCategory, renameProductCategory, setProductCategoryActive } from "@/features/inventory/categories";
import { isPermanentWarehouse } from "@/lib/domain/inventory";
import { WAREHOUSE_KIND } from "@/config/labels";
import { appStore } from "@/store/app-store";
import { useActions, useDb, usePermission } from "@/store/hooks";
import { useOnline } from "@/hooks/use-online";
import type { ActionResult } from "@/lib/domain/core";
import type { ID, Warehouse } from "@/types/domain";
import { cn } from "@/lib/utils";

const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name, "it", { numeric: true });

/** Voce di un albero a due livelli (ubicazioni o categorie). */
interface TreeNode {
  id: ID;
  parentId: ID | null;
  name: string;
  active: boolean;
}

/**
 * Impostazioni › Magazzino (solo titolare). Magazzini fissi, ubicazioni e categorie: si creano, si rinominano,
 * si disattivano e si riattivano; non si cancellano mai. In modalità Supabase ogni modifica va subito al server
 * (non passa dalla coda offline): senza connessione i pulsanti restano disattivati.
 */
export function WarehouseSettings() {
  const can = usePermission();
  const online = useOnline();
  if (!can("warehouses.manage") || !can("inventory.manage")) return <AccessDenied />;
  const offline = appStore.isRemote && !online;

  return (
    <>
      <PageHeader
        eyebrow="Impostazioni"
        title="Magazzino"
        back={{ href: "/impostazioni", label: "Impostazioni" }}
        description="Magazzini fissi, ubicazioni e categorie degli articoli. Nulla si cancella: ciò che non serve più si disattiva e resta leggibile nello storico."
      />
      {offline && (
        <InlineNote tone="warning" icon={WifiOff} title="Serve la connessione" className="mb-4">
          Queste modifiche vanno subito al server e non si mettono in coda. Riprova quando torna la rete.
        </InlineNote>
      )}
      <div className="grid min-w-0 grid-cols-1 gap-4">
        <FixedWarehouses offline={offline} />
        <Locations offline={offline} />
        <Categories offline={offline} />
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Magazzini fissi
// ---------------------------------------------------------------------------

function FixedWarehouses({ offline }: { offline: boolean }) {
  const db = useDb();
  const { runAsync } = useActions();
  const fixed = db.warehouses.filter(isPermanentWarehouse).sort((a, b) => Number(b.active) - Number(a.active) || Number(b.kind === "principale") - Number(a.kind === "principale") || byName(a, b));
  const activeFixed = fixed.filter((w) => w.active).length;

  return (
    <SectionCard
      className="min-w-0"
      title={<span className="flex items-center gap-2"><WarehouseIcon className="size-4" aria-hidden /> Magazzini fissi</span>}
      description="Il magazzino principale e i depositi. Si rinominano (nome e indirizzo); codice e tipo restano quelli di sempre."
      action={<NewWarehouseDialog offline={offline} hasMain={fixed.some((w) => w.active && w.kind === "principale")} />}
      contentClassName="p-0"
    >
      <ul className="divide-y">
        {fixed.map((w) => {
          const lastFixed = w.active && activeFixed <= 1;
          return (
            <li key={w.id} className={cn("flex flex-col gap-2 px-4 py-3", !w.active && "bg-muted/40")}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 break-words font-medium">{w.name}</p>
                  <Mono className="text-xs text-muted-foreground">{w.code}</Mono>
                  <StatusBadge label={WAREHOUSE_KIND[w.kind].label} tone={w.kind === "principale" ? "navy" : "neutral"} dot={false} />
                  {!w.active && <StatusBadge label="Chiuso" tone="neutral" />}
                </div>
                {w.address && <p className="mt-0.5 break-words text-xs text-muted-foreground">{w.address}</p>}
                {w.active && w.kind === "principale" && <p className="mt-0.5 text-xs text-muted-foreground">Il magazzino principale non si chiude: da lì parte tutto il materiale.</p>}
                {w.active && w.kind === "deposito" && lastFixed && <p className="mt-0.5 text-xs text-muted-foreground">È l&apos;ultimo magazzino fisso aperto: non si può chiudere.</p>}
              </div>
              {w.active && (
                <div className="flex flex-wrap gap-2">
                  <RenameWarehouseDialog warehouse={w} offline={offline} />
                  {w.kind === "deposito" && (
                    <ConfirmDialog
                      trigger={<Button size="sm" variant="outline" disabled={offline || lastFixed}><Lock /> Chiudi</Button>}
                      title={`Chiudi ${w.name}`}
                      description="Un magazzino si chiude solo quando è vuoto. Lo storico resta consultabile e il magazzino chiuso non si riapre."
                      confirmLabel="Chiudi il magazzino"
                      destructive
                      onConfirm={async () => (await runAsync(closeWarehouse, { id: w.id }, { success: `${w.name} chiuso` })).ok}
                    />
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        Furgoni, squadre e magazzini di cantiere si aprono e si chiudono da{" "}
        <Link href="/magazzino/furgoni" className="inline-flex items-center gap-1 font-medium text-muted-foreground-strong underline underline-offset-2">
          <Truck className="size-3.5" aria-hidden /> Furgoni e squadre
        </Link>
        .
      </p>
    </SectionCard>
  );
}

function NewWarehouseDialog({ offline, hasMain }: { offline: boolean; hasMain: boolean }) {
  const { runAsync, pending } = useActions();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [kind, setKind] = useState<"principale" | "deposito">("deposito");
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const res = await runAsync(
      createWarehouse,
      { name, code, address, kind: hasMain ? "deposito" : kind, responsibleEmployeeId: null, plate: null, siteId: null, equipmentId: null },
      { success: `Magazzino «${name.trim()}» creato` },
    );
    if (res.ok) setOpen(false);
    else setError(res.error);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName("");
          setCode("");
          setAddress("");
          setKind(hasMain ? "deposito" : "principale");
          setError(null);
        }
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" disabled={offline}><Plus /> Nuovo</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Nuovo magazzino fisso</DialogTitle>
          <DialogDescription>Un deposito o, se manca, il magazzino principale. Il codice non si potrà cambiare.</DialogDescription>
        </DialogHeader>
        {error && <InlineNote tone="danger" alert title="Non creato">{error}</InlineNote>}
        <div className="grid gap-3">
          <Field label="Nome" htmlFor="nw-name" required>
            <Input id="nw-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Codice" htmlFor="nw-code" required hint="Lettere, numeri e trattini (es. DEP-2).">
            <Input id="nw-code" value={code} maxLength={20} onChange={(e) => setCode(e.target.value.toUpperCase())} autoComplete="off" />
          </Field>
          <Field label="Indirizzo" htmlFor="nw-address">
            <Input id="nw-address" value={address} maxLength={200} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
          </Field>
          {!hasMain && (
            <Field label="Tipo" htmlFor="nw-kind" required>
              <Select value={kind} onValueChange={(v) => setKind(v as "principale" | "deposito")}>
                <SelectTrigger id="nw-kind" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="principale">{WAREHOUSE_KIND.principale.label}</SelectItem>
                  <SelectItem value="deposito">{WAREHOUSE_KIND.deposito.label}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>Annulla</Button>
          <Button onClick={() => void submit()} disabled={pending || offline || !name.trim() || !code.trim()}>{pending ? "Salvataggio…" : "Crea magazzino"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RenameWarehouseDialog({ warehouse, offline }: { warehouse: Warehouse; offline: boolean }) {
  const { runAsync, pending } = useActions();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(warehouse.name);
  const [address, setAddress] = useState(warehouse.address);
  const [error, setError] = useState<string | null>(null);
  const unchanged = name.trim() === warehouse.name && address.trim() === warehouse.address;

  const submit = async () => {
    const res = await runAsync(renameWarehouse, { id: warehouse.id, name, address }, { success: `Magazzino aggiornato: ${name.trim()}` });
    if (res.ok) setOpen(false);
    else setError(res.error);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName(warehouse.name);
          setAddress(warehouse.address);
          setError(null);
        }
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" disabled={offline}><Pencil /> Rinomina</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Rinomina {warehouse.name}</DialogTitle>
          <DialogDescription>
            Cambiano solo nome e indirizzo; codice <Mono>{warehouse.code}</Mono> e tipo restano gli stessi. Le operazioni già registrate mostrano ancora il nome che il magazzino aveva allora.
          </DialogDescription>
        </DialogHeader>
        {error && <InlineNote tone="danger" alert title="Non salvato">{error}</InlineNote>}
        <div className="grid gap-3">
          <Field label="Nome" htmlFor="rw-name" required>
            <Input id="rw-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Indirizzo" htmlFor="rw-address">
            <Input id="rw-address" value={address} maxLength={200} onChange={(e) => setAddress(e.target.value)} autoComplete="off" />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={pending}>Annulla</Button>
          <Button onClick={() => void submit()} disabled={pending || offline || !name.trim() || unchanged}>{pending ? "Salvataggio…" : "Salva"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Ubicazioni e categorie: alberi a due livelli con gli stessi comandi
// ---------------------------------------------------------------------------

function Locations({ offline }: { offline: boolean }) {
  const db = useDb();
  const { runAsync } = useActions();
  const candidates = db.warehouses.filter((w) => w.active).sort((a, b) => Number(isPermanentWarehouse(b)) - Number(isPermanentWarehouse(a)) || byName(a, b));
  const [chosen, setChosen] = useState<ID | null>(null);
  const warehouseId = chosen && candidates.some((w) => w.id === chosen) ? chosen : (candidates.find((w) => w.kind === "principale") ?? candidates[0])?.id ?? null;
  const warehouse = candidates.find((w) => w.id === warehouseId) ?? null;
  const nodes = db.locations.filter((l) => l.warehouseId === warehouseId);

  return (
    <SectionCard
      className="min-w-0"
      title={<span className="flex items-center gap-2"><MapPin className="size-4" aria-hidden /> Ubicazioni</span>}
      description="Dove si trova la merce in un magazzino: ubicazione e, se serve, sotto-ubicazione (es. «Scaffale A» › «A1»)."
      contentClassName="p-0"
    >
      <div className="border-b px-4 py-3">
        <Field label="Magazzino" htmlFor="loc-wh">
          <Select value={warehouseId ?? ""} onValueChange={setChosen}>
            <SelectTrigger id="loc-wh" className="w-full"><SelectValue placeholder="Scegli il magazzino" /></SelectTrigger>
            <SelectContent>
              {candidates.map((w) => (
                <SelectItem key={w.id} value={w.id}>{w.name} · {WAREHOUSE_KIND[w.kind].label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      {warehouse && (
        <Tree
          nodes={nodes}
          offline={offline}
          labels={{ one: "ubicazione", child: "sotto-ubicazione", children: "sotto-ubicazioni", max: 40, newTop: "Nuova ubicazione", empty: `Nessuna ubicazione in ${warehouse.name}.` }}
          childrenOf={(id) => activeSublocations(db, id)}
          onCreate={(parentId, name) => runAsync(createLocation, { warehouseId: warehouse.id, parentId, name }, { success: `Ubicazione «${name.trim()}» creata` })}
          onRename={(id, name) => runAsync(renameLocation, { id, name }, { success: (v) => (v.changed ? `Ubicazione rinominata: ${name.trim()}` : "Nessuna modifica") })}
          onSetActive={(id, active) => runAsync(setLocationActive, { id, active }, { success: (v) => activeMessage("Ubicazione", active, v) })}
        />
      )}
    </SectionCard>
  );
}

function Categories({ offline }: { offline: boolean }) {
  const db = useDb();
  const { runAsync } = useActions();
  return (
    <SectionCard
      className="min-w-0"
      title={<span className="flex items-center gap-2"><FolderTree className="size-4" aria-hidden /> Categorie degli articoli</span>}
      description="Categoria e sottocategoria (es. «Elettrico» › «Cavi»). Gli articoli già classificati conservano la categoria anche se la disattivi."
      contentClassName="p-0"
    >
      <Tree
        nodes={db.productCategories}
        offline={offline}
        labels={{ one: "categoria", child: "sottocategoria", children: "sottocategorie", max: 80, newTop: "Nuova categoria", empty: "Nessuna categoria." }}
        childrenOf={(id) => activeSubcategories(db, id)}
        onCreate={(parentId, name) => {
          // create_product_category è idempotente sul nome: con una voce disattivata omonima non ne crea un'altra.
          const existing = findCategory(db, parentId, name);
          if (existing && !existing.active) {
            const error = `«${existing.name}» esiste già ma è disattivata: riattivala dall'elenco.`;
            return Promise.resolve<ActionResult<unknown>>({ ok: false, error });
          }
          return runAsync(createProductCategory, { parentId, name }, { success: parentId ? `Sottocategoria «${name.trim()}» creata` : `Categoria «${name.trim()}» creata` });
        }}
        onRename={(id, name) => runAsync(renameProductCategory, { id, name }, { success: (v) => (v.changed ? `Categoria rinominata: ${name.trim()}` : "Nessuna modifica") })}
        onSetActive={(id, active) => runAsync(setProductCategoryActive, { id, active }, { success: (v) => activeMessage("Categoria", active, v) })}
      />
    </SectionCard>
  );
}

function activeMessage(what: string, active: boolean, v: { changed: boolean; children: string[] }) {
  if (!v.changed) return "Nessuna modifica";
  if (active) return `${what} riattivata`;
  return v.children.length ? `${what} disattivata, con ${v.children.length} sotto-voci` : `${what} disattivata`;
}

interface TreeLabels {
  one: string;
  child: string;
  children: string;
  max: number;
  newTop: string;
  empty: string;
}

function Tree({
  nodes,
  offline,
  labels,
  childrenOf,
  onCreate,
  onRename,
  onSetActive,
}: {
  nodes: TreeNode[];
  offline: boolean;
  labels: TreeLabels;
  childrenOf: (id: ID) => TreeNode[];
  onCreate: (parentId: ID | null, name: string) => Promise<ActionResult<unknown>>;
  onRename: (id: ID, name: string) => Promise<ActionResult<unknown>>;
  onSetActive: (id: ID, active: boolean) => Promise<ActionResult<unknown>>;
}) {
  // Attive prima, disattivate in fondo (in grigio, riattivabili).
  const order = (a: TreeNode, b: TreeNode) => Number(b.active) - Number(a.active) || byName(a, b);
  const roots = nodes.filter((n) => !n.parentId).sort(order);
  const kids = (id: ID) => nodes.filter((n) => n.parentId === id).sort(order);

  return (
    <>
      {roots.length === 0 ? (
        <p className="px-4 py-3 text-sm text-muted-foreground">{labels.empty}</p>
      ) : (
        <ul className="divide-y">
          {roots.map((root) => (
            <li key={root.id} className="px-4 py-3">
              <NodeRow node={root} parent={null} offline={offline} labels={labels} childrenOf={childrenOf} onCreate={onCreate} onRename={onRename} onSetActive={onSetActive} />
              {kids(root.id).length > 0 && (
                <ul className="mt-2 space-y-2 border-l-2 pl-3">
                  {kids(root.id).map((child) => (
                    <li key={child.id}>
                      <NodeRow node={child} parent={root} offline={offline} labels={labels} childrenOf={childrenOf} onCreate={onCreate} onRename={onRename} onSetActive={onSetActive} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      <div className="border-t px-4 py-3">
        <NameDialog
          trigger={<Button size="sm" variant="outline" disabled={offline}><Plus /> {labels.newTop}</Button>}
          title={labels.newTop}
          description={`Il nome deve essere diverso dalle altre voci dello stesso livello (massimo ${labels.max} caratteri).`}
          initial=""
          max={labels.max}
          submitLabel="Crea"
          offline={offline}
          onSubmit={(name) => onCreate(null, name)}
        />
      </div>
    </>
  );
}

function NodeRow({
  node,
  parent,
  offline,
  labels,
  childrenOf,
  onCreate,
  onRename,
  onSetActive,
}: {
  node: TreeNode;
  parent: TreeNode | null;
  offline: boolean;
  labels: TreeLabels;
  childrenOf: (id: ID) => TreeNode[];
  onCreate: (parentId: ID | null, name: string) => Promise<ActionResult<unknown>>;
  onRename: (id: ID, name: string) => Promise<ActionResult<unknown>>;
  onSetActive: (id: ID, active: boolean) => Promise<ActionResult<unknown>>;
}) {
  const children = node.active && !parent ? childrenOf(node.id) : [];
  const blockedByParent = !node.active && parent !== null && !parent.active;

  return (
    <div className={cn("flex flex-col gap-2", !node.active && "text-muted-foreground")}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <p className={cn("min-w-0 break-words", parent ? "text-sm" : "font-medium")}>{node.name}</p>
        {!node.active && <StatusBadge label="Disattivata" tone="neutral" />}
      </div>
      <div className="flex flex-wrap gap-2">
        {node.active && (
          <NameDialog
            trigger={<Button size="sm" variant="outline" disabled={offline}><Pencil /> Rinomina</Button>}
            title={`Rinomina «${node.name}»`}
            description="Gli articoli che la usano mostrano subito il nuovo nome."
            initial={node.name}
            max={labels.max}
            submitLabel="Salva"
            offline={offline}
            onSubmit={(name) => onRename(node.id, name)}
          />
        )}
        {node.active && !parent && (
          <NameDialog
            trigger={<Button size="sm" variant="outline" disabled={offline}><Plus /> {labels.child[0].toUpperCase() + labels.child.slice(1)}</Button>}
            title={`Nuova ${labels.child} in «${node.name}»`}
            description={`Il nome deve essere diverso dalle altre ${labels.children} di «${node.name}» (massimo ${labels.max} caratteri).`}
            initial=""
            max={labels.max}
            submitLabel="Crea"
            offline={offline}
            onSubmit={(name) => onCreate(node.id, name)}
          />
        )}
        {node.active ? (
          <ConfirmDialog
            trigger={<Button size="sm" variant="outline" disabled={offline}><PowerOff /> Disattiva</Button>}
            title={`Disattivare «${node.name}»?`}
            description={
              <div className="space-y-2">
                <p>Non sarà più proposta per i nuovi articoli; dove è già usata resta visibile. Non si cancella: potrai riattivarla.</p>
                {children.length > 0 && (
                  <p className="font-medium text-foreground">
                    Verranno disattivate anche {children.length === 1 ? `1 ${labels.child}` : `${children.length} ${labels.children}`}: {children.map((c) => c.name).join(", ")}. Riattivando «{node.name}» non si riattivano da sole.
                  </p>
                )}
              </div>
            }
            confirmLabel={children.length ? `Disattiva (${children.length + 1})` : "Disattiva"}
            destructive
            onConfirm={async () => (await onSetActive(node.id, false)).ok}
          />
        ) : (
          <Button size="sm" variant="outline" disabled={offline || blockedByParent} onClick={() => void onSetActive(node.id, true)} title={blockedByParent ? `Riattiva prima «${parent?.name}»` : undefined}>
            <Power /> Riattiva
          </Button>
        )}
      </div>
      {blockedByParent && <p className="text-xs">Per riattivarla riattiva prima «{parent?.name}».</p>}
    </div>
  );
}

function NameDialog({
  trigger,
  title,
  description,
  initial,
  max,
  submitLabel,
  offline,
  onSubmit,
}: {
  trigger: React.ReactNode;
  title: string;
  description: string;
  initial: string;
  max: number;
  submitLabel: string;
  offline: boolean;
  onSubmit: (name: string) => Promise<ActionResult<unknown>>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const res = await onSubmit(name);
      if (res.ok) setOpen(false);
      else setError(res.error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) {
          setName(initial);
          setError(null);
        }
        setOpen(o);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {error && <InlineNote tone="danger" alert title="Non salvato">{error}</InlineNote>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="grid gap-4"
        >
          <Field label="Nome" htmlFor="nd-name" required>
            <Input id="nd-name" value={name} maxLength={max} onChange={(e) => setName(e.target.value)} autoComplete="off" autoFocus />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={busy}>Annulla</Button>
            <Button type="submit" disabled={busy || offline || !name.trim() || name.trim() === initial}>{busy ? "Salvataggio…" : submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
