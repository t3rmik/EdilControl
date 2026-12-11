import type {
  ActivityStatus,
  AdjustmentReason,
  WorkEntryReviewAction,
  WorkEntryStatus,
  AppRole,
  DocumentCategory,
  DocumentStatus,
  EmployeeAvailability,
  EmployeeStatus,
  EquipmentCategory,
  EquipmentStatus,
  ExpenseCategory,
  ExpenseNature,
  IssueSeverity,
  IssueStatus,
  MovementType,
  NotificationType,
  OrderStatus,
  Priority,
  ProductCategory,
  ReportMaterialSource,
  ReportStatus,
  RequestStatus,
  SiteStatus,
  StockOperationKind,
  Unit,
  WarehouseKind,
  Weather,
} from "@/types/domain";

/** Tono visivo usato da badge e indicatori. */
export type Tone = "neutral" | "info" | "success" | "warning" | "danger" | "amber" | "navy";

export interface LabelDef {
  label: string;
  tone: Tone;
}

export const ROLE_LABELS: Record<AppRole, string> = {
  admin: "Titolare",
  capocantiere: "Capocantiere",
  operaio: "Operaio",
};

export const SITE_STATUS: Record<SiteStatus, LabelDef> = {
  pianificazione: { label: "Pianificazione", tone: "info" },
  attivo: { label: "Attivo", tone: "success" },
  sospeso: { label: "Sospeso", tone: "neutral" },
  in_ritardo: { label: "In ritardo", tone: "danger" },
  completato: { label: "Completato", tone: "navy" },
  archiviato: { label: "Archiviato", tone: "neutral" },
};

export const ACTIVITY_STATUS: Record<ActivityStatus, LabelDef> = {
  da_iniziare: { label: "Da iniziare", tone: "neutral" },
  in_corso: { label: "In corso", tone: "info" },
  bloccata: { label: "Bloccata", tone: "danger" },
  completata: { label: "Completata", tone: "success" },
};

export const PRIORITY: Record<Priority, LabelDef> = {
  bassa: { label: "Bassa", tone: "neutral" },
  media: { label: "Media", tone: "info" },
  alta: { label: "Alta", tone: "warning" },
  urgente: { label: "Urgente", tone: "danger" },
};

export const REPORT_STATUS: Record<ReportStatus, LabelDef> = {
  bozza: { label: "Bozza", tone: "neutral" },
  inviato: { label: "Inviato", tone: "info" },
  da_revisionare: { label: "In revisione", tone: "amber" },
  approvato: { label: "Approvato", tone: "success" },
  respinto: { label: "Respinto", tone: "danger" },
};

export const WEATHER: Record<Weather, string> = {
  sereno: "Sereno",
  nuvoloso: "Nuvoloso",
  pioggia: "Pioggia",
  neve: "Neve",
  vento: "Vento forte",
  nebbia: "Nebbia",
};

export const MATERIAL_SOURCE: Record<ReportMaterialSource, string> = {
  affidato: "Materiale affidato",
  magazzino: "Dal magazzino fisso (non più ammesso)",
  cantiere: "Già presente in cantiere",
};

export const REQUEST_STATUS: Record<RequestStatus, LabelDef> = {
  in_attesa: { label: "In attesa", tone: "amber" },
  approvata: { label: "Approvata", tone: "info" },
  rifiutata: { label: "Rifiutata", tone: "danger" },
  in_ordine: { label: "In ordine", tone: "navy" },
  parzialmente_consegnata: { label: "Consegna parziale", tone: "warning" },
  consegnata: { label: "Consegnata", tone: "success" },
  annullata: { label: "Annullata", tone: "neutral" },
  chiusa: { label: "Chiusa", tone: "neutral" },
};

export const ORDER_STATUS: Record<OrderStatus, LabelDef> = {
  bozza: { label: "Bozza", tone: "neutral" },
  inviato: { label: "Inviato", tone: "info" },
  confermato: { label: "Confermato", tone: "navy" },
  parzialmente_consegnato: { label: "Consegna parziale", tone: "warning" },
  consegnato: { label: "Consegnato", tone: "success" },
  annullato: { label: "Annullato", tone: "neutral" },
  chiuso: { label: "Chiuso", tone: "neutral" },
};

