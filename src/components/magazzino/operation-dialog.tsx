"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight, CheckCircle2, Printer, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field } from "@/components/shared/form-field";
import { Combobox } from "@/components/shared/combobox";
import { InlineNote } from "@/components/shared/inline-note";
import { registerStockOperation } from "@/features/inventory/operations";
import {
  addLine,
  allowedOperationKinds,
  changeLineProduct,
  lineAvailability,
  operationWarehouseOptions,
  removeLine,
  setLineQuantity,
  supplierDocumentRef,
  withdrawalWarehouse,
  type DraftLine,
} from "@/features/inventory/operation-lines";
import { stockFromIndex, stockIndexOf } from "@/lib/domain/inventory";
import { quantityError, quantityInputProps } from "@/lib/domain/quantity";
import { useActions, useCurrentUser, useDb } from "@/store/hooks";
import { employeeName } from "@/lib/domain/core";
import { Checkbox } from "@/components/ui/checkbox";
import { useOperationKey } from "@/hooks/use-operation-key";
import { STOCK_OPERATION_KIND, UNIT, ddtLabels } from "@/config/labels";
import type { StockOperationInput } from "@/lib/validation/schemas";
import type { ID, StockOperationKind } from "@/types/domain";
import { formatQty } from "@/lib/utils/format";
import { uuid } from "@/lib/utils/id";
import { cn } from "@/lib/utils";

type Step = "edit" | "review" | "done";
type Adjustment = "aumento" | "diminuzione";

interface Header {
  kind: StockOperationKind;
  fromWarehouseId: ID | null;
  toWarehouseId: ID | null;
  siteId: ID | null;
  supplierId: ID | null;
  adjustment: Adjustment;
  reason: string;
  note: string;
  ddtNumber: string;
  ddtDate: string;
  /** Riferimento già composto (correzione dalla coda): si usa così com'è finché non si cambia il DDT. */
  presetRef: string | null;
}

const NEEDS_SITE: StockOperationKind[] = ["consumo", "reso_cantiere"];
const NEEDS_SUPPLIER: StockOperationKind[] = ["acquisto", "reso_fornitore"];
const HAS_DDT: StockOperationKind[] = ["carico", "acquisto"];

/** Destinazione «nuovo magazzino di cantiere» dell'affidamento: il server lo crea al primo affidamento. */
const SITE_PREFIX = "site:";
/** Operazioni con il foglio di affidamento stampabile. */
const PRINTABLE: StockOperationKind[] = ["affidamento", "rientro"];

/**
 * Operazione di magazzino con più righe (testata + righe), al posto del vecchio movimento singolo.
 * Tipi e magazzini secondo la tabella di `operations.ts` e il ruolo; righe con ricerca dell'articolo, quantità e
 * disponibilità nel magazzino di origine; un articolo ripetuto si somma alla riga esistente. Prima della conferma
 * un riepilogo; una sola chiave per l'operazione. In modalità Supabase passa dalla coda offline (`stock.operation`).
 */
