"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useForm, useWatch, Controller, type SubmitHandler } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, PackageMinus, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Field, fieldMessageId } from "@/components/shared/form-field";
import { Combobox } from "@/components/shared/combobox";
import { consumptionSchema, type ConsumptionInput } from "@/lib/validation/schemas";
import { registerConsumption } from "@/features/inventory/service";
import { reportUnloadsOnDay, siteDeliveredBalance } from "@/features/reports/direct-unload-check";
import { movementEffects, stockFromIndex, stockIndexOf } from "@/lib/domain/inventory";
import { appStore } from "@/store/app-store";
import { precisionHint, quantityError, quantityInputProps } from "@/lib/domain/quantity";
import { useActions, useCurrentUser, useDb, useVisibleSiteIds } from "@/store/hooks";
import { availabilityOf } from "@/lib/domain/people";
import { useOperationKey } from "@/hooks/use-operation-key";
import { formatDate, formatQty } from "@/lib/utils/format";
import { toISODate } from "@/lib/utils/dates";
import { cn } from "@/lib/utils";
import { UNIT } from "@/config/labels";

/**
 * Registrazione rapida del materiale preso dal magazzino e usato in cantiere (pensata per smartphone).
 * Genera uno "Scarico per cantiere" con chiave di idempotenza: un doppio invio non scarica due volte.
 * Mostra la giacenza prima e dopo, blocca le quantità oltre la disponibilità e, dopo il salvataggio,
 * un riepilogo letto dai dati salvati.
 */