export const MOVEMENT_TYPE: Record<MovementType, LabelDef & { short: string }> = {
  carico_iniziale: { label: "Carico iniziale", short: "Carico iniziale", tone: "navy" },
  acquisto: { label: "Acquisto", short: "Acquisto", tone: "success" },
  scarico_cantiere: { label: "Scarico per cantiere", short: "Scarico", tone: "amber" },
  reso_cantiere: { label: "Reso da cantiere", short: "Reso da cantiere", tone: "info" },
  trasferimento: { label: "Trasferimento", short: "Trasferimento", tone: "neutral" },
  rettifica: { label: "Rettifica inventario", short: "Rettifica", tone: "warning" },
  reso_fornitore: { label: "Reso a fornitore", short: "Reso a fornitore", tone: "danger" },
  affidamento: { label: "Affidamento", short: "Affidamento", tone: "info" },
  rientro: { label: "Rientro in magazzino", short: "Rientro", tone: "navy" },
};

/** Tipi di magazzino. I permanenti ricevono carichi e acquisti; i temporanei solo materiale affidato. */
export const WAREHOUSE_KIND: Record<WarehouseKind, LabelDef & { permanent: boolean; hint: string }> = {
  principale: { label: "Magazzino principale", tone: "navy", permanent: true, hint: "Sede principale della merce" },
  deposito: { label: "Deposito", tone: "neutral", permanent: true, hint: "Altro magazzino fisso dell'impresa" },
  furgone: { label: "Furgone", tone: "info", permanent: false, hint: "Materiale caricato su un mezzo, con targa e responsabile" },
  squadra: { label: "Squadra", tone: "info", permanent: false, hint: "Materiale affidato a una squadra e al suo responsabile" },
  cantiere: { label: "Magazzino di cantiere", tone: "amber", permanent: false, hint: "Materiale tenuto in un cantiere, uno solo aperto per cantiere" },
};

/** Motivi della differenza di conta: i primi tre per i cali, «eccedenza» per gli aumenti. */
export const ADJUSTMENT_REASON: Record<AdjustmentReason, LabelDef & { direction: "diminuzione" | "aumento"; hint: string }> = {
  ammanco: { label: "Ammanco", tone: "danger", direction: "diminuzione", hint: "Ne mancano senza una causa nota" },
  rotto: { label: "Rotto", tone: "amber", direction: "diminuzione", hint: "Danneggiato, non più utilizzabile" },
  smarrito: { label: "Smarrito", tone: "amber", direction: "diminuzione", hint: "Perso in cantiere o durante il trasporto" },
  eccedenza: { label: "Eccedenza", tone: "info", direction: "aumento", hint: "Ce ne sono più del previsto" },
};

/** Etichetta dei magazzini chiusi (attivi = nessuna etichetta). */
export const WAREHOUSE_CLOSED: LabelDef = { label: "Chiuso", tone: "neutral" };

/** Tipi di operazione di magazzino e movimento generato da ogni riga. */
export const STOCK_OPERATION_KIND: Record<StockOperationKind, LabelDef & { movement: MovementType; hint: string }> = {
  carico: { label: "Carico cliente", tone: "navy", movement: "carico_iniziale", hint: "Entrata di merce in un magazzino fisso (inventario di apertura, merce ritrovata)" },
  acquisto: { label: "Acquisto", tone: "success", movement: "acquisto", hint: "Merce comprata da un fornitore ed entrata in un magazzino fisso" },
  trasferimento: { label: "Trasferimento", tone: "neutral", movement: "trasferimento", hint: "Da un magazzino fisso a un altro" },
  affidamento: { label: "Affidamento", tone: "info", movement: "affidamento", hint: "Da un magazzino fisso a un furgone, una squadra o un magazzino di cantiere" },
  rientro: { label: "Rientro", tone: "navy", movement: "rientro", hint: "Materiale non usato che torna da furgone, squadra o cantiere a un magazzino fisso" },
  consumo: { label: "Consumo in cantiere", tone: "amber", movement: "scarico_cantiere", hint: "Materiale usato in un cantiere, preso da furgone, squadra o magazzino di cantiere" },
  rettifica: { label: "Rettifica inventario", tone: "warning", movement: "rettifica", hint: "Correzione dopo una conta, con il motivo" },
  reso_fornitore: { label: "Reso a fornitore", tone: "danger", movement: "reso_fornitore", hint: "Merce restituita al fornitore da un magazzino fisso" },
  reso_cantiere: { label: "Reso da cantiere", tone: "info", movement: "reso_cantiere", hint: "Materiale consegnato a un cantiere che rientra in un magazzino fisso" },
};

