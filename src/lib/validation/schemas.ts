import { z } from "zod";
import type { Unit } from "@/types/domain";
import { quantityError } from "@/lib/domain/quantity";

/**
 * Schemi di validazione condivisi tra form (React Hook Form) e servizi di dominio.
 * Messaggi in italiano, pensati per l'utente finale.
 */

// Messaggi predefiniti di Zod in italiano (per i casi senza messaggio esplicito).
z.config(z.locales.it());

/** Messaggio per il limite di lunghezza di un testo. */
const tooLong = (label: string, max: number) => `${label}: massimo ${max.toLocaleString("it-IT")} caratteri`;
const req = (label: string) => z.string().trim().min(1, `Compila il campo «${label}»`);
const text = (label: string, max: number) => z.string().max(max, tooLong(label, max));
const isoDate = (label: string) => z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label}: inserisci una data valida`);
const num = (label: string) => z.number({ error: `${label}: inserisci un numero` }).refine(Number.isFinite, `${label}: inserisci un numero`);
const positive = (label: string) => num(label).refine((n) => n > 0, `${label}: inserisci un valore maggiore di zero`);
const nonNegative = (label: string) => num(label).refine((n) => n >= 0, `${label}: inserisci un valore pari o superiore a zero`);
const optionalId = z.string().nullable();

export const siteStatusEnum = z.enum(["pianificazione", "attivo", "sospeso", "in_ritardo", "completato", "archiviato"]);

export const siteSchema = z
  .object({
    name: req("Nome").max(120, "Nome: massimo 120 caratteri"),
    code: req("Codice").max(20, "Codice: massimo 20 caratteri").regex(/^[A-Z0-9-]+$/i, "Codice: usa solo lettere, numeri e trattini"),
    client: req("Cliente"),
    address: req("Indirizzo"),
    city: req("Città"),
    description: text("Descrizione", 2000),
    startDate: isoDate("Data inizio"),
    expectedEndDate: isoDate("Data fine prevista"),
    budget: nonNegative("Budget"),
    contractValue: nonNegative("Importo contrattuale").nullable(),
    foremanId: optionalId,
    workerIds: z.array(z.string()),
    status: siteStatusEnum,
    progress: num("Avanzamento").refine((n) => n >= 0 && n <= 100, "Avanzamento: inserisci un valore tra 0 e 100"),
    notes: text("Note", 2000),
  })
  .refine((v) => v.expectedEndDate >= v.startDate, {
    message: "La data di fine prevista non può essere precedente alla data di inizio",
    path: ["expectedEndDate"],
  });
export type SiteInput = z.infer<typeof siteSchema>;

export const activitySchema = z
  .object({
    siteId: req("Cantiere"),
    title: req("Titolo").max(140, tooLong("Titolo", 140)),
    category: req("Categoria"),
    description: text("Descrizione", 2000),
    assigneeId: optionalId,
    startDate: isoDate("Data inizio"),
    dueDate: isoDate("Scadenza"),
    status: z.enum(["da_iniziare", "in_corso", "bloccata", "completata"]),
    priority: z.enum(["bassa", "media", "alta", "urgente"]),
    progress: num("Avanzamento").refine((n) => n >= 0 && n <= 100, "Avanzamento: inserisci un valore tra 0 e 100"),
    plannedHours: nonNegative("Ore previste"),
    actualHours: nonNegative("Ore effettive"),
    notes: text("Note", 2000),
  })
  .refine((v) => v.dueDate >= v.startDate, { message: "La scadenza non può essere precedente alla data di inizio", path: ["dueDate"] })
  .refine((v) => v.status !== "completata" || v.progress === 100, {
    message: "Un'attività completata è al 100%: per un valore inferiore scegli lo stato «In corso»",
    path: ["progress"],
  });
export type ActivityInput = z.infer<typeof activitySchema>;

const reportWorkerSchema = z.object({
  employeeId: z.string().min(1, "Seleziona la persona"),
  hours: num("Ore").refine((n) => n > 0 && n <= 16, "Ore: inserisci un valore maggiore di 0 e fino a 16"),
});
const reportWorkLineSchema = z.object({
  id: z.string(),
  description: req("Lavorazione").max(500, tooLong("Lavorazione", 500)),
  activityId: optionalId,
  quantity: nonNegative("Quantità").nullable(),
  unit: text("Unità", 20),
});
const reportMaterialSchema = z.object({
  id: z.string(),
  productId: req("Prodotto"),
  quantity: positive("Quantità"),
  /** «magazzino» resta leggibile per le righe storiche: l'invio la rifiuta (migrazione 0017). */
  source: z.enum(["affidato", "magazzino", "cantiere"]),
  warehouseId: optionalId,
  movementId: optionalId,
  /** Chi ha usato il materiale (riga «affidato»). */
  employeeId: optionalId.optional(),
});

/** Schema completo, richiesto per l'INVIO del rapportino. */
export const reportSchema = z.object({
  siteId: req("Cantiere"),
  date: isoDate("Data"),
  weather: z.enum(["sereno", "nuvoloso", "pioggia", "neve", "vento", "nebbia"]),
  temperature: num("Temperatura").nullable(),
  workers: z.array(reportWorkerSchema).min(1, "Indica almeno una persona presente"),
  works: z.array(reportWorkLineSchema).min(1, "Descrivi almeno una lavorazione svolta"),
  materials: z.array(reportMaterialSchema),
  problems: text("Problemi", 2000),
  delays: text("Ritardi", 2000),
  incident: z.object({ occurred: z.boolean(), description: text("Descrizione dell'incidente", 2000) }),
  notes: text("Note", 2000),
  photoIds: z.array(z.string()).max(12, "Puoi allegare al massimo 12 foto per rapportino"),
});

/** Schema per il salvataggio in BOZZA: personale e lavorazioni possono essere incompleti. */
export const reportDraftSchema = reportSchema.extend({
  workers: z.array(reportWorkerSchema),
  works: z.array(reportWorkLineSchema.extend({ description: text("Lavorazione", 500) })),
});
export type ReportInput = z.infer<typeof reportSchema>;

export const productSchema = z
  .object({
  sku: req("Codice articolo").max(30, tooLong("Codice articolo", 30)).regex(/^[A-Z0-9-]+$/i, "Codice articolo: usa solo lettere, numeri e trattini"),
  name: req("Nome").max(160, tooLong("Nome", 160)),
  category: z.enum(["cementi_leganti", "laterizi", "materiali_edili", "ferramenta", "impiantistica", "elettrico", "idraulica", "pitture", "attrezzature", "dpi", "varie"]),
  description: text("Descrizione", 1000),
  unit: z.enum(["pz", "sacchi", "kg", "t", "l", "m", "m2", "m3", "conf"]),
  minStock: nonNegative("Scorta minima"),
  unitCost: nonNegative("Costo unitario"),
  supplierId: optionalId,
  /** Categoria principale e sottocategoria (facoltative; la sottocategoria richiede la categoria). */
  categoryId: optionalId.default(null),
  subcategoryId: optionalId.default(null),
  /** Testo libero storico: «Nota ubicazione (vecchia)». Le ubicazioni vere si gestiscono per magazzino. */
  location: text("Nota ubicazione (vecchia)", 60),
  active: z.boolean(),
  })
  // La scorta minima segue la precisione dell'unità: 12,5 sacchi non esistono.
  .superRefine((v, ctx) => {
    const error = quantityError(v.minStock, v.unit, { allowZero: true, what: "La scorta minima" });
    if (error) ctx.addIssue({ code: "custom", path: ["minStock"], message: error });
  });
export type ProductInput = z.input<typeof productSchema>;

/** Nuova categoria (parentId null) o sottocategoria. */
export const productCategorySchema = z.object({
  parentId: optionalId,
  name: req("Nome").max(80, tooLong("Nome", 80)),
});
export type ProductCategoryInput = z.infer<typeof productCategorySchema>;

export const movementTypeEnum = z.enum(["carico_iniziale", "acquisto", "scarico_cantiere", "reso_cantiere", "trasferimento", "rettifica", "reso_fornitore"]);

export const manualMovementSchema = z.object({
  type: movementTypeEnum,
  productId: req("Prodotto"),
  quantity: positive("Quantità"),
  fromWarehouseId: optionalId,
  toWarehouseId: optionalId,
  siteId: optionalId,
  supplierId: optionalId,
  adjustment: z.enum(["aumento", "diminuzione"]),
  reason: text("Causale", 300),
  documentRef: text("Riferimento documento", 60),
});
export type ManualMovementInput = z.infer<typeof manualMovementSchema>;

// ---------------------------------------------------------------------------
// Magazzini, ubicazioni e operazioni di magazzino (schema demo v3)
// ---------------------------------------------------------------------------

export const warehouseKindEnum = z.enum(["principale", "deposito", "furgone", "squadra", "cantiere"]);

/** Targa: maiuscolo e senza spazi. Lo schema la normalizza prima del controllo. */
export const plateSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, "").toUpperCase())
  .pipe(z.string().min(5, "Targa: almeno 5 caratteri").max(10, "Targa: massimo 10 caratteri").regex(/^[A-Z0-9]+$/, "Targa: usa solo lettere e numeri"));

export const warehouseSchema = z.object({
  name: req("Nome").max(80, tooLong("Nome", 80)),
  code: req("Codice").max(20, tooLong("Codice", 20)).regex(/^[A-Z0-9-]+$/i, "Codice: usa solo lettere, numeri e trattini"),
  address: text("Indirizzo", 200),
  kind: warehouseKindEnum,
  responsibleEmployeeId: optionalId,
  plate: plateSchema.nullable(),
  siteId: optionalId,
  equipmentId: optionalId,
});
export type WarehouseInput = z.input<typeof warehouseSchema>;

export const locationSchema = z.object({
  warehouseId: req("Magazzino"),
  parentId: optionalId,
  name: req("Nome").max(40, tooLong("Nome", 40)),
});
export type LocationInput = z.infer<typeof locationSchema>;

/** 0019: rinomina di un magazzino fisso (solo nome e indirizzo). */
export const renameWarehouseSchema = z.object({
  id: req("Magazzino"),
  name: req("Nome").max(80, tooLong("Nome", 80)),
  address: text("Indirizzo", 200),
});
export type RenameWarehouseInput = z.infer<typeof renameWarehouseSchema>;

/** 0019: rinomina di un'ubicazione (40 caratteri) o di una categoria (80). */
export const renameLocationSchema = z.object({ id: req("Ubicazione"), name: req("Nome").max(40, tooLong("Nome", 40)) });
export const renameCategorySchema = z.object({ id: req("Categoria"), name: req("Nome").max(80, tooLong("Nome", 80)) });
export type RenameInput = { id: string; name: string };
export type SetActiveInput = { id: string; active: boolean };

export const productLocationSchema = z.object({
  productId: req("Prodotto"),
  warehouseId: req("Magazzino"),
  /** `null` toglie l'ubicazione dell'articolo in quel magazzino. */
  locationId: optionalId,
});
export type ProductLocationInput = z.infer<typeof productLocationSchema>;

export const stockOperationKindEnum = z.enum(["carico", "acquisto", "trasferimento", "affidamento", "rientro", "consumo", "rettifica", "reso_fornitore", "reso_cantiere"]);

export const stockOperationSchema = z.object({
  kind: stockOperationKindEnum,
  fromWarehouseId: optionalId,
  toWarehouseId: optionalId,
  siteId: optionalId,
  supplierId: optionalId,
  /** A chi è affidato (affidamento) o chi ha usato il materiale (consumo). Vuoto = predefinito. */
  employeeId: optionalId,
  /** Solo per la rettifica: verso della correzione. */
  adjustment: z.enum(["aumento", "diminuzione"]).nullable(),
  note: text("Note", 500),
  reason: text("Motivo", 300),
  documentRef: text("Riferimento documento", 60),
  lines: z
    .array(z.object({ productId: req("Prodotto"), quantity: positive("Quantità") }))
    .min(1, "Aggiungi almeno un articolo")
    .max(100, "Puoi registrare al massimo 100 articoli per operazione"),
});
export type StockOperationInput = z.infer<typeof stockOperationSchema>;

/**
 * «Affida e consuma» (solo titolare, migrazione 0017): il materiale preso da un magazzino fisso passa da un
 * magazzino temporaneo (furgone, squadra o, se non indicato, il magazzino del cantiere) e viene consumato sul
 * cantiere, in un'unica operazione. Chi ha usato il materiale e il motivo sono obbligatori.
 */
export const assignConsumeSchema = z.object({
  fromWarehouseId: req("Magazzino di origine"),
  /** Vuoto = magazzino del cantiere (creato se manca). */
  toWarehouseId: optionalId,
  siteId: req("Cantiere"),
  employeeId: req("Chi ha usato il materiale"),
  reason: req("Motivo").max(300, tooLong("Motivo", 300)),
  note: text("Note", 500),
  documentRef: text("Riferimento documento", 60),
  lines: z
    .array(z.object({ productId: req("Prodotto"), quantity: positive("Quantità") }))
    .min(1, "Aggiungi almeno un articolo")
    .max(100, "Puoi registrare al massimo 100 articoli per operazione"),
});
export type AssignConsumeInput = z.infer<typeof assignConsumeSchema>;

/** Conta di fine giornata di un magazzino temporaneo: per ogni articolo giacenza vista e quantità contata. */
export const stockCountSchema = z.object({
  warehouseId: req("Magazzino"),
  lines: z
    .array(
      z.object({
        productId: req("Articolo"),
        expected: nonNegative("Giacenza"),
        counted: nonNegative("Quantità contata"),
        reason: z.enum(["ammanco", "rotto", "smarrito", "eccedenza"]).nullable(),
      }),
    )
    .min(1, "Conta almeno un articolo")
    .max(200, "Puoi contare al massimo 200 articoli alla volta"),
});
export type StockCountInput = z.infer<typeof stockCountSchema>;

export const consumptionSchema = z.object({
  siteId: req("Cantiere"),
  warehouseId: req("Magazzino"),
  productId: req("Prodotto"),
  quantity: positive("Quantità"),
  note: text("Nota", 300),
  /** Chi ha usato il materiale: solo il titolare può indicare un'altra persona (vuoto = sé stesso). */
  employeeId: optionalId.optional(),
});
export type ConsumptionInput = z.infer<typeof consumptionSchema>;

export const requestSchema = z.object({
  siteId: req("Cantiere"),
  neededBy: isoDate("Serve entro il"),
  priority: z.enum(["bassa", "media", "alta", "urgente"]),
  items: z
    .array(z.object({ productId: req("Prodotto"), quantityRequested: positive("Quantità"), note: text("Nota", 200) }))
    .min(1, "Aggiungi almeno un prodotto"),
  notes: text("Note", 1000),
});
export type RequestInput = z.infer<typeof requestSchema>;

export const orderSchema = z.object({
  supplierId: req("Fornitore"),
  siteId: optionalId,
  orderDate: isoDate("Data ordine"),
  expectedDate: isoDate("Data consegna prevista"),
  items: z
    .array(z.object({ productId: req("Prodotto"), quantity: positive("Quantità"), unitPrice: nonNegative("Prezzo") }))
    .min(1, "Aggiungi almeno una riga"),
  notes: text("Note", 1000),
});
export type OrderInput = z.infer<typeof orderSchema>;

export const employeeSchema = z.object({
  firstName: req("Nome").max(60, tooLong("Nome", 60)),
  lastName: req("Cognome").max(60, tooLong("Cognome", 60)),
  jobTitle: req("Mansione"),
  phone: text("Telefono", 30),
  email: z.union([z.literal(""), z.email("Email non valida: controlla di averla scritta per intero")]),
  siteId: optionalId,
  status: z.enum(["attivo", "ferie", "malattia", "non_attivo"]),
  hireDate: isoDate("Data assunzione"),
  skills: z.array(z.string()),
  hourlyCost: nonNegative("Costo orario"),
  notes: text("Note", 1000),
});
export type EmployeeInput = z.infer<typeof employeeSchema>;

export const supplierSchema = z.object({
  name: req("Ragione sociale").max(160, tooLong("Ragione sociale", 160)),
  contactName: text("Referente", 80),
  phone: text("Telefono", 30),
  email: z.union([z.literal(""), z.email("Email non valida: controlla di averla scritta per intero")]),
  address: text("Indirizzo", 160),
  city: text("Città", 80),
  vatNumber: text("Partita IVA", 40),
  categories: z.array(z.string()),
  notes: text("Note", 1000),
});
export type SupplierInput = z.infer<typeof supplierSchema>;

export const equipmentSchema = z.object({
  code: req("Codice inventario").max(20, tooLong("Codice inventario", 20)),
  name: req("Nome").max(120, tooLong("Nome", 120)),
  category: z.enum(["mezzi_movimento_terra", "veicoli", "sollevamento", "opere_provvisionali", "macchinari", "utensili"]),
  status: z.enum(["disponibile", "in_uso", "manutenzione", "fuori_servizio"]),
  siteId: optionalId,
  responsibleId: optionalId,
  purchaseDate: isoDate("Data acquisto"),
  nextMaintenance: isoDate("Prossima manutenzione").nullable(),
  dailyCost: nonNegative("Costo giornaliero"),
  notes: text("Note", 1000),
});
export type EquipmentInput = z.infer<typeof equipmentSchema>;

export const documentSchema = z.object({
  name: req("Nome").max(160, tooLong("Nome", 160)),
  category: z.enum(["contratti", "preventivi", "ordini", "ddt", "rapportini", "fotografie", "tecnici", "sicurezza", "altro"]),
  siteId: optionalId,
  date: isoDate("Data"),
  status: z.enum(["bozza", "valido", "archiviato"]),
  expiryDate: isoDate("Scadenza").nullable(),
  notes: text("Note", 1000),
});
export type DocumentInput = z.infer<typeof documentSchema>;

export const expenseSchema = z.object({
  siteId: req("Cantiere"),
  category: z.enum(["fornitori", "mezzi", "altri"]),
  nature: z.enum(["registrato", "stimato"]),
  description: req("Descrizione").max(200, tooLong("Descrizione", 200)),
  amount: positive("Importo"),
  date: isoDate("Data"),
  supplierId: optionalId,
  documentRef: text("Riferimento documento", 60),
});
export type ExpenseInput = z.infer<typeof expenseSchema>;

export const issueSchema = z.object({
  siteId: req("Cantiere"),
  title: req("Titolo").max(140, tooLong("Titolo", 140)),
  description: text("Descrizione", 2000),
  severity: z.enum(["bassa", "media", "alta"]),
  photoIds: z.array(z.string()).max(6, "Puoi allegare al massimo 6 foto per segnalazione"),
});
export type IssueInput = z.infer<typeof issueSchema>;

/** Restituisce il primo messaggio di errore di uno schema, utile nei servizi. */
export function firstZodError(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Alcuni dati non sono validi: controlla i campi evidenziati.";
}

// ---------------------------------------------------------------------------
// Precisione per unità nei moduli con righe articolo.
// Lo schema base non conosce l'unità del prodotto scelto: il modulo passa `unitOf`.
// Stessa regola e stesso messaggio dei servizi (`assertQuantity`), così l'errore compare sotto il campo.
// ---------------------------------------------------------------------------

export type UnitOf = (productId: string) => Unit | undefined;

function addLinePrecisionIssues<T extends { productId: string }>(
  ctx: z.RefinementCtx,
  lines: T[],
  arrayKey: string,
  quantityKey: keyof T & string,
  unitOf: UnitOf,
  what: string,
) {
  lines.forEach((line, i) => {
    const unit = line.productId ? unitOf(line.productId) : undefined;
    const qty = line[quantityKey];
    if (!unit || typeof qty !== "number") return;
    const error = quantityError(qty, unit, { what });
    if (error) ctx.addIssue({ code: "custom", path: [arrayKey, i, quantityKey], message: error });
  });
}

export const requestFormSchema = (unitOf: UnitOf) =>
  requestSchema.superRefine((v, ctx) => addLinePrecisionIssues(ctx, v.items, "items", "quantityRequested", unitOf, "La quantità"));

export const orderFormSchema = (unitOf: UnitOf) =>
  orderSchema.superRefine((v, ctx) => addLinePrecisionIssues(ctx, v.items, "items", "quantity", unitOf, "La quantità"));

export const reportDraftFormSchema = (unitOf: UnitOf) =>
  reportDraftSchema.superRefine((v, ctx) => addLinePrecisionIssues(ctx, v.materials, "materials", "quantity", unitOf, "La quantità"));