export function ConsumptionDialog({
  defaultSiteId,
  defaultProductId,
  trigger,
  correction,
  open: controlledOpen,
  onOpenChange,
}: {
  defaultSiteId?: string | null;
  defaultProductId?: string | null;
  trigger?: React.ReactNode;
  /** «Correggi e rinvia» di un consumo rifiutato: stessi dati e stessa chiave della voce in coda. */
  correction?: { values: ConsumptionInput; operationKey: string };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const db = useDb();
  const siteIds = useVisibleSiteIds();
  const { runAsync, pending } = useActions();
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = (o: boolean) => (onOpenChange ?? setInternalOpen)(o);
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const [opKey, renewKey, reuseKey] = useOperationKey();
  const doneRef = useRef<HTMLHeadingElement>(null);

  const sites = db.sites.filter((s) => !s.deletedAt && (s.status === "attivo" || s.status === "in_ritardo" || s.status === "sospeso") && (siteIds === null || siteIds.has(s.id)));
  // 0017: si consuma solo da un magazzino temporaneo ammesso per il cantiere (furgone, squadra, magazzino del
  // cantiere), mai da un magazzino fisso. L'elenco viene dalle stesse regole del server.
  const [allowedIds, setAllowedIds] = useState<string[]>([]);
  const me = useCurrentUser();
  const people = db.employees.filter((x) => availabilityOf(x) !== "non_attivo");
  const pickable = allowedIds.map((id) => db.warehouses.find((w) => w.id === id)).filter((w): w is NonNullable<typeof w> => Boolean(w));
  const mainWh = pickable[0] ?? { id: "" };
  const singleWarehouse = pickable.length === 1;
  const index = useMemo(() => stockIndexOf({ movements: db.movements, stockLevels: db.stockLevels }), [db.movements, db.stockLevels]);
  const initialSite = defaultSiteId && sites.some((s) => s.id === defaultSiteId) ? defaultSiteId : sites[0]?.id ?? "";

  const form = useForm<ConsumptionInput>({
    resolver: zodResolver(consumptionSchema),
    defaultValues: { siteId: initialSite, warehouseId: mainWh.id, productId: defaultProductId ?? "", quantity: NaN, note: "" },
  });
  const { register, handleSubmit, control, formState, reset, setError, getValues, clearErrors } = form;
  const e = formState.errors;
  const productId = useWatch({ control, name: "productId" });
  const warehouseId = useWatch({ control, name: "warehouseId" });
  const siteId = useWatch({ control, name: "siteId" });
  useEffect(() => {
    if (!siteId) return;
    let alive = true;
    appStore
      .materialSources(siteId, null, false)
      .then((rows) => {
        if (!alive) return;
        const ids = [...new Set(rows.map((r) => r.warehouseId))];
        setAllowedIds(ids);
        if (ids.length && !ids.includes(getValues("warehouseId"))) form.setValue("warehouseId", ids[0]);
      })
      .catch(() => alive && setAllowedIds([]));
    return () => {
      alive = false;
    };
  }, [siteId, db.movements, getValues, form]);
  const quantity = useWatch({ control, name: "quantity" });
  const product = db.products.find((p) => p.id === productId);
  const unit = product ? UNIT[product.unit] : null;
  const preview = product ? movementEffects(index, product.id, warehouseId, null, quantity) : null;
  const available = product ? stockFromIndex(index, product.id, warehouseId) : null;
  const whName = (id: string) => db.warehouses.find((w) => w.id === id)?.name ?? "Magazzino";
  // Avvisi di possibile doppio scarico (non bloccano: i dati non dicono se è lo stesso materiale).
  const deliveredOpen = product && siteId ? siteDeliveredBalance(db, siteId, product.id) : null;
  const reportToday = product && siteId ? reportUnloadsOnDay(db, siteId, product.id, toISODate(new Date())) : null;
  const doubleUnloadHints = product
    ? [
        deliveredOpen && deliveredOpen.unaccounted > 0
          ? `Al cantiere risultano consegnati ${formatQty(deliveredOpen.unaccounted, product.unit)}${deliveredOpen.lastDeliveryAt ? ` (ultima consegna il ${formatDate(deliveredOpen.lastDeliveryAt)})` : ""} non ancora indicati come usati nei rapportini: se usi quel materiale, non registrare un consumo, indicalo nel rapportino come «Già presente in cantiere».`
          : null,
        reportToday
          ? `${reportToday.reports.length === 1 ? `Il rapportino ${reportToday.reports[0]}` : `I rapportini ${reportToday.reports.join(", ")}`} di oggi ${reportToday.reports.length === 1 ? "indica" : "indicano"} già ${formatQty(reportToday.quantity, product.unit)} dal magazzino: se è lo stesso materiale, non registrarlo di nuovo qui.`
          : null,
      ].filter((x): x is string => x !== null)
    : [];
  const siteName = (id: string) => db.sites.find((s) => s.id === id)?.name ?? "Cantiere";

  // Dopo il salvataggio il focus va sulla conferma (dopo il render: la validazione di handleSubmit è asincrona).
  useEffect(() => {
    if (savedKey) doneRef.current?.focus();
  }, [savedKey]);

  const saved = savedKey ? db.movements.find((m) => m.operationKey === `consumo:${savedKey}`) : undefined;
  const savedProduct = saved ? db.products.find((p) => p.id === saved.productId) : undefined;

  /** Nuovo consumo: chiave nuova, cantiere e magazzino restano quelli dell'ultima registrazione. */
  const startNew = (keepContext: boolean) => {
    if (correction) {
      reset(correction.values);
      reuseKey(correction.operationKey);
      setSavedKey(null);
      return;
    }
    const current = getValues();
    reset({
      siteId: keepContext && sites.some((s) => s.id === current.siteId) ? current.siteId : initialSite,
      warehouseId: keepContext ? current.warehouseId : mainWh.id,
      productId: defaultProductId ?? "",
      quantity: NaN,
      note: "",
    });
    renewKey();
    setSavedKey(null);
  };

  const onValid: SubmitHandler<ConsumptionInput> = async (values) => {
    if (pending) return;
    // Stessa regola del servizio: interi per pz, sacchi e confezioni; per le altre unità i decimali dichiarati.
    const precision = product ? quantityError(values.quantity, product.unit) : null;
    if (precision) {
      setError("quantity", { message: precision });
      return;
    }
    if (preview?.insufficient && product) {
      setError("quantity", { message: `In ${whName(values.warehouseId)} ce ne sono solo ${formatQty(available ?? 0, product.unit)}` });
      return;
    }
    const res = await runAsync(registerConsumption, { values, operationKey: opKey }, {
      success: () => `Consumo registrato: ${formatQty(values.quantity, product!.unit)} di ${product!.name} per ${siteName(values.siteId)}.`,
    });
    // Il riepilogo compare solo se il salvataggio è riuscito; un errore lascia il modulo compilato.
    // In coda (senza campo): non è registrato, nessun riepilogo «registrato»; il consumo compare «In attesa di invio».
    if (res.ok && res.queued) {
      renewKey();
      setOpen(false);
    } else if (res.ok) {
      setSavedKey(opKey);
    }
  };
  const onSubmit = (ev: FormEvent<HTMLFormElement>) => handleSubmit(onValid)(ev);

  // Apertura comandata dall'esterno (correzione dalla coda): si caricano i dati della voce.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (controlledOpen && !wasOpen.current) startNew(true);
    wasOpen.current = Boolean(controlledOpen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- solo all'apertura
  }, [controlledOpen]);

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) startNew(true);
        setOpen(o);
      }}
    >
      {controlledOpen === undefined && (
        <DialogTrigger asChild>
          {trigger ?? (
            <Button variant="outline">
              <PackageMinus /> Registra consumo
            </Button>
          )}
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-lg">
        {saved && savedProduct ? (
          <>
            <DialogHeader>
              <DialogTitle asChild>
                <h2 ref={doneRef} tabIndex={-1} className="flex items-center gap-2 outline-none">
                  <CheckCircle2 className="size-5 text-success" aria-hidden />
                  Consumo registrato
                </h2>
              </DialogTitle>
              <DialogDescription>
                {formatQty(saved.quantity, savedProduct.unit)} di {savedProduct.name} per {saved.siteId ? siteName(saved.siteId) : "il cantiere"}.
              </DialogDescription>
            </DialogHeader>
            <dl role="status" className="divide-y rounded-md border bg-surface-subtle">
              <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <dt className="text-muted-foreground-strong">Preso da</dt>
                <dd className="font-medium text-foreground">{saved.fromWarehouseId ? whName(saved.fromWarehouseId) : "—"}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <dt className="text-muted-foreground-strong">Rimasti in magazzino</dt>
                <dd className="font-semibold text-navy tabular">
                  {saved.fromWarehouseId ? formatQty(stockFromIndex(index, savedProduct.id, saved.fromWarehouseId), savedProduct.unit) : "—"}
                </dd>
              </div>
            </dl>
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => startNew(true)}>Registra un altro</Button>
              <Button type="button" onClick={() => setOpen(false)}>Fatto</Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Registra consumo di materiale</DialogTitle>
              <DialogDescription>
                Materiale preso dal magazzino e usato in cantiere: la giacenza scende subito. Se lo stesso materiale è già nel rapportino, non registrarlo di nuovo qui.
              </DialogDescription>
            </DialogHeader>
            {sites.length === 0 ? (
              <p className="text-sm text-muted-foreground">Non hai un cantiere aperto assegnato: il consumo si registra solo sui cantieri attivi, in ritardo o sospesi che segui.</p>
            ) : (
              <form id="consumption-form" onSubmit={onSubmit} className="grid grid-cols-1 gap-4" noValidate>
                {sites.length === 1 ? (
                  <div className="text-sm">
                    <p className="text-[0.8125rem] font-medium text-foreground">Cantiere</p>
                    <p className="mt-1 font-semibold text-navy">{sites[0].name}</p>
                  </div>
                ) : (
                  <Field label="Cantiere" required error={e.siteId?.message} htmlFor="cs-site">
                    <Controller
                      control={control}
                      name="siteId"
                      render={({ field }) => (
                        <Select value={field.value} onValueChange={field.onChange}>
                          <SelectTrigger id="cs-site" className="w-full" aria-invalid={Boolean(e.siteId) || undefined} aria-describedby={e.siteId ? fieldMessageId("cs-site") : undefined}>
                            <SelectValue placeholder="Scegli il cantiere" />
                          </SelectTrigger>
                          <SelectContent position="popper">
                            {sites.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      )}
                    />
                  </Field>
                )}
                <Field label="Materiale" required error={e.productId?.message} htmlFor="cs-product">
                  <Controller
                    control={control}
                    name="productId"
                    render={({ field }) => (
                      <Combobox
                        id="cs-product"
                        value={field.value}
                        onChange={(v) => { field.onChange(v); clearErrors("productId"); }}
                        placeholder="Scrivi il nome, es. cemento"
                        invalid={Boolean(e.productId)}
                        options={db.products.filter((p) => p.active).map((p) => ({
                          value: p.id,
                          label: p.name,
                          description: `${p.sku} · in ${whName(warehouseId)} ${formatQty(stockFromIndex(index, p.id, warehouseId), p.unit)}`,
                          keywords: [p.sku],
                        }))}
                      />
                    )}
                  />
                </Field>
                <div className={cn("grid grid-cols-1 gap-4", !singleWarehouse && "sm:grid-cols-2")}>
                  <Field label={`Quantità${unit ? ` (${unit.short})` : ""}`} required error={e.quantity?.message} htmlFor="cs-qty" hint={product ? precisionHint(product.unit) : undefined}>
                    <Input
                      id="cs-qty"
                      type="number"
                      {...quantityInputProps(product?.unit)}
                      min={0}
                      {...register("quantity", { valueAsNumber: true })}
                      aria-invalid={Boolean(e.quantity) || Boolean(preview?.insufficient)}
                      aria-describedby="cs-preview"
                    />
                  </Field>
                  {!singleWarehouse && (
                    <Field label="Preso da" required htmlFor="cs-wh">
                      <Controller
                        control={control}
                        name="warehouseId"
                        render={({ field }) => (
                          <Select value={field.value} onValueChange={(v) => { field.onChange(v); clearErrors("quantity"); }}>
                            <SelectTrigger id="cs-wh" className="w-full"><SelectValue /></SelectTrigger>
                            <SelectContent position="popper">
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
                    </Field>
                  )}
                </div>
                <div id="cs-preview" role={preview?.insufficient ? "alert" : "status"} aria-live="polite">
                  {product && available !== null && (
                    <p className={cn("rounded-md px-3 py-2 text-sm ring-1 ring-inset", preview?.insufficient ? "bg-danger-soft font-medium text-danger ring-danger/15" : "bg-surface-subtle text-foreground ring-border")}>
                      {preview?.insufficient ? (
                        <>Non basta: in {whName(warehouseId)} ce ne sono {formatQty(available, product.unit)}. Riduci la quantità{singleWarehouse ? "" : " o scegli un altro magazzino"}.</>
                      ) : preview ? (
                        <>In {whName(warehouseId)}: <span className="font-semibold tabular">{formatQty(available, product.unit)} → {formatQty(preview.effects[0].after, product.unit)}</span></>
                      ) : (
                        <>In {whName(warehouseId)} ce ne sono <span className="font-semibold tabular">{formatQty(available, product.unit)}</span></>
                      )}
                    </p>
                  )}
                </div>
                {doubleUnloadHints.length > 0 && (
                  <div role="status" className="flex gap-2 rounded-md border border-l-[3px] border-l-amber bg-card px-3 py-2 text-xs">
                    <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden />
                    <div className="min-w-0 space-y-1">
                      <p className="font-medium">Possibile doppio scarico</p>
                      {doubleUnloadHints.map((h) => (
                        <p key={h}>{h}</p>
                      ))}
                    </div>
                  </div>
                )}
                {pickable.length === 0 && (
                  <p role="status" className="text-sm text-muted-foreground">Nessun materiale affidato per questo cantiere: serve prima un affidamento al furgone, alla squadra o al magazzino del cantiere.</p>
                )}
                {me.role === "admin" && (
                  <Field label="Usato da" required={!me.employeeId} hint="Chi ha usato il materiale: resta distinto da chi registra." htmlFor="cs-emp">
                    <Controller
                      control={control}
                      name="employeeId"
                      render={({ field }) => (
                        <Select value={field.value ?? undefined} onValueChange={field.onChange}>
                          <SelectTrigger id="cs-emp" className="w-full"><SelectValue placeholder="Scegli la persona" /></SelectTrigger>
                          <SelectContent>{people.map((x) => <SelectItem key={x.id} value={x.id}>{x.firstName} {x.lastName}</SelectItem>)}</SelectContent>
                        </Select>
                      )}
                    />
                  </Field>
                )}
                <Field label="Nota (facoltativa)" hint="Es. per quale lavoro o in quale stanza." htmlFor="cs-note">
                  <Textarea id="cs-note" rows={2} {...register("note")} />
                </Field>
              </form>
            )}
            <DialogFooter>
              <Button variant="outline" type="button" onClick={() => setOpen(false)}>Annulla</Button>
              <Button type="submit" form="consumption-form" disabled={sites.length === 0 || pending}>
                <PackageMinus aria-hidden /> {pending ? "Invio…" : "Scarica dal magazzino"}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
