"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { Controller, useForm, useWatch, type SubmitErrorHandler, type SubmitHandler } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, CheckCircle2, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { RadioCard, RadioGroup } from "@/components/ui/radio-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, fieldMessageId } from "@/components/shared/form-field";
import { Combobox } from "@/components/shared/combobox";
import { InlineNote } from "@/components/shared/inline-note";
import { manualMovementSchema, type ManualMovementInput } from "@/lib/validation/schemas";
import { registerManualMovement } from "@/features/inventory/service";
import { operationLineKey } from "@/features/inventory/operations";
import { defaultWarehouse, incomingOrderLines, movementEffects, openRequestLines, selectableWarehouses, siteMaterialSummary, stockFromIndex, stockIndexOf } from "@/lib/domain/inventory";
import { precisionHint, quantityError, quantityInputProps } from "@/lib/domain/quantity";
import { useActions, useDb, usePermission } from "@/store/hooks";
import { useOperationKey } from "@/hooks/use-operation-key";
import { MOVEMENT_TYPE, UNIT } from "@/config/labels";
import { formatQty } from "@/lib/utils/format";
import { cn } from "@/lib/utils";
import { movementRoute } from "./movement-helpers";

const NONE = "__none__";

/** Tipi registrabili da questo modulo (i movimenti di affidamento e rientro nascono solo dalle operazioni). */
type MovementType = ManualMovementInput["type"];

type Direction = "entrata" | "uscita" | "spostamento" | "correzione";

/** Quali campi servono per ogni tipo di movimento e come cambia la giacenza. */
const SPEC: Record<MovementType, { from: boolean; to: boolean; site: boolean; supplier: "none" | "optional" | "required"; direction: Direction; help: string }> = {
  acquisto: { from: false, to: true, site: false, supplier: "optional", direction: "entrata", help: "Merce acquistata che entra in magazzino. Se arriva da un ordine, registra il ricevimento dalla pagina dell'ordine." },
  carico_iniziale: { from: false, to: true, site: false, supplier: "none", direction: "entrata", help: "Giacenza già presente da inserire, ad esempio all'inventario di apertura." },
  reso_cantiere: { from: false, to: true, site: true, supplier: "none", direction: "entrata", help: "Materiale non usato che rientra dal cantiere: al massimo quanto è uscito verso quel cantiere." },
  scarico_cantiere: { from: true, to: false, site: true, supplier: "none", direction: "uscita", help: "Non più ammesso dal magazzino fisso: affida prima il materiale, oppure usa «Affida e consuma»." },
  reso_fornitore: { from: true, to: false, site: false, supplier: "required", direction: "uscita", help: "Merce restituita al fornitore: esce dal magazzino." },
  trasferimento: { from: true, to: true, site: false, supplier: "none", direction: "spostamento", help: "La quantità esce da un magazzino ed entra nell'altro: il totale dell'impresa non cambia." },
  rettifica: { from: true, to: false, site: false, supplier: "none", direction: "correzione", help: "Correzione dopo un conteggio o un danno: indica il magazzino, il verso e la causale." },
};

const GROUPS: { label: string; types: MovementType[] }[] = [
  { label: "Entrate in magazzino", types: ["acquisto", "carico_iniziale", "reso_cantiere"] },
  { label: "Uscite dal magazzino", types: ["scarico_cantiere", "reso_fornitore"] },
  { label: "Spostamento", types: ["trasferimento"] },
  { label: "Correzione", types: ["rettifica"] },
];

const DIRECTION_LABEL: Record<Direction, string> = {
  entrata: "Entrata: la giacenza aumenta",
  uscita: "Uscita: la giacenza diminuisce",
  spostamento: "Spostamento tra magazzini: il totale non cambia",
  correzione: "Correzione della giacenza",
};

function defaults(productId: string | null, type: MovementType, mainWh: string | null, otherWh: string | null): ManualMovementInput {
  return {
    type,
    productId: productId ?? "",
    quantity: Number.NaN,
    fromWarehouseId: mainWh,
    // Per un trasferimento la destinazione parte da un magazzino diverso dall'origine.
    toWarehouseId: type === "trasferimento" ? otherWh : mainWh,
    siteId: null,
    supplierId: null,
    adjustment: "diminuzione",
    reason: "",
    documentRef: "",
  };
}