export function OperationDialog({
  trigger,
  defaultProductId = null,
  defaultKind,
  title,
  correction,
  preset,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: React.ReactNode;
  defaultProductId?: ID | null;
  defaultKind?: StockOperationKind;
  title?: string;
  /** «Correggi e rinvia» di un'operazione rifiutata: stessi dati e stessa chiave della voce in coda. */
  correction?: { values: StockOperationInput; operationKey: string };
  /** Operazione precompilata (rabbocco, rientro dalla scheda del furgone): chiave nuova, si apre al riepilogo. */
  preset?: { values: StockOperationInput; review?: boolean };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const db = useDb();
  const user = useCurrentUser();
  const { runAsync, pending } = useActions();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (o: boolean) => (onOpenChange ?? setInternalOpen)(o);
  const [opKey, renewKey, reuseKey] = useOperationKey();
  const kinds = useMemo(() => allowedOperationKinds(user), [user]);
  const firstKind = defaultKind && kinds.includes(defaultKind) ? defaultKind : kinds[0];

  const index = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);
  const [step, setStep] = useState<Step>("edit");
  const [header, setHeader] = useState<Header>(() => emptyHeader(firstKind));
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [savedNumber, setSavedNumber] = useState<string | null>(null);
  const [savedId, setSavedId] = useState<ID | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const errorsRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);

  const options = header.kind ? operationWarehouseOptions(db, user, header.kind) : { from: null, to: null };
  const fromList = options.from;
  const toList = options.to?.filter((w) => header.kind !== "trasferimento" || w.id !== header.fromWarehouseId) ?? null;
  // Affidamento a un cantiere che non ha ancora il suo magazzino: lo crea il server (responsabile il capocantiere).
  const newSiteTargets =
    header.kind === "affidamento"
      ? db.sites.filter((s) => !s.deletedAt && s.status !== "archiviato" && s.foremanId && !db.warehouses.some((w) => w.active && w.kind === "cantiere" && w.siteId === s.id))
      : [];
  const toSiteId = header.toWarehouseId?.startsWith(SITE_PREFIX) ? header.toWarehouseId.slice(SITE_PREFIX.length) : null;
  const withdrawFrom = header.kind ? withdrawalWarehouse(header.kind, header.fromWarehouseId, header.kind === "rettifica" ? header.adjustment : null) : null;
  const availability = lineAvailability(index, withdrawFrom, lines);
  const whName = (id: ID | null) =>
    id?.startsWith(SITE_PREFIX)
      ? `Magazzino ${db.sites.find((s) => `${SITE_PREFIX}${s.id}` === id)?.name ?? "di cantiere"} (nuovo)`
      : (db.warehouses.find((w) => w.id === id)?.name ?? "—");
  // A chi è affidato: il responsabile del magazzino di destinazione (o il capocantiere per un nuovo magazzino di cantiere).
  const assignee =
    header.kind === "affidamento"
      ? toSiteId
        ? db.sites.find((s) => s.id === toSiteId)?.foremanId ?? null
        : db.warehouses.find((w) => w.id === header.toWarehouseId)?.responsibleEmployeeId ?? null
      : null;
  const productOf = (id: ID) => db.products.find((p) => p.id === id);
  const sites = db.sites.filter((s) => !s.deletedAt && s.status !== "archiviato");
  const suppliers = db.suppliers.filter((s) => s.active);
  const productOptions = db.products
    .filter((p) => p.active)
    .map((p) => ({ value: p.id, label: `${p.sku} · ${p.name}`, keywords: [p.sku, p.name], description: withdrawFrom ? `Disponibili ${formatQty(stockFromIndex(index, p.id, withdrawFrom), p.unit)}` : undefined }));

  function emptyHeader(kind: StockOperationKind): Header {
    const opts = kind ? operationWarehouseOptions(db, user, kind) : { from: null, to: null };
    const from = opts.from?.[0]?.id ?? null;
    const to = opts.to?.find((w) => w.id !== from)?.id ?? null;
    return { kind, fromWarehouseId: from, toWarehouseId: to, siteId: null, supplierId: null, adjustment: "diminuzione", reason: "", note: "", ddtNumber: "", ddtDate: "", presetRef: null };
  }

  const startNew = () => {
    setStep("edit");
    setErrors([]);
    setNotice(null);
    setSavedNumber(null);
    setSavedId(null);
    setConfirmed(false);
    const source = correction?.values ?? preset?.values;
    if (source) {
      const v = source;
      const fromOrTo = v.kind === "rettifica" ? (v.fromWarehouseId ?? v.toWarehouseId) : v.fromWarehouseId;
      setHeader({
        kind: v.kind, fromWarehouseId: fromOrTo ?? null, toWarehouseId: v.toWarehouseId ?? null, siteId: v.siteId ?? null, supplierId: v.supplierId ?? null,
        adjustment: v.adjustment ?? "diminuzione", reason: v.reason, note: v.note, ddtNumber: "", ddtDate: "", presetRef: v.documentRef || null,
      });
      setLines(v.lines.map((l) => ({ key: uuid(), productId: l.productId, quantity: l.quantity })));
      if (correction) reuseKey(correction.operationKey);
      else renewKey();
      if (preset?.review && v.lines.length > 0) setStep("review");
      return;
    }
    setHeader(emptyHeader(firstKind));
    setLines(defaultProductId ? [{ key: uuid(), productId: defaultProductId, quantity: Number.NaN }] : []);
    renewKey();
  };

  // Apertura comandata dall'esterno (correzione dalla coda, rabbocco, rientro): si caricano i dati.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (controlledOpen && !wasOpen.current) startNew();
    wasOpen.current = Boolean(controlledOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo all'apertura
  }, [controlledOpen]);
  useEffect(() => {
    if (errors.length > 0) errorsRef.current?.focus();
  }, [errors]);
  useEffect(() => {
    if (step === "done") doneRef.current?.focus();
  }, [step]);

  const setKind = (kind: StockOperationKind) => {
    const fresh = emptyHeader(kind);
    setHeader((h) => ({ ...fresh, note: h.note }));
    setErrors([]);
  };

  const add = (productId: string) => {
    const res = addLine(lines, productId, Number.NaN, uuid());
    setLines(res.lines);
    const p = productOf(productId);
    setNotice(res.merged && p ? `${p.name} è già nell'elenco: aggiorna la quantità nella riga esistente (non si crea una seconda riga).` : null);
    if (res.merged) {
      const existing = res.lines.find((l) => l.productId === productId);
      // Dopo la chiusura del popup: il fuoco va sulla quantità della riga già presente.
      if (existing) setTimeout(() => document.getElementById(`op-q-${existing.key}`)?.focus(), 50);
    }
  };

  /** Valori per `registerStockOperation` (e per la coda offline). */
  const values = (): StockOperationInput => {
    const k = header.kind;
    const isRect = k === "rettifica";
    return {
      kind: k,
      fromWarehouseId: fromList ? header.fromWarehouseId : null,
      toWarehouseId: isRect || toSiteId ? null : toList ? header.toWarehouseId : null,
      siteId: NEEDS_SITE.includes(k) ? header.siteId : toSiteId,
      supplierId: NEEDS_SUPPLIER.includes(k) ? header.supplierId : null,
      employeeId: null,
      adjustment: isRect ? header.adjustment : null,
      note: header.note.trim(),
      reason: isRect ? header.reason.trim() : "",
      documentRef: HAS_DDT.includes(k) ? (header.presetRef ?? supplierDocumentRef(header.ddtNumber, header.ddtDate)) : "",
      lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
    };
  };

  const check = (): string[] => {
    const k = header.kind;
    const problems: string[] = [];
    if (!k) return ["Non puoi registrare operazioni di magazzino."];
    if (fromList && !header.fromWarehouseId) problems.push(fromList.length ? "Scegli il magazzino di origine." : "Nessun magazzino di origine disponibile per questa operazione.");
    if (toList && k !== "rettifica" && !header.toWarehouseId) problems.push(toList.length || newSiteTargets.length ? "Scegli il magazzino di destinazione." : "Nessun magazzino di destinazione disponibile per questa operazione.");
    if (NEEDS_SITE.includes(k) && !header.siteId) problems.push("Scegli il cantiere.");
    if (NEEDS_SUPPLIER.includes(k) && !header.supplierId) problems.push("Scegli il fornitore.");
    if (k === "rettifica" && header.reason.trim().length < 3) problems.push("Scrivi il motivo della rettifica.");
    if (lines.length === 0) problems.push("Aggiungi almeno un articolo.");
    if (lines.length > 100) problems.push("Al massimo 100 articoli per operazione.");
    for (const l of lines) {
      const p = productOf(l.productId);
      if (!p) continue;
      const err = quantityError(l.quantity, p.unit);
      if (err) problems.push(`${p.name}: ${err.charAt(0).toLowerCase()}${err.slice(1)}`);
      const a = availability?.get(l.key);
      if (a?.short && !err) problems.push(`${p.name}: in ${whName(withdrawFrom)} ci sono solo ${formatQty(a.available, p.unit)}.`);
    }
    return problems;
  };

  const review = () => {
    const problems = check();
    setErrors(problems);
    if (problems.length === 0) setStep("review");
  };

  const confirm = async () => {
    if (pending) return;
    const v = values();
    const label = STOCK_OPERATION_KIND[v.kind].label;
    const res = await runAsync(registerStockOperation, { values: v, operationKey: opKey }, {
      success: (r) => `${label} ${r.number} registrato: ${v.lines.length} ${v.lines.length === 1 ? "articolo" : "articoli"}`,
    });
    if (res.ok && res.queued) {
      renewKey();
      setOpen(false);
    } else if (res.ok) {
      setSavedNumber(res.value.number);
      setSavedId(res.value.operationId);
      setStep("done");
    } else {
      setErrors([res.error]);
      setStep("edit");
    }
  };

  const kindLabel = header.kind ? STOCK_OPERATION_KIND[header.kind].label : "";
  const whSelect = (id: string, label: string, list: typeof fromList, value: ID | null, onChange: (v: ID) => void, siteTargets: typeof newSiteTargets = []) => (
    <Field label={label} htmlFor={id} required>
      {(list && list.length > 0) || siteTargets.length > 0 ? (
        <Select value={value ?? undefined} onValueChange={onChange}>
          <SelectTrigger id={id} className="w-full"><SelectValue placeholder="Scegli il magazzino" /></SelectTrigger>
          <SelectContent>
            {list?.map((w) => <SelectItem key={w.id} value={w.id}>{w.name}{w.plate ? ` · ${w.plate}` : ""}</SelectItem>)}
            {siteTargets.map((s) => <SelectItem key={s.id} value={`${SITE_PREFIX}${s.id}`}>Cantiere {s.name} (nuovo magazzino di cantiere)</SelectItem>)}
          </SelectContent>
        </Select>
      ) : (
        <p id={id} className="text-sm text-muted-foreground">Nessun magazzino disponibile per questa operazione.</p>
      )}
    </Field>
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) startNew();
        setOpen(o);
      }}
    >
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="max-h-[92dvh] overflow-y-auto overflow-x-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title ?? (correction ? "Correggi l'operazione" : "Operazione di magazzino")}</DialogTitle>
          <DialogDescription>
            {step === "review" ? "Controlla e conferma: le giacenze cambiano solo dopo la conferma." : "Più articoli in una sola operazione. Le giacenze derivano sempre dai movimenti."}
          </DialogDescription>
        </DialogHeader>

        {step === "done" ? (
          <div className="space-y-4">
            <InlineNote tone="success" icon={CheckCircle2} title={<span ref={doneRef} tabIndex={-1}>{kindLabel} {savedNumber} registrato</span>}>
              {lines.length} {lines.length === 1 ? "articolo" : "articoli"}. Lo trovi in Magazzino › Movimenti.
            </InlineNote>
            <DialogFooter>
              {savedId && PRINTABLE.includes(header.kind) && (
                <Button variant="outline" asChild><Link href={`/magazzino/operazioni/${savedId}/stampa`}><Printer /> Stampa foglio</Link></Button>
              )}
              <Button variant="outline" asChild><Link href="/magazzino?tab=movimenti">Vai ai movimenti</Link></Button>
              <Button variant="outline" onClick={() => startNew()}>Nuova operazione</Button>
              <Button onClick={() => setOpen(false)}>Chiudi</Button>
            </DialogFooter>
          </div>
        ) : step === "review" ? (
          <div className="min-w-0 space-y-4">
            <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
              <div><dt className="text-muted-foreground">Tipo</dt><dd className="font-medium">{kindLabel}</dd></div>
              <div>
                <dt className="text-muted-foreground">Magazzini</dt>
                <dd className="flex flex-wrap items-center gap-1 font-medium">
                  {header.kind === "rettifica"
                    ? `${whName(header.fromWarehouseId)} (${header.adjustment === "aumento" ? "in aumento" : "in diminuzione"})`
                    : <>{fromList ? whName(header.fromWarehouseId) : "—"}<ArrowRight className="size-3.5" aria-label="verso" />{toList ? whName(header.toWarehouseId) : "—"}</>}
                </dd>
              </div>
              {NEEDS_SITE.includes(header.kind) && <div><dt className="text-muted-foreground">Cantiere</dt><dd className="font-medium">{db.sites.find((s) => s.id === header.siteId)?.name}</dd></div>}
              {NEEDS_SUPPLIER.includes(header.kind) && <div><dt className="text-muted-foreground">Fornitore</dt><dd className="font-medium">{db.suppliers.find((s) => s.id === header.supplierId)?.name}</dd></div>}
              {values().documentRef && <div><dt className="text-muted-foreground">Documento</dt><dd className="font-medium">{values().documentRef}</dd></div>}
              {header.reason && header.kind === "rettifica" && <div className="sm:col-span-2"><dt className="text-muted-foreground">Motivo</dt><dd>{header.reason}</dd></div>}
              {header.note && <div className="sm:col-span-2"><dt className="text-muted-foreground">Note</dt><dd>{header.note}</dd></div>}
            </dl>
            {header.kind === "affidamento" && (
              <div className="rounded-md border border-amber/40 bg-amber-soft/60 p-3 text-sm">
                <p>
                  Affidato a: <strong>{assignee ? employeeName(db, assignee) : "nessun responsabile"}</strong>
                  {assignee && <> (responsabile di {whName(header.toWarehouseId)})</>}
                </p>
                <label className="mt-2 flex items-start gap-2">
                  <Checkbox checked={confirmed} onCheckedChange={(c) => setConfirmed(c === true)} className="mt-0.5" aria-describedby="op-resp-hint" />
                  <span>Confermo che il materiale è affidato a questa persona</span>
                </label>
                <p id="op-resp-hint" className="mt-1 text-xs text-muted-foreground">Da questo momento il materiale è a suo carico finché non viene usato, riportato o rettificato.</p>
              </div>
            )}
            <ul className="divide-y divide-border rounded-md border border-border">
              {lines.map((l) => {
                const p = productOf(l.productId);
                if (!p) return null;
                const a = availability?.get(l.key);
                const entryWh = header.kind === "rettifica" ? (header.adjustment === "aumento" ? header.fromWarehouseId : null) : toList && !toSiteId ? header.toWarehouseId : null;
                return (
                  <li key={l.key} className="flex flex-col gap-0.5 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                    <span className="min-w-0 truncate font-medium">{p.name}</span>
                    <span className="tabular text-muted-foreground">
                      <span className="font-semibold text-foreground">{formatQty(l.quantity, p.unit)}</span>
                      {a && <> · {whName(withdrawFrom)} {formatQty(a.available, p.unit)} → {formatQty(a.available - l.quantity, p.unit)}</>}
                      {entryWh && <> · {whName(entryWh)} {formatQty(stockFromIndex(index, p.id, entryWh), p.unit)} → {formatQty(stockFromIndex(index, p.id, entryWh) + l.quantity, p.unit)}</>}
                    </span>
                  </li>
                );
              })}
            </ul>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep("edit")} disabled={pending}>Modifica</Button>
              <Button onClick={() => void confirm()} disabled={pending || (header.kind === "affidamento" && (!confirmed || !assignee))}>{pending ? "Invio…" : "Conferma"}</Button>
            </DialogFooter>
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            {errors.length > 0 && (
              <div ref={errorsRef} tabIndex={-1} className="outline-none">
                <InlineNote tone="danger" alert title="Da sistemare prima di continuare">
                  <ul className="list-disc pl-4">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
                </InlineNote>
              </div>
            )}
            <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-2">
              <Field label="Operazione" htmlFor="op-kind" required className="sm:col-span-2" hint={header.kind ? STOCK_OPERATION_KIND[header.kind].hint : undefined}>
                <Select value={header.kind} onValueChange={(v) => setKind(v as StockOperationKind)} disabled={Boolean(correction)}>
                  <SelectTrigger id="op-kind" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {kinds.map((k) => <SelectItem key={k} value={k}>{STOCK_OPERATION_KIND[k].label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </Field>
              {fromList && whSelect("op-from", header.kind === "rettifica" ? "Magazzino" : "Da", fromList, header.fromWarehouseId, (v) => setHeader((h) => ({ ...h, fromWarehouseId: v, toWarehouseId: h.kind === "trasferimento" && h.toWarehouseId === v ? null : h.toWarehouseId })))}
              {toList && header.kind !== "rettifica" && whSelect("op-to", "A", toList, header.toWarehouseId, (v) => setHeader((h) => ({ ...h, toWarehouseId: v })), newSiteTargets)}
              {header.kind === "rettifica" && (
                <Field label="Verso" htmlFor="op-adj" required>
                  <Select value={header.adjustment} onValueChange={(v) => setHeader((h) => ({ ...h, adjustment: v as Adjustment }))}>
                    <SelectTrigger id="op-adj" className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="diminuzione">In diminuzione (manca materiale)</SelectItem>
                      <SelectItem value="aumento">In aumento (c&apos;è più materiale)</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              )}
              {NEEDS_SITE.includes(header.kind) && (
                <Field label="Cantiere" htmlFor="op-site" required>
                  <Combobox id="op-site" value={header.siteId} onChange={(v) => setHeader((h) => ({ ...h, siteId: v }))} options={sites.map((s) => ({ value: s.id, label: s.name, keywords: [s.code] }))} placeholder="Scegli il cantiere" />
                </Field>
              )}
              {NEEDS_SUPPLIER.includes(header.kind) && (
                <Field label="Fornitore" htmlFor="op-sup" required>
                  <Combobox id="op-sup" value={header.supplierId} onChange={(v) => setHeader((h) => ({ ...h, supplierId: v }))} options={suppliers.map((s) => ({ value: s.id, label: s.name }))} placeholder="Scegli il fornitore" />
                </Field>
              )}
              {HAS_DDT.includes(header.kind) && (
                <>
                  <Field label={ddtLabels(header.kind).number} htmlFor="op-ddt" hint={header.presetRef ? `Attuale: ${header.presetRef}` : undefined}>
                    <Input id="op-ddt" maxLength={40} value={header.ddtNumber} onChange={(e) => setHeader((h) => ({ ...h, ddtNumber: e.target.value, presetRef: null }))} placeholder="Es. 1234/A" />
                  </Field>
                  <Field label={ddtLabels(header.kind).date} htmlFor="op-ddt-date">
                    <Input id="op-ddt-date" type="date" value={header.ddtDate} onChange={(e) => setHeader((h) => ({ ...h, ddtDate: e.target.value, presetRef: null }))} />
                  </Field>
                </>
              )}
              {header.kind === "rettifica" && (
                <Field label="Motivo" htmlFor="op-reason" required className="sm:col-span-2">
                  <Input id="op-reason" maxLength={300} value={header.reason} onChange={(e) => setHeader((h) => ({ ...h, reason: e.target.value }))} placeholder="Es. differenza da inventario fisico" />
                </Field>
              )}
            </div>

            <fieldset className="min-w-0 space-y-2">
              <legend className="text-sm font-semibold text-navy">Articoli ({lines.length})</legend>
              {lines.length > 0 && (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {lines.map((l, i) => {
                    const p = productOf(l.productId);
                    const a = availability?.get(l.key);
                    const qid = `op-q-${l.key}`;
                    return (
                      <li key={l.key} className="grid min-w-0 grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1 px-3 py-2 sm:grid-cols-[1fr_8rem_auto]">
                        <div className="min-w-0">
                          <Combobox
                            value={l.productId}
                            onChange={(v) => {
                              const res = changeLineProduct(lines, l.key, v);
                              setLines(res.lines);
                              setNotice(res.merged ? "Articolo già presente: le due righe sono state unite e le quantità sommate." : null);
                            }}
                            options={productOptions}
                            placeholder="Cerca articolo"
                            className="w-full"
                          />
                          {p && a && (
                            <p className={cn("mt-0.5 text-xs tabular", a.short ? "font-medium text-danger" : "text-muted-foreground")}>
                              Disponibili in {whName(withdrawFrom)}: {formatQty(a.available, p.unit)}
                            </p>
                          )}
                        </div>
                        <div className="col-start-1 row-start-2 flex items-center gap-2 sm:col-start-2 sm:row-start-1">
                          <label htmlFor={qid} className="sr-only">Quantità riga {i + 1}</label>
                          <Input
                            id={qid}
                            type="number"
                            min={0}
                            {...quantityInputProps(p?.unit)}
                            value={Number.isFinite(l.quantity) ? l.quantity : ""}
                            onChange={(e) => setLines(setLineQuantity(lines, l.key, e.target.value === "" ? Number.NaN : Number(e.target.value)))}
                            aria-invalid={a?.short || undefined}
                            className="w-28"
                          />
                          <span className="text-xs text-muted-foreground">{p ? UNIT[p.unit].short : ""}</span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="col-start-2 row-span-2 row-start-1 sm:col-start-3 sm:row-span-1"
                          onClick={() => setLines(removeLine(lines, l.key))}
                          aria-label={`Togli ${p?.name ?? "riga"}`}
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <Combobox
                value={null}
                onChange={add}
                options={productOptions}
                placeholder="+ Aggiungi articolo"
                searchPlaceholder="Cerca per codice o nome…"
                className="w-full"
              />
              {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
            </fieldset>

            <Field label="Note" htmlFor="op-note">
              <Textarea id="op-note" rows={2} maxLength={500} value={header.note} onChange={(e) => setHeader((h) => ({ ...h, note: e.target.value }))} />
            </Field>

            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => setOpen(false)}>Annulla</Button>
              <Button type="button" onClick={review} disabled={!header.kind}>Controlla</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