/**
 * Riferimento documento con cui l'inventario iniziale registra la sua operazione di tipo `carico`
 * (`import_initial_inventory`, migrazione 0015, e `importInitialInventory` in demo).
 */
export const INITIAL_INVENTORY_REF = "Inventario iniziale";

/**
 * Nome di un'operazione registrata, per tutte le schermate. Il tipo `carico` copre due cose diverse:
 * l'inventario iniziale (scorta di apertura) e il carico di merce del cliente; solo il secondo è «Carico cliente».
 * Le chiavi, l'SQL e il movimento (`carico_iniziale`) non cambiano.
 */
export function operationLabel(op: { kind: StockOperationKind; documentRef?: string | null }): string {
  if (op.kind === "carico" && op.documentRef === INITIAL_INVENTORY_REF) return INITIAL_INVENTORY_REF;
  return STOCK_OPERATION_KIND[op.kind].label;
}

/**
 * Testi dei campi DDT: nel carico la merce arriva dal cliente (DDT del cliente), nell'acquisto dal fornitore.
 * Solo testi: chiavi, payload e SQL restano quelli di sempre (`ddtNumber`, `ddtDate`, `document_ref`).
 */
export function ddtLabels(kind: StockOperationKind | null | undefined): { number: string; date: string } {
  return kind === "carico" ? { number: "Numero DDT del cliente", date: "Data DDT del cliente" } : { number: "Numero DDT del fornitore", date: "Data DDT" };
}

/** Etichetta del vecchio campo di testo libero `Product.location`, sostituito dalle ubicazioni dei magazzini. */
export const PRODUCT_LEGACY_LOCATION_LABEL = "Nota ubicazione (vecchia)";

export const PRODUCT_CATEGORY: Record<ProductCategory, string> = {
  cementi_leganti: "Cementi e leganti",
  laterizi: "Laterizi",
  materiali_edili: "Materiali edili",
  ferramenta: "Ferramenta",
  impiantistica: "Impiantistica",
  elettrico: "Elettrico",
  idraulica: "Idraulica",
  pitture: "Pitture",
  attrezzature: "Attrezzature",
  dpi: "DPI",
  varie: "Varie",
};

export const UNIT: Record<Unit, { label: string; short: string; decimals: number }> = {
  pz: { label: "Pezzi", short: "pz", decimals: 0 },
  sacchi: { label: "Sacchi", short: "sacchi", decimals: 0 },
  kg: { label: "Chilogrammi", short: "kg", decimals: 2 },
  t: { label: "Tonnellate", short: "t", decimals: 2 },
  l: { label: "Litri", short: "l", decimals: 1 },
  m: { label: "Metri", short: "m", decimals: 1 },
  m2: { label: "Metri quadrati", short: "m²", decimals: 2 },
  m3: { label: "Metri cubi", short: "m³", decimals: 2 },
  conf: { label: "Confezioni", short: "conf.", decimals: 0 },
};

export const EMPLOYEE_STATUS: Record<EmployeeStatus, LabelDef> = {
  attivo: { label: "Attivo", tone: "success" },
  ferie: { label: "In ferie", tone: "info" },
  malattia: { label: "Assente", tone: "warning" },
  non_attivo: { label: "Non attivo", tone: "neutral" },
};

/** Disponibilità (chi non è titolare non vede lo stato: ferie e malattia sono «Assente»). */
export const EMPLOYEE_AVAILABILITY: Record<EmployeeAvailability, LabelDef> = {
  attivo: { label: "Attivo", tone: "success" },
  assente: { label: "Assente", tone: "warning" },
  non_attivo: { label: "Non attivo", tone: "neutral" },
};

export const EQUIPMENT_STATUS: Record<EquipmentStatus, LabelDef> = {
  disponibile: { label: "Disponibile", tone: "success" },
  in_uso: { label: "In uso", tone: "info" },
  manutenzione: { label: "In manutenzione", tone: "warning" },
  fuori_servizio: { label: "Fuori servizio", tone: "danger" },
};

export const EQUIPMENT_CATEGORY: Record<EquipmentCategory, string> = {
  mezzi_movimento_terra: "Movimento terra",
  veicoli: "Veicoli",
  sollevamento: "Sollevamento",
  opere_provvisionali: "Opere provvisionali",
  macchinari: "Macchinari",
  utensili: "Utensili",
};