/**
 * Registrazione di un movimento manuale di magazzino (titolare). Mostra prima l'effetto sulle giacenze,
 * blocca le uscite oltre la disponibilità, e dopo il salvataggio un riepilogo letto dai dati salvati.
 * Idempotente: la chiave di operazione cambia solo quando si inizia un nuovo movimento.
 */
export function MovementDialog({
  trigger,
  defaultProductId = null,
  defaultType = "acquisto",
  title,
  correction,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: React.ReactNode;
  defaultProductId?: string | null;
  defaultType?: MovementType;
  title?: string;
  /** «Correggi e rinvia» di un movimento rifiutato: stessi dati e stessa chiave della voce in coda. */
  correction?: { values: ManualMovementInput; operationKey: string };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const db = useDb();
  const can = usePermission();
  const { runAsync, pending } = useActions();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (o: boolean) => (onOpenChange ?? setInternalOpen)(o);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [summaryErrors, setSummaryErrors] = useState<string[]>([]);
  const summaryRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLHeadingElement>(null);
  const [opKey, renewKey, reuseKey] = useOperationKey();
  // Solo magazzini permanenti attivi finché non ci sono le schermate per i temporanei.
  const pickable = selectableWarehouses(db);
  const mainWh = defaultWarehouse(db)?.id ?? null;
  const otherWh = pickable.find((w) => w.id !== mainWh)?.id ?? null;
  const singleWarehouse = pickable.length === 1;
  const index = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);

  const form = useForm<ManualMovementInput>({ resolver: zodResolver(manualMovementSchema), defaultValues: defaults(defaultProductId, defaultType, mainWh, otherWh) });
  const { register, control, handleSubmit, formState, reset, setError, setValue, clearErrors } = form;
  const e = formState.errors;
  const type = useWatch({ control, name: "type" });
  const productId = useWatch({ control, name: "productId" });
  const fromWh = useWatch({ control, name: "fromWarehouseId" });
  const toWh = useWatch({ control, name: "toWarehouseId" });
  const siteId = useWatch({ control, name: "siteId" });
  const quantity = useWatch({ control, name: "quantity" });
  const adjustment = useWatch({ control, name: "adjustment" });

  const spec = SPEC[type];
  const isRectify = type === "rettifica";
  const product = db.products.find((p) => p.id === productId);
  const unit = product ? UNIT[product.unit] : null;
  // Magazzini effettivamente coinvolti (la rettifica usa un solo magazzino, in entrata o in uscita).
  const exitWh = isRectify ? (adjustment === "diminuzione" ? fromWh : null) : spec.from ? fromWh : null;
  const entryWh = isRectify ? (adjustment === "aumento" ? fromWh : null) : spec.to ? toWh : null;
  const preview = product && !(type === "trasferimento" && fromWh === toWh) ? movementEffects(index, product.id, exitWh, entryWh, quantity) : null;
  const sites = db.sites.filter((s) => !s.deletedAt && s.status !== "archiviato");
  const siteNet = product && siteId && type === "reso_cantiere" ? siteMaterialSummary(db, siteId).find((r) => r.productId === product.id)?.net ?? 0 : null;
  const incoming = product && type === "acquisto" && can("orders.manage") ? incomingOrderLines(db, product.id) : [];
  // Scarico manuale verso un cantiere che ha già una richiesta approvata dello stesso articolo: possibile doppio scarico.
  const pendingDeliveries =
    product && siteId && type === "scarico_cantiere" ? openRequestLines(db, product.id, new Set([siteId])).filter((l) => l.stage === "da_consegnare") : [];
  const whName = (id: string | null | undefined) => db.warehouses.find((w) => w.id === id)?.name ?? "Magazzino";

  // Chiave del movimento salvato: `manual:{uuid}` in locale e per lo scarico a cantiere sul server; le altre
  // registrazioni sul server sono operazioni di una riga (`op:{uuid}:line:1`).
  const saved = savedKey ? db.movements.find((m) => m.operationKey === `manual:${savedKey}` || m.operationKey === operationLineKey(savedKey, 1)) : undefined;
  const savedProduct = saved ? db.products.find((p) => p.id === saved.productId) : undefined;

  const startNew = (keepType: boolean) => {
    if (correction) {
      reset(correction.values);
      reuseKey(correction.operationKey);
      setSavedKey(null);
      setSummaryErrors([]);
      return;
    }
    reset(defaults(defaultProductId, keepType ? type : defaultType, mainWh, otherWh));
    renewKey();
    setSavedKey(null);
    setSummaryErrors([]);
  };

  const showSummary = (messages: string[]) => setSummaryErrors(messages);
  // Il focus si sposta dopo il render (la validazione di handleSubmit è asincrona): sul riepilogo errori o sulla conferma.
  useEffect(() => {
    if (summaryErrors.length > 0) summaryRef.current?.focus();
  }, [summaryErrors]);
  useEffect(() => {
    if (savedKey) doneRef.current?.focus();
  }, [savedKey]);

  const onValid: SubmitHandler<ManualMovementInput> = async (values) => {
    if (pending) return;
    // Normalizza i campi non pertinenti al tipo e verifica quelli obbligatori per quel tipo.
    const v: ManualMovementInput = {
      ...values,
      fromWarehouseId: spec.from ? values.fromWarehouseId : null,
      toWarehouseId: spec.to ? values.toWarehouseId : null,
      siteId: spec.site ? values.siteId : null,
      supplierId: spec.supplier !== "none" ? values.supplierId : null,
    };
    const problems: string[] = [];
    const fail = (field: keyof ManualMovementInput, message: string) => {
      setError(field, { message });
      problems.push(message);
    };
    if (spec.from && !v.fromWarehouseId) fail("fromWarehouseId", isRectify ? "Scegli il magazzino da correggere" : "Scegli il magazzino da cui esce il materiale");
    if (spec.to && !v.toWarehouseId) fail("toWarehouseId", "Scegli il magazzino in cui entra il materiale");
    if (type === "trasferimento" && v.fromWarehouseId && v.fromWarehouseId === v.toWarehouseId) fail("toWarehouseId", "Il magazzino di arrivo deve essere diverso da quello di partenza");
    if (spec.site && !v.siteId) fail("siteId", "Scegli il cantiere");
    if (spec.supplier === "required" && !v.supplierId) fail("supplierId", "Scegli il fornitore");
    if (isRectify && v.reason.trim().length < 3) fail("reason", "Scrivi la causale della rettifica");
    // Stessa regola del servizio: interi per pz, sacchi e confezioni; per le altre unità i decimali dichiarati.
    const precision = product ? quantityError(v.quantity, product.unit) : null;
    if (precision) fail("quantity", precision);
    if (preview?.insufficient && exitWh) {
      fail("quantity", `La quantità supera la giacenza di ${whName(exitWh)} (${formatQty(stockFromIndex(index, product!.id, exitWh), product!.unit)})`);
    }
    if (siteNet !== null && Number.isFinite(v.quantity) && v.quantity > siteNet) {
      fail("quantity", siteNet > 0 ? `Dal cantiere possono rientrare al massimo ${formatQty(siteNet, product!.unit)}` : "A questo cantiere non risulta uscito questo materiale");
    }
    if (problems.length > 0) {
      showSummary(problems);
      return;
    }
    setSummaryErrors([]);
    const res = await runAsync(registerManualMovement, { values: v, operationKey: opKey }, {
      success: () => `Movimento registrato: ${MOVEMENT_TYPE[type].label}, ${formatQty(v.quantity, product!.unit)} di ${product!.name}`,
    });
    // Solo un salvataggio riuscito (anche se già registrato) mostra il riepilogo; un errore lascia il modulo com'è.
    // In coda (senza campo): non è registrato; il movimento compare «In attesa di invio».
    if (res.ok && res.queued) {
      renewKey();
      setOpen(false);
    } else if (res.ok) {
      setSavedKey(opKey);
    }
  };
  const onInvalid: SubmitErrorHandler<ManualMovementInput> = (errors) => showSummary(Object.values(errors).map((err) => String(err?.message ?? "Campo da completare")));
  const onSubmit = (ev: FormEvent<HTMLFormElement>) => handleSubmit(onValid, onInvalid)(ev);

  const whSelect = (name: "fromWarehouseId" | "toWarehouseId", id: string, invalid: boolean) => (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <Select value={field.value ?? undefined} onValueChange={(v) => { field.onChange(v); clearErrors(name); }}>
          <SelectTrigger id={id} className="w-full" aria-invalid={invalid || undefined} aria-describedby={invalid ? fieldMessageId(id) : undefined}>
            <SelectValue placeholder="Scegli il magazzino" />
          </SelectTrigger>
          <SelectContent>
            {pickable.map((w) => (
              <SelectItem key={w.id} value={w.id}>
                {w.name}
                {product ? ` · ${formatQty(stockFromIndex(index, product.id, w.id), product.unit)}` : ""}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    />
  );

  // Apertura comandata dall'esterno (correzione dalla coda): si caricano i dati della voce.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (controlledOpen && !wasOpen.current) startNew(false);
    wasOpen.current = Boolean(controlledOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo all'apertura
  }, [controlledOpen]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) startNew(false);
        setOpen(o);
      }}
    >
      {trigger && controlledOpen === undefined && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        {saved && savedProduct ? (
          <>
            <DialogHeader>
              <DialogTitle asChild>
                <h2 ref={doneRef} tabIndex={-1} className="flex items-center gap-2 outline-none">
                  <CheckCircle2 className="size-5 text-success" aria-hidden />
                  Movimento registrato
                </h2>
              </DialogTitle>
              <DialogDescription>
                {MOVEMENT_TYPE[saved.type].label}: {formatQty(saved.quantity, savedProduct.unit)} di {savedProduct.name}.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-3" role="status">
              <p className="text-sm text-foreground">{movementRoute(db, saved)}</p>
              <dl className="divide-y rounded-md border bg-surface-subtle">
                {[saved.fromWarehouseId, saved.toWarehouseId].filter((w): w is string => Boolean(w)).map((w) => (
                  <div key={w} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <dt className="text-muted-foreground-strong">Giacenza ora in {whName(w)}</dt>
                    <dd className="font-semibold text-navy tabular">{formatQty(stockFromIndex(index, savedProduct.id, w), savedProduct.unit)}</dd>
                  </div>
                ))}
                <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <dt className="text-muted-foreground-strong">Totale dell&apos;impresa</dt>
                  <dd className="font-semibold text-navy tabular">{formatQty(stockFromIndex(index, savedProduct.id), savedProduct.unit)}</dd>
                </div>
              </dl>
              <p className="text-xs text-muted-foreground">Il movimento è nello storico e non si può modificare: per correggerlo registra una rettifica.</p>
            </div>
            <DialogFooter>
              {!defaultProductId && (
                <Button asChild variant="outline">
                  <Link href={`/magazzino/${savedProduct.id}`} onClick={() => setOpen(false)}>Apri la scheda articolo</Link>
                </Button>
              )}
              <Button variant="outline" type="button" onClick={() => startNew(true)}>Registra un altro</Button>
              <Button type="button" onClick={() => setOpen(false)}>Fatto</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{title ?? "Registra movimento di magazzino"}</DialogTitle>
              <DialogDescription>{spec.help}</DialogDescription>
            </DialogHeader>
            {summaryErrors.length > 0 && (
              <div ref={summaryRef} tabIndex={-1} role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger outline-none ring-1 ring-danger/15 ring-inset focus-visible:ring-2">
                <p className="font-semibold">Il movimento non è stato registrato. Controlla:</p>
                <ul className="mt-1 list-disc pl-5">
                  {[...new Set(summaryErrors)].map((m) => <li key={m}>{m}</li>)}
                </ul>
              </div>
            )}
            <form id="movement-form" onSubmit={onSubmit} noValidate className="grid grid-cols-1 gap-4">
              <Field label="Tipo di movimento" required htmlFor="mv-type" hint={DIRECTION_LABEL[spec.direction]}>
                <Controller
                  control={control}
                  name="type"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={(v) => {
                        field.onChange(v as MovementType);
                        clearErrors();
                        setSummaryErrors([]);
                        if (v === "trasferimento" && toWh === fromWh) setValue("toWarehouseId", pickable.find((w) => w.id !== fromWh)?.id ?? null);
                      }}
                    >
                      <SelectTrigger id="mv-type" className="w-full" aria-describedby={fieldMessageId("mv-type")}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {GROUPS.filter((g) => !singleWarehouse || !g.types.includes("trasferimento")).map((g) => (
                          <SelectGroup key={g.label}>
                            <SelectLabel>{g.label}</SelectLabel>
                            {g.types.filter((t) => t !== "scarico_cantiere" || type === "scarico_cantiere").map((t) => <SelectItem key={t} value={t}>{MOVEMENT_TYPE[t].label}</SelectItem>)}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </Field>
              <Field label="Articolo" required error={e.productId?.message} htmlFor="mv-product">
                <Controller
                  control={control}
                  name="productId"
                  render={({ field }) => (
                    <Combobox
                      id="mv-product"
                      value={field.value || null}
                      onChange={(v) => { field.onChange(v); clearErrors("productId"); }}
                      placeholder="Cerca per nome o codice"
                      invalid={Boolean(e.productId)}
                      options={db.products
                        .filter((p) => p.active)
                        .map((p) => ({
                          value: p.id,
                          label: p.name,
                          description: `${p.sku} · ${db.warehouses.map((w) => `${w.code} ${formatQty(stockFromIndex(index, p.id, w.id), p.unit)}`).join(" · ")}`,
                          keywords: [p.sku],
                        }))}
                    />
                  )}
                />
              </Field>

              {isRectify && (
                <Field label="Verso della rettifica" required htmlFor="mv-adjust">
                  <Controller
                    control={control}
                    name="adjustment"
                    render={({ field }) => (
                      <RadioGroup id="mv-adjust" value={field.value} onValueChange={(v) => field.onChange(v as "aumento" | "diminuzione")} className="grid-cols-2" aria-label="Verso della rettifica" orientation="horizontal">
                        <RadioCard value="aumento">Aumenta la giacenza</RadioCard>
                        <RadioCard value="diminuzione">Diminuisce la giacenza</RadioCard>
                      </RadioGroup>
                    )}
                  />
                </Field>
              )}

              <Field label={`Quantità${unit ? ` (${unit.short})` : ""}`} required error={e.quantity?.message} htmlFor="mv-qty" hint={product ? precisionHint(product.unit) : undefined}>
                <Input
                  id="mv-qty"
                  type="number"
                  {...quantityInputProps(product?.unit)}
                  min={0}
                  {...register("quantity", { valueAsNumber: true })}
                  aria-invalid={Boolean(e.quantity) || Boolean(preview?.insufficient)}
                  aria-describedby="mv-preview"
                />
              </Field>

              {!singleWarehouse && (spec.from || spec.to) && (
                <div className={cn("grid grid-cols-1 gap-4", type === "trasferimento" && "sm:grid-cols-[1fr_auto_1fr] sm:items-start")}>
                  {spec.from && (
                    <Field label={isRectify ? "Magazzino" : type === "trasferimento" ? "Esce da" : "Magazzino di uscita"} required error={e.fromWarehouseId?.message} htmlFor="mv-from">
                      {whSelect("fromWarehouseId", "mv-from", Boolean(e.fromWarehouseId))}
                    </Field>
                  )}
                  {type === "trasferimento" && <ArrowRight className="mx-auto hidden size-4 text-muted-foreground sm:mt-9 sm:block" aria-hidden />}
                  {spec.to && (
                    <Field label={type === "trasferimento" ? "Entra in" : "Magazzino di entrata"} required error={e.toWarehouseId?.message} htmlFor="mv-to">
                      {whSelect("toWarehouseId", "mv-to", Boolean(e.toWarehouseId))}
                    </Field>
                  )}
                </div>
              )}

              {spec.site && (
                <Field
                  label={type === "reso_cantiere" ? "Cantiere da cui rientra" : "Cantiere di destinazione"}
                  required
                  error={e.siteId?.message}
                  htmlFor="mv-site"
                  hint={siteNet !== null && product ? `Uscito verso questo cantiere, al netto dei resi: ${formatQty(siteNet, product.unit)}` : undefined}
                >
                  <Controller
                    control={control}
                    name="siteId"
                    render={({ field }) => (
                      <Select value={field.value ?? undefined} onValueChange={(v) => { field.onChange(v); clearErrors("siteId"); }}>
                        <SelectTrigger id="mv-site" className="w-full" aria-invalid={Boolean(e.siteId) || undefined} aria-describedby={fieldMessageId("mv-site")}>
                          <SelectValue placeholder="Scegli il cantiere" />
                        </SelectTrigger>
                        <SelectContent>
                          {sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.code} · {s.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </Field>
              )}
              {spec.supplier !== "none" && (
                <Field label="Fornitore" required={spec.supplier === "required"} error={e.supplierId?.message} htmlFor="mv-supplier">
                  <Controller
                    control={control}
                    name="supplierId"
                    render={({ field }) => (
                      <Select value={field.value ?? NONE} onValueChange={(v) => { field.onChange(v === NONE ? null : v); clearErrors("supplierId"); }}>
                        <SelectTrigger id="mv-supplier" className="w-full" aria-invalid={Boolean(e.supplierId) || undefined} aria-describedby={e.supplierId ? fieldMessageId("mv-supplier") : undefined}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {spec.supplier === "optional" && <SelectItem value={NONE}>Non indicato</SelectItem>}
                          {spec.supplier === "required" && <SelectItem value={NONE} disabled>Scegli il fornitore</SelectItem>}
                          {db.suppliers.filter((s) => s.active).map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                        </SelectContent>
                      </Select>
                    )}
                  />
                </Field>
              )}

              {incoming.length > 0 && product && (
                <InlineNote tone="warning" title="Questo articolo è già in arrivo con un ordine">
                  {incoming.map((l) => (
                    <span key={l.item.id} className="block">
                      <Link href={`/acquisti/${l.order.id}`} className="font-medium text-navy underline underline-offset-2">{l.order.number}</Link>: da ricevere {formatQty(l.quantity, product.unit)}.
                    </span>
                  ))}
                  Se è questa merce, registra il ricevimento dalla pagina dell&apos;ordine: così l&apos;ordine si aggiorna e il carico non si ripete.
                </InlineNote>
              )}

              {pendingDeliveries.length > 0 && product && (
                <InlineNote tone="warning" title="Per questo cantiere c'è già una richiesta da consegnare">
                  {pendingDeliveries.map((l) => (
                    <span key={l.item.id} className="block">
                      <Link href={`/richieste/${l.request.id}`} className="font-medium text-navy underline underline-offset-2">{l.request.number}</Link>: da consegnare {formatQty(l.quantity, product.unit)}.
                    </span>
                  ))}
                  Se è questo materiale, registra la consegna dalla richiesta: così la richiesta si aggiorna e lo scarico non si ripete.
                </InlineNote>
              )}

              {/* Effetto sulla giacenza, aggiornato mentre si scrive: annunciato, e come avviso se l'uscita supera la disponibilità. */}
              <div id="mv-preview" role={preview?.insufficient ? "alert" : "status"} aria-live="polite">
                {product && preview && (
                  <div className={cn("rounded-md px-3 py-2.5 text-sm ring-1 ring-inset", preview.insufficient ? "bg-danger-soft text-danger ring-danger/15" : "bg-surface-subtle text-foreground ring-border")}>
                    <p className="font-semibold">{preview.insufficient ? "Giacenza insufficiente: riduci la quantità o cambia magazzino" : "Effetto sulla giacenza"}</p>
                    <ul className="mt-1 space-y-0.5">
                      {preview.effects.map((fx) => (
                        <li key={fx.warehouseId} className="flex flex-wrap items-baseline justify-between gap-x-3 tabular">
                          <span className={preview.insufficient ? "" : "text-muted-foreground-strong"}>{whName(fx.warehouseId)}</span>
                          <span className="font-medium whitespace-nowrap">
                            {fx.after < 0
                              ? `${formatQty(fx.before, product.unit)} disponibili, ne mancano ${formatQty(-fx.after, product.unit)}`
                              : `${formatQty(fx.before, product.unit)} → ${formatQty(fx.after, product.unit)}`}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {type === "trasferimento" && !preview.insufficient && (
                      <p className="mt-1 text-xs text-muted-foreground">Totale dell&apos;impresa invariato: {formatQty(stockFromIndex(index, product.id), product.unit)}.</p>
                    )}
                  </div>
                )}
              </div>

              <Field label={isRectify ? "Causale" : "Causale o nota"} required={isRectify} error={e.reason?.message} htmlFor="mv-reason">
                <Textarea id="mv-reason" rows={2} {...register("reason")} placeholder={isRectify ? "Es. differenza da inventario fisico, sacchi rotti" : "Facoltativa"} />
              </Field>
              <Field label="Documento di riferimento" htmlFor="mv-doc" hint="Es. numero del DDT o del verbale">
                <Input id="mv-doc" {...register("documentRef")} autoComplete="off" />
              </Field>
            </form>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => setOpen(false)}>Annulla</Button>
              <Button type="submit" form="movement-form" disabled={pending}>
                <PackageCheck aria-hidden /> {pending ? "Invio…" : "Registra movimento"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
