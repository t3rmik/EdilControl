/**
 * Modello dati di dominio di EDILCONTROL.
 *
 * I tipi rispecchiano le tabelle descritte in `supabase/migrations`. Nella demo
 * vivono in un unico documento JSON (`DemoDatabase`) salvato in localStorage;
 * nella versione reale ogni collezione corrisponde a una tabella PostgreSQL con
 * `organization_id` e policy RLS.
 *
 * Convenzioni:
 * - identificativi UUID (stringhe);
 * - date "giorno" in formato `YYYY-MM-DD`, istanti in ISO 8601;
 * - importi in euro e quantità come `number` (nel DB: `numeric`).
 */

export type ID = string;
export type ISODate = string; // YYYY-MM-DD
export type ISODateTime = string; // ISO 8601

// ---------------------------------------------------------------------------
// Organizzazione, utenti e ruoli
// ---------------------------------------------------------------------------

export type AppRole = "admin" | "capocantiere" | "operaio";

export interface Organization {
  id: ID;
  name: string;
  vatNumber: string; // fittizia
  address: string;
  city: string;
  phone: string;
  email: string;
}

/** Profilo utente simulato. Nella versione reale: `profiles` + `organization_members`. */
export interface DemoUser {
  id: ID;
  fullName: string;
  email: string;
  role: AppRole;
  /** Dipendente collegato (capocantiere / operaio). */
  employeeId: ID | null;
  title: string;
}

// ---------------------------------------------------------------------------
// Personale
// ---------------------------------------------------------------------------

export type EmployeeStatus = "attivo" | "ferie" | "malattia" | "non_attivo";
/** Disponibilità visibile a tutti: ferie e malattia sono entrambe «assente» (migrazione 0011). */
export type EmployeeAvailability = "attivo" | "assente" | "non_attivo";