export const DOCUMENT_CATEGORY: Record<DocumentCategory, string> = {
  contratti: "Contratti",
  preventivi: "Preventivi",
  ordini: "Ordini",
  ddt: "DDT",
  rapportini: "Rapportini",
  fotografie: "Fotografie",
  tecnici: "Documenti tecnici",
  sicurezza: "Sicurezza",
  altro: "Altro",
};

export const DOCUMENT_STATUS: Record<DocumentStatus, LabelDef> = {
  bozza: { label: "Bozza", tone: "neutral" },
  valido: { label: "Valido", tone: "success" },
  archiviato: { label: "Archiviato", tone: "neutral" },
};

export const EXPENSE_CATEGORY: Record<ExpenseCategory, string> = {
  fornitori: "Fornitori e subappalti",
  mezzi: "Mezzi e noleggi",
  altri: "Altri costi",
};

export const EXPENSE_NATURE: Record<ExpenseNature, LabelDef> = {
  registrato: { label: "Registrato", tone: "navy" },
  stimato: { label: "Stimato", tone: "amber" },
};

export const ISSUE_SEVERITY: Record<IssueSeverity, LabelDef> = {
  bassa: { label: "Bassa", tone: "neutral" },
  media: { label: "Media", tone: "warning" },
  alta: { label: "Alta", tone: "danger" },
};

export const ISSUE_STATUS: Record<IssueStatus, LabelDef> = {
  aperta: { label: "Aperta", tone: "danger" },
  risolta: { label: "Risolta", tone: "success" },
};

/** Stato di verifica delle registrazioni degli operai (vista di capocantiere e titolare). */
export const WORK_ENTRY_STATUS: Record<WorkEntryStatus, LabelDef> = {
  da_verificare: { label: "Da verificare", tone: "amber" },
  verificato: { label: "Confermato", tone: "success" },
  da_correggere: { label: "Da correggere", tone: "danger" },
};

/** Stato della registrazione come lo vede l'operaio. */
export const WORKER_ENTRY_STATE: Record<"inviato" | "in_verifica" | "confermato" | "da_correggere", LabelDef> = {
  inviato: { label: "Inviato", tone: "info" },
  in_verifica: { label: "In verifica", tone: "amber" },
  confermato: { label: "Confermato", tone: "success" },
  da_correggere: { label: "Da correggere", tone: "danger" },
};

export const WORK_ENTRY_REVIEW_ACTION: Record<WorkEntryReviewAction, string> = {
  inviata: "Inviato dall'operaio",
  vista: "Aperto per la verifica",
  confermata: "Confermato",
  correzione_richiesta: "Correzione richiesta",
  corretta: "Corretto dall'operaio e inviato di nuovo",
  usata_nel_rapportino: "Usato nel rapportino",
  scollegata_dal_rapportino: "Tolto dal rapportino",
};

export const NOTIFICATION_TYPE: Record<NotificationType, LabelDef> = {
  nuovo_rapportino: { label: "Nuovo rapportino", tone: "info" },
  rapportino_esito: { label: "Esito rapportino", tone: "navy" },
  richiesta_materiali: { label: "Richiesta materiali", tone: "amber" },
  richiesta_approvata: { label: "Richiesta approvata", tone: "success" },
  richiesta_rifiutata: { label: "Richiesta rifiutata", tone: "danger" },
  scorta_bassa: { label: "Sotto scorta", tone: "warning" },
  attivita_ritardo: { label: "Attività in ritardo", tone: "danger" },
  consegna_prevista: { label: "Consegna prevista", tone: "info" },
  documento_scadenza: { label: "Documento in scadenza", tone: "warning" },
  segnalazione: { label: "Segnalazione", tone: "danger" },
  lavoro_registrato: { label: "Lavoro registrato", tone: "amber" },
};

export const ACTIVITY_CATEGORIES = [
  "Demolizioni",
  "Scavi",
  "Fondazioni",
  "Strutture",
  "Muratura",
  "Impianti elettrici",
  "Impianti idraulici",
  "Intonaci",
  "Massetti",
  "Pavimentazioni",
  "Tinteggiatura",
  "Finiture",
  "Coperture",
  "Altro",
] as const;

export const JOB_TITLES = [
  "Capocantiere",
  "Muratore",
  "Carpentiere",
  "Elettricista",
  "Idraulico",
  "Manovale",
  "Operatore macchine",
  "Pittore edile",
  "Impiegato tecnico",
] as const;
