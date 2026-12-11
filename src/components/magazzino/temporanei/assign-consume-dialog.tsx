"use client";

import { useState } from "react";
import { PackageCheck, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field } from "@/components/shared/form-field";
import { Combobox } from "@/components/shared/combobox";
import { assignAndConsume } from "@/features/inventory/operations";
import { isPermanentWarehouse, isTemporaryWarehouse } from "@/lib/domain/inventory";
import { availabilityOf } from "@/lib/domain/people";
import { useActions, useCurrentUser, useDb } from "@/store/hooks";
import { useOperationKey } from "@/hooks/use-operation-key";

const SITE_WH = "__cantiere__";

/**
 * «Affida e consuma» (solo titolare): materiale preso da un magazzino fisso e usato subito. Passa da un magazzino
 * temporaneo (o dal magazzino del cantiere) e viene consumato sul cantiere in un'unica operazione; chi ha usato
 * il materiale resta distinto da chi registra.
 */
export function AssignConsumeDialog() {
  const db = useDb();
  const me = useCurrentUser();
  const { runAsync, pending } = useActions();
  const [open, setOpen] = useState(false);
  const [opKey, renewKey] = useOperationKey();
  const fixed = db.warehouses.filter((w) => w.active && isPermanentWarehouse(w));
  const temps = db.warehouses.filter((w) => w.active && isTemporaryWarehouse(w) && w.kind !== "cantiere");
  const sites = db.sites.filter((s) => !s.deletedAt && s.status !== "archiviato");
  const people = db.employees.filter((e) => availabilityOf(e) !== "non_attivo");
  const [from, setFrom] = useState(fixed.find((w) => w.isMain)?.id ?? fixed[0]?.id ?? "");
  const [to, setTo] = useState(SITE_WH);
  const [siteId, setSiteId] = useState(sites[0]?.id ?? "");
  const [employeeId, setEmployeeId] = useState(me.employeeId ?? "");
  // Più articoli in un'unica operazione atomica, con una sola chiave idempotente.
  const [rows, setRows] = useState<{ key: number; productId: string; quantity: string }[]>([{ key: 0, productId: "", quantity: "" }]);
  const [nextKey, setNextKey] = useState(1);
  const setRow = (key: number, patch: Partial<{ productId: string; quantity: string }>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const rowsValid = rows.length > 0 && rows.every((r) => r.productId && Number(r.quantity) > 0);
  const [reason, setReason] = useState("");
  if (me.role !== "admin") return null;
  const productOptions = db.products.filter((p) => p.active).map((p) => ({ value: p.id, label: p.name, description: p.sku, keywords: [p.sku] }));

  const save = async () => {
    const res = await runAsync(
      assignAndConsume,
      {
        values: { fromWarehouseId: from, toWarehouseId: to === SITE_WH ? null : to, siteId, employeeId, reason, note: "", documentRef: "", lines: rows.map((r) => ({ productId: r.productId, quantity: Number(r.quantity) })) },
        operationKey: opKey,
      },
      { success: (v) => `Registrato: ${v.affidamento.number} e ${v.consumo.number}` },
    );
    if (res.ok) {
      renewKey();
      setOpen(false);
      setRows([{ key: nextKey, productId: "", quantity: "" }]);
      setNextKey((k) => k + 1);
      setReason("");
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline"><PackageCheck /> Affida e consuma</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Affida e consuma</DialogTitle>
          <DialogDescription>Materiale preso dal magazzino e usato subito in cantiere: si registrano l&apos;affidamento e il consumo insieme.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <Field label="Preso da" required htmlFor="ac-from">
            <Select value={from} onValueChange={setFrom}>
              <SelectTrigger id="ac-from" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{fixed.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Passa da" required htmlFor="ac-to">
            <Select value={to} onValueChange={setTo}>
              <SelectTrigger id="ac-to" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={SITE_WH}>Magazzino del cantiere</SelectItem>
                {temps.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Cantiere" required htmlFor="ac-site">
            <Select value={siteId} onValueChange={setSiteId}>
              <SelectTrigger id="ac-site" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <Field label="Usato da" required htmlFor="ac-emp">
            <Select value={employeeId || undefined} onValueChange={setEmployeeId}>
              <SelectTrigger id="ac-emp" className="w-full"><SelectValue placeholder="Scegli la persona" /></SelectTrigger>
              <SelectContent>{people.map((e) => <SelectItem key={e.id} value={e.id}>{e.firstName} {e.lastName}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-1 text-sm font-medium">Articoli</legend>
            {rows.map((r, i) => (
              <div key={r.key} className="grid grid-cols-[minmax(0,1fr)_5rem_auto] items-end gap-2">
                <Combobox
                  value={r.productId || null}
                  onChange={(v) => setRow(r.key, { productId: v ?? "" })}
                  options={productOptions.filter((o) => o.value === r.productId || !rows.some((x) => x.productId === o.value))}
                  placeholder="Cerca prodotto…"
                />
                <Input type="number" inputMode="decimal" min={0} aria-label={`Quantità riga ${i + 1}`} value={r.quantity} onChange={(e) => setRow(r.key, { quantity: e.target.value })} />
                <Button type="button" variant="ghost" size="icon" aria-label={`Togli riga ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="justify-self-start"
              disabled={rows.length >= 100}
              onClick={() => {
                setRows((rs) => [...rs, { key: nextKey, productId: "", quantity: "" }]);
                setNextKey((k) => k + 1);
              }}
            >
              <Plus /> Aggiungi articolo
            </Button>
          </fieldset>
          <Field label="Motivo" required htmlFor="ac-reason">
            <Textarea id="ac-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Es. materiale preso al volo dal magazzino" />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Annulla</Button>
          <Button disabled={pending || !rowsValid || !employeeId || reason.trim().length < 3} onClick={save}>Registra</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