export interface Employee {
  id: ID;
  firstName: string;
  lastName: string;
  jobTitle: string;
  phone: string;
  email: string;
  /** Cantiere attualmente assegnato (relazione site_workers attiva). */
  siteId: ID | null;
  /**
   * Stato. `null` se non leggibile: in modalità Supabase solo il titolare lo legge (`employee_private()`); gli altri
   * vedono `availability`. Per i controlli usare `availabilityOf` (`@/lib/domain/people`).
   */
  status: EmployeeStatus | null;
  /** Disponibilità calcolata dal server (solo modalità Supabase). */
  availability?: EmployeeAvailability;
  /** Data di assunzione; stringa vuota se non leggibile (solo il titolare la vede). */
  hireDate: ISODate;
  skills: string[];
  /** Costo orario aziendale stimato, usato solo per stime di manodopera. `null` = non visibile per il ruolo. */
  hourlyCost: number | null;
  /** Note riservate al titolare. `null` se non leggibili. */
  notes: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface SiteAssignment {
  id: ID;
  employeeId: ID;
  siteId: ID | null;
  startDate: ISODate;
  endDate: ISODate | null;
  note: string;
  createdBy: ID;
}

// ---------------------------------------------------------------------------
// Cantieri
// ---------------------------------------------------------------------------

export type SiteStatus =
  | "pianificazione"
  | "attivo"
  | "sospeso"
  | "in_ritardo"
  | "completato"
  | "archiviato";

export interface Site {
  id: ID;
  code: string;
  name: string;
  client: string;
  address: string;
  city: string;
  description: string;
  startDate: ISODate;
  expectedEndDate: ISODate;
  /** Budget di costo preventivato (interno). `null` se non leggibile (solo il titolare lo vede). */
  budget: number | null;
  /**
   * Importo contrattuale / ricavo atteso. `null` se non indicato oppure, per chi non è titolare, non leggibile
   * (le pagine economiche sono comunque riservate a `costs.view`).
   */
  contractValue: number | null;
  foremanId: ID | null;
  status: SiteStatus;
  progress: number; // 0-100
  notes: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  deletedAt: ISODateTime | null;
}

export type IssueSeverity = "bassa" | "media" | "alta";
export type IssueStatus = "aperta" | "risolta";

/** Segnalazione / problema aperto in cantiere. */
export interface SiteIssue {
  id: ID;
  siteId: ID;
  title: string;
  description: string;
  severity: IssueSeverity;
  status: IssueStatus;
  reportedBy: ID; // user id
  reportId: ID | null;
  photoIds: ID[];
  createdAt: ISODateTime;
  resolvedAt: ISODateTime | null;
  resolvedBy: ID | null;
  resolutionNote: string;
}

// ---------------------------------------------------------------------------
// Attività / lavorazioni
// ---------------------------------------------------------------------------

export type ActivityStatus = "da_iniziare" | "in_corso" | "bloccata" | "completata";
export type Priority = "bassa" | "media" | "alta" | "urgente";

export interface Activity {
  id: ID;
  siteId: ID;
  title: string;
  category: string;
  description: string;
  assigneeId: ID | null; // employee id
  startDate: ISODate;
  dueDate: ISODate;
  status: ActivityStatus;
  priority: Priority;
  progress: number;
  plannedHours: number;
  actualHours: number;
  notes: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Rapportini giornalieri
// ---------------------------------------------------------------------------

export type ReportStatus = "bozza" | "inviato" | "da_revisionare" | "approvato" | "respinto";
export type Weather = "sereno" | "nuvoloso" | "pioggia" | "neve" | "vento" | "nebbia";

export interface ReportWorker {
  employeeId: ID;
  hours: number;
}

export interface ReportWorkLine {
  id: ID;
  description: string;
  activityId: ID | null;
  quantity: number | null;
  unit: string;
}

/**
 * Materiale utilizzato nel rapportino.
 * - `magazzino`: prelievo dal magazzino → all'invio genera uno "Scarico per cantiere".
 * - `cantiere`: materiale già consegnato al cantiere → solo registrazione, nessun movimento.
 */
/**
 * Origine del materiale di una riga del rapportino:
 * - `affidato`: dal furgone, dalla squadra o dal magazzino del cantiere (l'unico prelievo ammesso, migrazione 0017);
 * - `cantiere`: materiale già in cantiere, nessun movimento;
 * - `magazzino`: prelievo diretto da un magazzino fisso. Solo righe storiche: una bozza che la contiene si salva,
 *   ma l'invio la rifiuta («sostituisci con materiale affidato»).
 */
export type ReportMaterialSource = "affidato" | "magazzino" | "cantiere";

export interface ReportMaterialLine {
  id: ID;
  productId: ID;
  quantity: number;
  source: ReportMaterialSource;
  warehouseId: ID | null;
  /** Movimento generato all'invio (garantisce l'idempotenza). */
  movementId: ID | null;
  /**
   * Chi ha usato il materiale (riga `affidato`): tra i presenti del rapportino o il suo autore. Diverso da chi
   * registra il movimento. `null` per le righe precedenti alla migrazione 0017 e per quelle `cantiere`.
   */
  employeeId?: ID | null;
}

export interface ReportIncident {
  occurred: boolean;
  description: string;
}

export interface DailyReport {
  id: ID;
  number: string;
  siteId: ID;
  date: ISODate;
  authorId: ID; // user id
  weather: Weather;
  temperature: number | null;
  workers: ReportWorker[];
  works: ReportWorkLine[];
  materials: ReportMaterialLine[];
  problems: string;
  delays: string;
  /** Riservato: visibile solo a titolare e autore. */
  incident: ReportIncident;
  notes: string;
  photoIds: ID[];
  /**
   * Registrazioni degli operai (confermate) usate per compilare il rapportino.
   * Il riferimento impedisce di importare due volte la stessa registrazione.
   */
  workEntryIds?: ID[];
  status: ReportStatus;
  rejectionReason: string;
  submittedAt: ISODateTime | null;
  reviewedAt: ISODateTime | null;
  reviewedBy: ID | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Lavori registrati dagli operai
// ---------------------------------------------------------------------------

/**
 * Stato di verifica di una registrazione dell'operaio.
 * - `da_verificare`: inviata, in attesa del capocantiere;
 * - `verificato`: confermata (può essere usata nel rapportino);
 * - `da_correggere`: il capocantiere ha chiesto una correzione all'operaio.
 */
export type WorkEntryStatus = "da_verificare" | "verificato" | "da_correggere";

export type WorkEntryReviewAction = "inviata" | "vista" | "confermata" | "correzione_richiesta" | "corretta" | "usata_nel_rapportino" | "scollegata_dal_rapportino";

export interface WorkEntryReview {
  at: ISODateTime;
  userId: ID;
  action: WorkEntryReviewAction;
  note: string;
  /** 0018: numero dell'evento nel lavoro (1, 2, …), come work_entry_events.seq. Assente per «vista». */
  seq?: number;
  /** 0018: chiave univoca dell'evento (lav:, lavmod:, lavrev:, link:, unlink:). */
  key?: string;
  /** 0018: contenuto dell'evento, per riconoscere un reinvio identico. */
  hash?: string;
  /** 0018: campi cambiati (prima/dopo) dagli eventi del server; per lo storico del titolare. */
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

export interface WorkEntryMaterial {
  id: ID;
  productId: ID;
  quantity: number;
}

/**
 * Lavoro registrato dall'operaio ("Registra lavoro").
 * È una dichiarazione da verificare: NON genera movimenti di magazzino né ore contabilizzate.
 * Consumi e ore diventano ufficiali solo tramite il rapportino giornaliero.
 */
export interface WorkEntry {
  id: ID;
  number: string;
  siteId: ID;
  activityId: ID;
  /** Dipendente che ha svolto il lavoro. */
  employeeId: ID;
  /** Utente che ha inviato la registrazione. */
  authorId: ID;
  date: ISODate;
  description: string;
  hours: number;
  progressBefore: number;
  progressAfter: number;
  materials: WorkEntryMaterial[];
  /** Magazzino da cui l'operaio dichiara di aver preso il materiale. */
  warehouseId: ID | null;
  photoIds: ID[];
  /** Note, problemi o imprevisti. */
  notes: string;
  status: WorkEntryStatus;
  /** Motivo dell'ultima richiesta di correzione. */
  correctionReason: string;
  /** Prima apertura da parte di chi verifica ("In verifica" per l'operaio). */
  viewedAt: ISODateTime | null;
  viewedBy: ID | null;
  reviewedAt: ISODateTime | null;
  reviewedBy: ID | null;
  /** Rapportino in cui la registrazione è stata usata (al massimo uno). */
  reportId: ID | null;
  reviews: WorkEntryReview[];
  /** Chiave dell'invio: un secondo invio con la stessa chiave non registra nulla. */
  operationKey: string;
  /** 0018: contenuto normalizzato della registrazione (stessa chiave con contenuto diverso = errore). */
  contentHash?: string;
  /** 0018: ultimo numero di evento (work_entries.event_seq). */
  eventSeq?: number;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type PhotoStorage = "indexeddb" | "placeholder";

/** Metadati foto. Il file binario è in IndexedDB (demo) o Supabase Storage (reale). */
export interface PhotoRecord {
  id: ID;
  siteId: ID;
  reportId: ID | null;
  issueId: ID | null;
  caption: string;
  fileName: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  storage: PhotoStorage;
  uploadedBy: ID;
  takenAt: ISODateTime;
  createdAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Magazzino
// ---------------------------------------------------------------------------

export type ProductCategory =
  | "cementi_leganti"
  | "laterizi"
  | "materiali_edili"
  | "ferramenta"
  | "impiantistica"
  | "elettrico"
  | "idraulica"
  | "pitture"
  | "attrezzature"
  | "dpi"
  | "varie";

export type Unit =
  | "pz"
  | "sacchi"
  | "kg"
  | "t"
  | "l"
  | "m"
  | "m2"
  | "m3"
  | "conf";

/**
 * Tipo di magazzino (dalla versione 3 dello schema demo).
 * - permanenti: `principale`, `deposito` (ricevono carichi, acquisti e resi);
 * - temporanei: `furgone`, `squadra`, `cantiere` (ricevono materiale solo per affidamento
 *   e lo restituiscono con un rientro; hanno sempre un responsabile).
 */
export type WarehouseKind = "principale" | "deposito" | "furgone" | "squadra" | "cantiere";

export interface Warehouse {
  id: ID;
  name: string;
  code: string;
  address: string;
  /** Compatibilità con lo schema SQL e le viste esistenti: vero solo per il tipo `principale`. */
  isMain: boolean;
  kind: WarehouseKind;
  /** Falso dopo la chiusura (possibile solo a giacenza zero). */
  active: boolean;
  closedAt: ISODateTime | null;
  createdAt: ISODateTime;
  /** Dipendente responsabile: obbligatorio per i magazzini temporanei. */
  responsibleEmployeeId: ID | null;
  /** Targa, solo per i furgoni: maiuscolo e senza spazi. */
  plate: string | null;
  /** Cantiere servito: obbligatorio per il tipo `cantiere` (un solo magazzino aperto per cantiere). */
  siteId: ID | null;
  /** Mezzo collegato in Mezzi e attrezzature (categoria veicoli), facoltativo. */
  equipmentId: ID | null;
}

/**
 * Cambio di nome o indirizzo di un magazzino fisso (0019, registro immutabile `warehouse_renames`).
 * Serve a mostrare sui documenti il nome in vigore alla data dell'operazione.
 */
export interface WarehouseRename {
  id: ID;
  warehouseId: ID;
  oldName: string;
  oldAddress: string;
  newName: string;
  newAddress: string;
  changedAt: ISODateTime;
}

/**
 * Ubicazione fisica dentro un magazzino (es. «Scaffale A» → «A1»). Al massimo due livelli:
 * una sotto-ubicazione ha come padre un'ubicazione di primo livello dello stesso magazzino.
 * Il nome è unico tra le ubicazioni con lo stesso padre (senza distinzione tra maiuscole e minuscole).
 */
export interface WarehouseLocation {
  id: ID;
  warehouseId: ID;
  parentId: ID | null;
  name: string;
  active: boolean;
  createdAt: ISODateTime;
}

/**
 * Dove si trova un articolo in un magazzino: al massimo una riga per coppia (prodotto, magazzino).
 * Non è una giacenza: la giacenza resta per magazzino ed è calcolata dai movimenti.
 */
export interface ProductLocation {
  productId: ID;
  warehouseId: ID;
  locationId: ID;
}

/**
 * Categoria (parentId null) o sottocategoria degli articoli: due livelli, come nell'anagrafica dell'ERP.
 * Il nome si conserva com'è scritto (es. «PASSANTI a SIGILLO»); unico allo stesso livello senza distinguere
 * maiuscole e minuscole.
 */
export interface ProductCategoryNode {
  id: ID;
  parentId: ID | null;
  name: string;
  active: boolean;
  createdAt: ISODateTime;
}

/** Prodotto a catalogo. La giacenza NON è memorizzata: si deriva dai movimenti. */
export interface Product {
  id: ID;
  sku: string;
  name: string;
  /** Classificazione storica a codici fissi (dato precedente: non più modificabile dall'interfaccia). */
  category: ProductCategory;
  /** Categoria principale (`ProductCategoryNode` senza genitore). */
  categoryId: ID | null;
  /** Sottocategoria, figlia di `categoryId`. */
  subcategoryId: ID | null;
  description: string;
  unit: Unit;
  minStock: number;
  /** `null` = non visibile per il ruolo (in modalità Supabase solo il titolare legge i costi). */
  unitCost: number | null;
  supplierId: ID | null;
  /** Testo libero storico («Nota ubicazione (vecchia)»). Le ubicazioni vere sono in `ProductLocation`. */
  location: string;
  active: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type MovementType =
  | "carico_iniziale"
  | "acquisto"
  | "scarico_cantiere"
  | "reso_cantiere"
  | "trasferimento"
  | "rettifica"
  | "reso_fornitore"
  /** Da un magazzino permanente a uno temporaneo (furgone, squadra, cantiere). */
  | "affidamento"
  /** Da un magazzino temporaneo a uno permanente. */
  | "rientro";

export type MovementSourceType =
  | "seed"
  | "manuale"
  | "rapportino"
  | "consumo"
  | "richiesta"
  | "ordine"
  /** Riga di un'operazione di magazzino (`StockOperation`). */
  | "operazione";

/**
 * Movimento di magazzino. La quantità è sempre positiva: il segno è dato da
 * `fromWarehouseId` (uscita) e `toWarehouseId` (entrata).
 */
export interface StockMovement {
  id: ID;
  productId: ID;
  quantity: number;
  type: MovementType;
  occurredAt: ISODateTime;
  userId: ID;
  fromWarehouseId: ID | null;
  toWarehouseId: ID | null;
  siteId: ID | null;
  supplierId: ID | null;
  reason: string;
  documentRef: string;
  /** `null` = non visibile per il ruolo (in modalità Supabase solo il titolare legge i costi). */
  unitCost: number | null;
  sourceType: MovementSourceType;
  sourceId: ID | null;
  /** Chiave di idempotenza: due operazioni con la stessa chiave non vengono applicate due volte. */
  operationKey: string;
  /**
   * Operazione di magazzino di cui il movimento è una riga. Assente nei movimenti registrati
   * prima della versione 3 (la migrazione non modifica i movimenti): leggilo come `null`.
   */
  operationId?: ID | null;
  /** Dipendente a cui il materiale è affidato o che lo ha usato. Assente prima della versione 3. */
  employeeId?: ID | null;
  createdAt: ISODateTime;
}

/**
 * Tipo di operazione di magazzino e movimento che genera (non esiste una «uscita» generica):
 * carico → carico_iniziale · acquisto → acquisto · trasferimento → trasferimento ·
 * affidamento → affidamento · rientro → rientro · consumo → scarico_cantiere ·
 * rettifica → rettifica · reso_fornitore → reso_fornitore · reso_cantiere → reso_cantiere.
 */
export type StockOperationKind =
  | "carico"
  | "acquisto"
  | "trasferimento"
  | "affidamento"
  | "rientro"
  | "consumo"
  | "rettifica"
  | "reso_fornitore"
  | "reso_cantiere";

/**
 * Testata di un'operazione di magazzino con più righe. Ogni riga è un `StockMovement` con
 * `operationId` = id dell'operazione: l'operazione si registra tutta o per niente.
 */
export interface StockOperation {
  id: ID;
  /** Numero progressivo per anno: MOV-2026-001. */
  number: string;
  kind: StockOperationKind;
  fromWarehouseId: ID | null;
  toWarehouseId: ID | null;
  siteId: ID | null;
  supplierId: ID | null;
  /** A chi è affidato il materiale (affidamento) o chi lo ha usato (consumo). */
  employeeId: ID | null;
  /** Targa del furgone coinvolto al momento dell'operazione. */
  plateSnapshot: string | null;
  note: string;
  /** Motivo (obbligatorio per la rettifica). */
  reason: string;
  documentRef: string;
  userId: ID;
  /** Chiave di idempotenza dell'operazione; le righe usano chiavi derivate da questa. */
  operationKey: string;
  occurredAt: ISODateTime;
  createdAt: ISODateTime;
  /** Conta di fine giornata da cui nasce la rettifica (null per le altre operazioni). */
  countId: ID | null;
  /** Motivo strutturato della rettifica da conta. */
  adjustmentReason: AdjustmentReason | null;
}

/** Motivo di una differenza di conta: in calo ammanco, rotto, smarrito; in aumento eccedenza. */
export type AdjustmentReason = "ammanco" | "rotto" | "smarrito" | "eccedenza";

export interface StockCountLine {
  productId: ID;
  /** Giacenza vista all'inizio della conta. */
  expected: number;
  counted: number;
  /** Solo se counted ≠ expected. */
  reason: AdjustmentReason | null;
}

/**
 * Conta di fine giornata di un magazzino temporaneo (registro immutabile). Le differenze diventano rettifiche
 * (una per motivo) collegate con `StockOperation.countId`; una conta senza differenze resta solo qui.
 */
export interface StockCount {
  id: ID;
  /** CONTA-2026-001 */
  number: string;
  warehouseId: ID;
  /** Responsabile del magazzino al momento della conta. */
  employeeId: ID | null;
  userId: ID;
  countKey: string;
  lines: StockCountLine[];
  occurredAt: ISODateTime;
  createdAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Richieste materiali
// ---------------------------------------------------------------------------

export type RequestStatus =
  | "in_attesa"
  | "approvata"
  | "rifiutata"
  | "in_ordine"
  | "parzialmente_consegnata"
  | "consegnata"
  | "annullata"
  /** Solo modello demo locale: residuo chiuso senza consegna completa (lo schema SQL non lo prevede ancora). */
  | "chiusa";

export interface MaterialRequestItem {
  id: ID;
  productId: ID;
  quantityRequested: number;
  quantityApproved: number | null;
  quantityDelivered: number;
  note: string;
  /** Quantità approvata che non verrà più consegnata perché il residuo è stato chiuso. Solo modello demo locale. */
  quantityClosed?: number;
}

/**
 * Chiusura esplicita del residuo di righe parzialmente consegnate o ricevute.
 * Non muove materiale: registra chi ha chiuso, quando, perché e quanto è stato chiuso per riga.
 * Solo modello demo locale (lo schema SQL non lo prevede ancora).
 */
export interface ResidualClosure {
  /** Chiave dell'operazione: un secondo invio con la stessa chiave non chiude nulla di nuovo. */
  id: ID;
  date: ISODateTime;
  userId: ID;
  reason: string;
  lines: { itemId: ID; quantity: number }[];
}

export interface RequestDelivery {
  id: ID;
  date: ISODateTime;
  warehouseId: ID;
  userId: ID;
  note: string;
  lines: { itemId: ID; quantity: number; movementId: ID }[];
}

export interface RequestEvent {
  at: ISODateTime;
  userId: ID;
  label: string;
}

export interface MaterialRequest {
  id: ID;
  number: string;
  siteId: ID;
  requesterId: ID; // user id
  requestDate: ISODate;
  neededBy: ISODate;
  priority: Priority;
  status: RequestStatus;
  items: MaterialRequestItem[];
  notes: string;
  rejectionReason: string;
  purchaseOrderId: ID | null;
  deliveries: RequestDelivery[];
  /** Residui chiusi senza consegna. Solo modello demo locale. */
  closures?: ResidualClosure[];
  history: RequestEvent[];
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Fornitori e ordini
// ---------------------------------------------------------------------------

export interface Supplier {
  id: ID;
  name: string;
  contactName: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  vatNumber: string; // fittizia
  categories: ProductCategory[];
  notes: string;
  active: boolean;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type OrderStatus =
  | "bozza"
  | "inviato"
  | "confermato"
  | "parzialmente_consegnato"
  | "consegnato"
  | "annullato"
  /** Solo modello demo locale: residuo chiuso senza ricevimento completo (lo schema SQL non lo prevede ancora). */
  | "chiuso";

export interface PurchaseOrderItem {
  id: ID;
  productId: ID;
  quantity: number;
  unitPrice: number;
  quantityReceived: number;
  /** Quantità ordinata che non verrà più ricevuta perché il residuo è stato chiuso. Solo modello demo locale. */
  quantityClosed?: number;
}

export interface OrderDelivery {
  id: ID;
  date: ISODateTime;
  ddtNumber: string;
  warehouseId: ID;
  userId: ID;
  note: string;
  lines: { itemId: ID; quantity: number; movementId: ID }[];
}

export interface PurchaseOrder {
  id: ID;
  number: string;
  supplierId: ID;
  siteId: ID | null;
  requestId: ID | null;
  orderDate: ISODate;
  expectedDate: ISODate;
  status: OrderStatus;
  items: PurchaseOrderItem[];
  notes: string;
  deliveries: OrderDelivery[];
  /** Residui chiusi senza ricevimento. Solo modello demo locale. */
  closures?: ResidualClosure[];
  history: RequestEvent[];
  createdBy: ID;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Mezzi e attrezzature
// ---------------------------------------------------------------------------

export type EquipmentStatus = "disponibile" | "in_uso" | "manutenzione" | "fuori_servizio";
export type EquipmentCategory =
  | "mezzi_movimento_terra"
  | "veicoli"
  | "sollevamento"
  | "opere_provvisionali"
  | "macchinari"
  | "utensili";

export interface Equipment {
  id: ID;
  code: string;
  name: string;
  category: EquipmentCategory;
  status: EquipmentStatus;
  siteId: ID | null;
  responsibleId: ID | null; // employee id
  purchaseDate: ISODate;
  nextMaintenance: ISODate | null;
  /** Costo giornaliero indicativo. `null` se non leggibile (solo il titolare lo vede). */
  dailyCost: number | null;
  notes: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface EquipmentAssignment {
  id: ID;
  equipmentId: ID;
  siteId: ID | null;
  responsibleId: ID | null;
  startDate: ISODate;
  endDate: ISODate | null;
  note: string;
  createdBy: ID;
}

// ---------------------------------------------------------------------------
// Documenti
// ---------------------------------------------------------------------------

export type DocumentCategory =
  | "contratti"
  | "preventivi"
  | "ordini"
  | "ddt"
  | "rapportini"
  | "fotografie"
  | "tecnici"
  | "sicurezza"
  | "altro";

export type DocumentStatus = "bozza" | "valido" | "archiviato";
export type DocumentStorage = "demo" | "indexeddb";

export interface DocumentRecord {
  id: ID;
  name: string;
  category: DocumentCategory;
  siteId: ID | null;
  date: ISODate;
  authorId: ID; // user id
  status: DocumentStatus;
  expiryDate: ISODate | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  storage: DocumentStorage;
  notes: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  deletedAt: ISODateTime | null;
}

// ---------------------------------------------------------------------------
// Costi
// ---------------------------------------------------------------------------

export type ExpenseCategory = "fornitori" | "mezzi" | "altri";
/** `registrato`: costo con documento; `stimato`: stima interna non ancora documentata. */
export type ExpenseNature = "registrato" | "stimato";

export interface Expense {
  id: ID;
  siteId: ID;
  category: ExpenseCategory;
  nature: ExpenseNature;
  description: string;
  amount: number;
  date: ISODate;
  supplierId: ID | null;
  documentRef: string;
  createdBy: ID;
  createdAt: ISODateTime;
}

// ---------------------------------------------------------------------------
// Notifiche e audit
// ---------------------------------------------------------------------------

export type NotificationType =
  | "nuovo_rapportino"
  | "rapportino_esito"
  | "richiesta_materiali"
  | "richiesta_approvata"
  | "richiesta_rifiutata"
  | "scorta_bassa"
  | "attivita_ritardo"
  | "consegna_prevista"
  | "documento_scadenza"
  | "segnalazione"
  | "lavoro_registrato";

export interface AppNotification {
  id: ID;
  type: NotificationType;
  title: string;
  message: string;
  href: string;
  createdAt: ISODateTime;
  readBy: ID[]; // user ids
  /** Ruoli destinatari. */
  audience: AppRole[];
  siteId: ID | null;
  /** Evita duplicati per gli avvisi generati automaticamente. */
  dedupeKey: string | null;
}

export interface AuditLog {
  id: ID;
  at: ISODateTime;
  userId: ID;
  action: string;
  entityType: string;
  entityId: ID;
  summary: string;
}

// ---------------------------------------------------------------------------
// Database demo
// ---------------------------------------------------------------------------

export interface DemoDatabase {
  schemaVersion: number;
  seededAt: ISODateTime;
  organization: Organization;
  users: DemoUser[];
  employees: Employee[];
  siteAssignments: SiteAssignment[];
  sites: Site[];
  issues: SiteIssue[];
  activities: Activity[];
  dailyReports: DailyReport[];
  /** Lavori registrati dagli operai (dalla versione 2 dello schema demo). */
  workEntries: WorkEntry[];
  photos: PhotoRecord[];
  warehouses: Warehouse[];
  /** Storico dei nomi dei magazzini (dalla versione 6). */
  warehouseRenames: WarehouseRename[];
  /** Ubicazioni dei magazzini (dalla versione 3). */
  locations: WarehouseLocation[];
  /** Ubicazione di ogni articolo per magazzino (dalla versione 3). */
  productLocations: ProductLocation[];
  products: Product[];
  /** Categorie e sottocategorie degli articoli (dalla versione 4). */
  productCategories: ProductCategoryNode[];
  movements: StockMovement[];
  /** Testate delle operazioni di magazzino (dalla versione 3). */
  stockOperations: StockOperation[];
  stockCounts: StockCount[];
  materialRequests: MaterialRequest[];
  suppliers: Supplier[];
  purchaseOrders: PurchaseOrder[];
  equipment: Equipment[];
  equipmentAssignments: EquipmentAssignment[];
  documents: DocumentRecord[];
  expenses: Expense[];
  notifications: AppNotification[];
  auditLogs: AuditLog[];
  /** Contatori per la numerazione progressiva dei documenti. */
  counters: Record<string, number>;
  /**
   * Giacenze calcolate dal server (`stock_levels()`), per i magazzini visibili all'utente. Presenti solo in
   * modalità Supabase: quando ci sono, le giacenze si leggono da qui e non si ricalcolano dai movimenti ricevuti
   * (che per chi non è titolare sono solo una parte).
   */
  stockLevels?: StockLevel[];
  /**
   * Elenco dei nomi dell'organizzazione (`people_directory()`), solo in modalità Supabase. Chi non è titolare legge
   * solo il proprio profilo: i nomi di colleghi, autori e responsabili arrivano da qui (`userName`, `employeeName`).
   * Assente nella demo locale.
   */
  people?: PersonRef[];
  /**
   * Regolarizzazioni dei resi del rapportino verso un magazzino diverso dall'origine chiusa (pacchetto 7, solo
   * titolare). Registro immutabile; nella demo serve all'idempotenza. Assente nei dati precedenti e in modalità
   * Supabase (la tabella non si legge dalle API).
   */
  reportReturnRegularizations?: ReportReturnRegularization[];
}

/** Reso di una riga del rapportino registrato dal titolare perché il magazzino d'origine è chiuso. */
export interface ReportReturnRegularization {
  operationKey: string;
  reportId: ID;
  lineId: ID;
  movementId: ID;
  fromWarehouseId: ID;
  toWarehouseId: ID;
  quantity: number;
  reason: string;
  userId: ID;
  createdAt: ISODateTime;
}

/** Nome visibile di una persona: niente email, telefono, costi, stato o note. */
export interface PersonRef {
  /** Profilo (account); `null` per i dipendenti senza account. */
  profileId: ID | null;
  employeeId: ID | null;
  displayName: string;
  /** Ruolo del profilo; `null` per i dipendenti senza account. */
  role: AppRole | null;
}

export interface StockLevel {
  productId: ID;
  warehouseId: ID;
  quantity: number;
}

export type CollectionKey = {
  [K in keyof DemoDatabase]: DemoDatabase[K] extends unknown[] ? K : never;
}[keyof DemoDatabase];
