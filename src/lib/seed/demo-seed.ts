import { addDays, startOfDay } from "date-fns";
import type {
  Activity,
  DailyReport,
  DemoDatabase,
  DemoUser,
  DocumentRecord,
  Employee,
  Equipment,
  EquipmentAssignment,
  Expense,
  ID,
  MaterialRequest,
  MaterialRequestItem,
  PhotoRecord,
  Product,
  ProductCategoryNode,
  ProductLocation,
  PurchaseOrder,
  ReportMaterialLine,
  Site,
  SiteAssignment,
  SiteIssue,
  StockMovement,
  Supplier,
  Warehouse,
  WarehouseLocation,
} from "@/types/domain";
import { toISODate } from "@/lib/utils/dates";
import { addNotification, type ActionContext } from "@/lib/domain/core";
import { applyMovements, type MovementDraft } from "@/lib/domain/inventory";
import { syncAlerts } from "@/features/notifications/alerts";
import { EMP, EQ_FURGONE, ORG_ID, SITE, SUP, TABLE, USER, WH, demoId, p } from "./ids";

/** Versione dello schema demo. v3: magazzini con tipo, ubicazioni e operazioni; v4: categorie; v5: conte di fine giornata; v6: storico dei nomi dei magazzini. */
export const SCHEMA_VERSION = 6;

/**
 * Crea il database dimostrativo di "Impresa Edile Demo".
 * TUTTI i dati sono inventati. Le date sono relative al momento della creazione,
 * così la demo resta plausibile in qualunque giorno venga presentata.
 *
 * I movimenti di magazzino sono generati tramite `applyMovements` (lo stesso motore
 * usato dall'applicazione), quindi le giacenze sono coerenti per costruzione.
 */
export function createDemoDatabase(now: Date = new Date()): DemoDatabase {
  const anchor = startOfDay(now);
  let auto = 0;
  const newId = () => demoId(TABLE.auto, ++auto);

  const at = (day: number, h = 9, m = 0): string => {
    const d = addDays(anchor, day);
    d.setHours(h, m, 0, 0);
    const max = now.getTime() - 5 * 60_000;
    return new Date(Math.min(d.getTime(), max)).toISOString();
  };
  const date = (day: number) => toISODate(addDays(anchor, day));
  const counters: Record<string, number> = {};
  const num = (key: string, prefix: string, day: number) => {
    const year = addDays(anchor, day).getFullYear();
    const ck = `${key}:${year}`;
    counters[ck] = (counters[ck] ?? 0) + 1;
    return `${prefix}-${year}-${String(counters[ck]).padStart(3, "0")}`;
  };

  // -------------------------------------------------------------------------
  // Utenti simulati
  // -------------------------------------------------------------------------
  const users: DemoUser[] = [
    { id: USER.admin, fullName: "Marco Ferretti", email: "titolare@demo.edilcontrol.example", role: "admin", employeeId: null, title: "Titolare" },
    { id: USER.luca, fullName: "Luca Moretti", email: "l.moretti@demo.edilcontrol.example", role: "capocantiere", employeeId: EMP.luca, title: "Capocantiere" },
    { id: USER.andrea, fullName: "Andrea Galli", email: "a.galli@demo.edilcontrol.example", role: "capocantiere", employeeId: EMP.andrea, title: "Capocantiere" },
    { id: USER.giuseppe, fullName: "Giuseppe Esposito", email: "g.esposito@demo.edilcontrol.example", role: "operaio", employeeId: EMP.giuseppe, title: "Muratore" },
  ];
  const userById = (id: ID) => users.find((u) => u.id === id) as DemoUser;

  // -------------------------------------------------------------------------
  // Cantieri
  // -------------------------------------------------------------------------
  const site = (s: Omit<Site, "createdAt" | "updatedAt" | "deletedAt"> & { created: number }): Site => {
    const { created, ...rest } = s;
    return { ...rest, createdAt: at(created, 8), updatedAt: at(-1, 18), deletedAt: null };
  };
  const sites: Site[] = [
    site({
      id: SITE.villa, code: "CNT-001", name: "Ristrutturazione Villa Rossi", client: "Famiglia Rossi (cliente dimostrativo)",
      address: "Via delle Ginestre 12", city: "Brescia",
      description: "Ristrutturazione completa di villa unifamiliare su due livelli: demolizioni interne, nuove partizioni, rifacimento impianti e finiture.",
      startDate: date(-150), expectedEndDate: date(45), budget: 285000, contractValue: 340000, foremanId: EMP.luca,
      status: "attivo", progress: 62, notes: "Accesso carraio dal retro. Cliente presente il venerdì mattina.", created: -160,
    }),
    site({
      id: SITE.condominio, code: "CNT-002", name: "Condominio Via Roma", client: "Condominio Via Roma 48 (cliente dimostrativo)",
      address: "Via Roma 48", city: "Bergamo",
      description: "Riqualificazione energetica dell'involucro: cappotto termico, rifacimento copertura, ripristino balconi e tinteggiatura parti comuni.",
      startDate: date(-200), expectedEndDate: date(-10), budget: 520000, contractValue: 610000, foremanId: EMP.andrea,
      status: "in_ritardo", progress: 41, notes: "Occupazione suolo pubblico autorizzata fino a fine mese (dato dimostrativo).", created: -215,
    }),
    site({
      id: SITE.capannone, code: "CNT-003", name: "Capannone Industriale", client: "Logistica Demo S.p.A. (cliente dimostrativo)",
      address: "Via dell'Artigianato 7", city: "Treviglio",
      description: "Nuovo capannone prefabbricato con area uffici: fondazioni a platea, strutture prefabbricate, impianti e piazzali.",
      startDate: date(-90), expectedEndDate: date(160), budget: 780000, contractValue: 920000, foremanId: EMP.luca,
      status: "attivo", progress: 28, notes: "Coordinamento con fornitore strutture prefabbricate.", created: -100,
    }),
    site({
      id: SITE.bianchi, code: "CNT-004", name: "Appartamento Bianchi", client: "Sig.ra Bianchi (cliente dimostrativo)",
      address: "Viale Venezia 21", city: "Brescia",
      description: "Ristrutturazione di appartamento al terzo piano: bagno, impianto idraulico, pavimenti e tinteggiatura.",
      startDate: date(-120), expectedEndDate: date(-20), budget: 48000, contractValue: 56000, foremanId: EMP.luca,
      status: "completato", progress: 100, notes: "Lavori consegnati. Garanzia in corso.", created: -128,
    }),
    site({
      id: SITE.verdi, code: "CNT-005", name: "Palazzina Via Verdi", client: "Immobiliare Demo S.r.l. (cliente dimostrativo)",
      address: "Via Giuseppe Verdi 5", city: "Bergamo",
      description: "Nuova palazzina residenziale di 6 unità. In fase di pianificazione e preventivazione.",
      startDate: date(30), expectedEndDate: date(420), budget: 410000, contractValue: null, foremanId: EMP.andrea,
      status: "pianificazione", progress: 0, notes: "In attesa di titolo edilizio (dato dimostrativo).", created: -12,
    }),
  ];

  // -------------------------------------------------------------------------
  // Personale (8 persone)
  // -------------------------------------------------------------------------
  const emp = (e: Omit<Employee, "createdAt" | "updatedAt" | "notes"> & { notes?: string }): Employee => ({
    notes: "",
    ...e,
    createdAt: at(-400, 9),
    updatedAt: at(-30, 9),
  });
  const employees: Employee[] = [
    emp({ id: EMP.luca, firstName: "Luca", lastName: "Moretti", jobTitle: "Capocantiere", phone: "+39 333 000 0101", email: "l.moretti@demo.edilcontrol.example", siteId: SITE.villa, status: "attivo", hireDate: "2014-03-03", skills: ["Coordinamento cantiere", "Lettura progetti", "Contabilità lavori"], hourlyCost: 38 }),
    emp({ id: EMP.andrea, firstName: "Andrea", lastName: "Galli", jobTitle: "Capocantiere", phone: "+39 333 000 0102", email: "a.galli@demo.edilcontrol.example", siteId: SITE.condominio, status: "attivo", hireDate: "2016-09-12", skills: ["Coordinamento cantiere", "Isolamento termico", "Coperture"], hourlyCost: 37 }),
    emp({ id: EMP.giuseppe, firstName: "Giuseppe", lastName: "Esposito", jobTitle: "Muratore", phone: "+39 333 000 0103", email: "g.esposito@demo.edilcontrol.example", siteId: SITE.villa, status: "attivo", hireDate: "2018-02-19", skills: ["Muratura", "Intonaci", "Posa pavimenti"], hourlyCost: 31 }),
    emp({ id: EMP.paolo, firstName: "Paolo", lastName: "Conti", jobTitle: "Carpentiere", phone: "+39 333 000 0104", email: "p.conti@demo.edilcontrol.example", siteId: SITE.condominio, status: "attivo", hireDate: "2017-05-08", skills: ["Carpenteria", "Casseforme", "Ponteggi"], hourlyCost: 32 }),
    emp({ id: EMP.stefano, firstName: "Stefano", lastName: "Ricci", jobTitle: "Elettricista", phone: "+39 333 000 0105", email: "s.ricci@demo.edilcontrol.example", siteId: SITE.capannone, status: "attivo", hireDate: "2019-10-01", skills: ["Impianti civili", "Impianti industriali", "Quadri elettrici"], hourlyCost: 33 }),
    emp({ id: EMP.davide, firstName: "Davide", lastName: "Marino", jobTitle: "Idraulico", phone: "+39 333 000 0106", email: "d.marino@demo.edilcontrol.example", siteId: SITE.villa, status: "attivo", hireDate: "2020-01-13", skills: ["Impianti idrico-sanitari", "Riscaldamento a pavimento"], hourlyCost: 32 }),
    emp({ id: EMP.francesco, firstName: "Francesco", lastName: "Lombardi", jobTitle: "Manovale", phone: "+39 333 000 0107", email: "f.lombardi@demo.edilcontrol.example", siteId: SITE.condominio, status: "attivo", hireDate: "2022-04-04", skills: ["Movimentazione materiali", "Demolizioni"], hourlyCost: 27 }),
    emp({ id: EMP.matteo, firstName: "Matteo", lastName: "Greco", jobTitle: "Operatore macchine", phone: "+39 333 000 0108", email: "m.greco@demo.edilcontrol.example", siteId: SITE.capannone, status: "attivo", hireDate: "2015-07-20", skills: ["Escavatore", "Gru", "Pala gommata"], hourlyCost: 34 }),
  ];

  const siteAssignments: SiteAssignment[] = [
    { id: demoId(TABLE.assignments, 1), employeeId: EMP.luca, siteId: SITE.villa, startDate: date(-150), endDate: null, note: "Responsabile di cantiere", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 2), employeeId: EMP.andrea, siteId: SITE.condominio, startDate: date(-200), endDate: null, note: "Responsabile di cantiere", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 3), employeeId: EMP.giuseppe, siteId: SITE.bianchi, startDate: date(-120), endDate: date(-56), note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 4), employeeId: EMP.giuseppe, siteId: SITE.villa, startDate: date(-55), endDate: null, note: "Rientro su Villa Rossi per partizioni interne", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 5), employeeId: EMP.paolo, siteId: SITE.condominio, startDate: date(-200), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 6), employeeId: EMP.stefano, siteId: SITE.capannone, startDate: date(-45), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 7), employeeId: EMP.davide, siteId: SITE.bianchi, startDate: date(-120), endDate: date(-60), note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 8), employeeId: EMP.davide, siteId: SITE.villa, startDate: date(-59), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 9), employeeId: EMP.francesco, siteId: SITE.condominio, startDate: date(-180), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.assignments, 10), employeeId: EMP.matteo, siteId: SITE.capannone, startDate: date(-90), endDate: null, note: "", createdBy: USER.admin },
  ];

  // -------------------------------------------------------------------------
  // Magazzini, fornitori e prodotti
  // -------------------------------------------------------------------------
  const noLinks = { active: true, closedAt: null, responsibleEmployeeId: null, plate: null, siteId: null, equipmentId: null };
  const warehouses: Warehouse[] = [
    { id: WH.central, name: "Magazzino Centrale", code: "MC", address: "Via dell'Industria 3, Brescia (indirizzo dimostrativo)", isMain: true, kind: "principale", ...noLinks, createdAt: at(-400) },
    { id: WH.bergamo, name: "Deposito Bergamo", code: "DB", address: "Via Zanica 90, Bergamo (indirizzo dimostrativo)", isMain: false, kind: "deposito", ...noLinks, createdAt: at(-400) },
    // Magazzino temporaneo: il furgone FUR-01 (targa fittizia), affidato a un operaio. Nessun movimento nel seed,
    // così le giacenze iniziali restano quelle della versione 2.
    { id: WH.furgone, name: "Furgone FUR-01", code: "FUR-01", address: "", isMain: false, kind: "furgone", ...noLinks, createdAt: at(-30), responsibleEmployeeId: EMP.giuseppe, plate: "XX000EC", equipmentId: EQ_FURGONE },
  ];

  // Ubicazioni del Magazzino Centrale (due livelli) e dove si trovano alcuni articoli.
  const loc = (n: number, name: string, parentId: ID | null = null): WarehouseLocation => ({ id: demoId(TABLE.locations, n), warehouseId: WH.central, parentId, name, active: true, createdAt: at(-30) });
  const scaffaleA = loc(1, "Scaffale A");
  const areaB = loc(2, "Area esterna B");
  const armadioDpi = loc(3, "Armadio DPI");
  const locations: WarehouseLocation[] = [
    scaffaleA, areaB, armadioDpi,
    loc(4, "A1", scaffaleA.id), loc(5, "A2", scaffaleA.id), loc(6, "A3", scaffaleA.id),
    loc(7, "B1", areaB.id), loc(8, "B2", areaB.id),
  ];
  const locByName = (name: string) => (locations.find((l) => l.name === name) as WarehouseLocation).id;
  const productLocations: ProductLocation[] = ([
    [1, "A1"], [2, "A2"], [3, "A3"], [4, "B1"], [5, "B2"], [16, "Armadio DPI"], [17, "Armadio DPI"],
  ] as const).map(([n, name]) => ({ productId: p(n), warehouseId: WH.central, locationId: locByName(name) }));

  const supplier = (s: Omit<Supplier, "createdAt" | "updatedAt" | "active">): Supplier => ({
    ...s,
    active: true,
    createdAt: at(-400),
    updatedAt: at(-60),
  });
  const suppliers: Supplier[] = [
    supplier({ id: SUP.edil, name: "Edilforniture Lombarde Demo S.r.l.", contactName: "Roberta Sala", phone: "+39 030 000 0201", email: "ordini@edilforniture-demo.example", address: "Via Cremona 120", city: "Brescia", vatNumber: "IT00000000101 (fittizia)", categories: ["cementi_leganti", "laterizi", "materiali_edili", "ferramenta"], notes: "Consegna con gru su autocarro. Ordini entro le 12 per consegna il giorno lavorativo successivo." }),
    supplier({ id: SUP.termo, name: "Termoidraulica Nord Demo S.r.l.", contactName: "Giorgio Bassi", phone: "+39 035 000 0202", email: "vendite@termoidraulica-demo.example", address: "Via Borgo Palazzo 41", city: "Bergamo", vatNumber: "IT00000000202 (fittizia)", categories: ["idraulica", "impiantistica"], notes: "Ritiro al banco disponibile." }),
    supplier({ id: SUP.elettro, name: "Elettroforniture Demo S.n.c.", contactName: "Chiara Villa", phone: "+39 030 000 0203", email: "info@elettroforniture-demo.example", address: "Via Milano 15", city: "Rovato", vatNumber: "IT00000000303 (fittizia)", categories: ["elettrico"], notes: "" }),
    supplier({ id: SUP.colori, name: "Colorificio e Sicurezza Demo S.r.l.", contactName: "Fabio Rinaldi", phone: "+39 035 000 0204", email: "ordini@colorificio-demo.example", address: "Via Grumello 7", city: "Seriate", vatNumber: "IT00000000404 (fittizia)", categories: ["pitture", "dpi", "attrezzature", "varie"], notes: "Fornitore anche di DPI e piccola attrezzatura." }),
  ];

  type PDef = [string, string, Product["category"], Product["unit"], number, number, ID, string, string];
  const pdefs: PDef[] = [
    ["CEM-001", "Cemento Portland 42,5R – sacco 25 kg", "cementi_leganti", "sacchi", 40, 6.8, SUP.edil, "Scaffale A1", "Cemento per calcestruzzi e malte strutturali."],
    ["CEM-002", "Malta bastarda premiscelata – sacco 25 kg", "cementi_leganti", "sacchi", 30, 4.9, SUP.edil, "Scaffale A2", "Malta per murature in laterizio."],
    ["CEM-003", "Calce idraulica naturale NHL 3,5 – sacco 25 kg", "cementi_leganti", "sacchi", 20, 9.5, SUP.edil, "Scaffale A3", "Per intonaci e murature traspiranti."],
    ["LAT-001", "Mattone pieno 25×12×5,5", "laterizi", "pz", 500, 0.62, SUP.edil, "Area esterna B1", "Laterizio pieno per murature faccia a vista e tamponamenti."],
    ["LAT-002", "Blocco forato 30×25×19", "laterizi", "pz", 300, 1.45, SUP.edil, "Area esterna B2", "Blocco per tamponamenti."],
    ["EDI-001", "Sabbia lavata 0/4", "materiali_edili", "t", 5, 32, SUP.edil, "Box inerti 1", "Inerte per malte e massetti."],
    ["EDI-002", "Ghiaia 4/8", "materiali_edili", "t", 4, 29, SUP.edil, "Box inerti 2", "Inerte per calcestruzzi e drenaggi."],
    ["EDI-003", "Rete elettrosaldata Ø8 20×20 – pannello 2×3 m", "materiali_edili", "pz", 20, 18.5, SUP.edil, "Area esterna C", "Armatura per solette e platee."],
    ["EDI-004", "Pannello isolante EPS 100 mm", "materiali_edili", "m2", 50, 11.2, SUP.edil, "Corsia D1", "Pannello per isolamento a cappotto."],
    ["FER-001", "Tasselli chimici M10 – conf. 10 pz", "ferramenta", "conf", 10, 14.9, SUP.edil, "Scaffale E2", "Ancoranti chimici con barra filettata."],
    ["ELE-001", "Cavo FG16OR16 3G2,5", "elettrico", "m", 200, 1.85, SUP.elettro, "Bobine F1", "Cavo per energia, posa fissa."],
    ["ELE-002", "Scatola di derivazione 150×110", "elettrico", "pz", 30, 3.4, SUP.elettro, "Scaffale F3", "Scatola da incasso."],
    ["IDR-001", "Tubo multistrato 20×2", "idraulica", "m", 100, 2.95, SUP.termo, "Bobine G1", "Tubo per impianti idrico-sanitari e riscaldamento."],
    ["IDR-002", "Raccordo a pressare 20 mm", "idraulica", "pz", 50, 3.1, SUP.termo, "Scaffale G2", "Raccordo per tubo multistrato."],
    ["PIT-001", "Idropittura traspirante bianca", "pitture", "l", 56, 4.2, SUP.colori, "Scaffale H1", "Pittura per interni, confezioni da 14 l."],
    ["DPI-001", "Casco di protezione EN 397", "dpi", "pz", 10, 12.5, SUP.colori, "Armadio DPI", "Elmetto da cantiere."],
    ["DPI-002", "Guanti antitaglio (paio)", "dpi", "pz", 30, 3.8, SUP.colori, "Armadio DPI", "Guanti da lavoro."],
    ["IMP-001", "Collettore complanare 6 vie", "impiantistica", "pz", 4, 68, SUP.termo, "Scaffale G4", "Collettore per distribuzione impianto."],
    ["ATT-001", "Disco diamantato 230 mm", "attrezzature", "pz", 5, 24, SUP.colori, "Scaffale I1", "Disco per smerigliatrice, taglio laterizi e calcestruzzo."],
    ["VAR-001", "Telo in polietilene 4×5 m", "varie", "pz", 15, 5.6, SUP.colori, "Scaffale I3", "Telo di protezione."],
  ];
  // Categorie a due livelli con la stessa struttura di un'anagrafica ERP (solo nomi di categorie, dati inventati).
  const CATEGORY_TREE: [string, string[]][] = [
    ["ATTREZZATURA", ["CARTELLI", "LAMPEGGIANTI", "STRUMENTI"]],
    ["COMPONENTI", ["BARILOTTI", "BATTERIE", "BULLONI", "PASSANTI a SIGILLO", "PRESE a STAFFA", "RACCORDI", "TUBI", "VALVOLE"]],
    ["DISPOSITIVI", ["CONTATORI", "MANOMETRI", "PISTONI"]],
    ["DPI-VESTIARIO", ["ABBIGLIAMENTO", "MASCHERINE"]],
  ];
  const productCategories: ProductCategoryNode[] = [];
  let catN = 0;
  for (const [main, subs] of CATEGORY_TREE) {
    const parent: ProductCategoryNode = { id: demoId(TABLE.categories, ++catN), parentId: null, name: main, active: true, createdAt: at(-400) };
    productCategories.push(parent);
    for (const sub of subs) productCategories.push({ id: demoId(TABLE.categories, ++catN), parentId: parent.id, name: sub, active: true, createdAt: at(-400) });
  }
  const catId = (path: string) => {
    const [main, sub] = path.split(" › ");
    const parent = productCategories.find((c) => !c.parentId && c.name === main) as ProductCategoryNode;
    const child = sub ? (productCategories.find((c) => c.parentId === parent.id && c.name === sub) as ProductCategoryNode) : null;
    return { categoryId: parent.id, subcategoryId: child?.id ?? null };
  };
  const classification: Record<string, string> = {
    "FER-001": "COMPONENTI › BULLONI",
    "IDR-001": "COMPONENTI › TUBI",
    "IDR-002": "COMPONENTI › RACCORDI",
    "IMP-001": "COMPONENTI",
    "ATT-001": "ATTREZZATURA › STRUMENTI",
    "DPI-001": "DPI-VESTIARIO › ABBIGLIAMENTO",
    "DPI-002": "DPI-VESTIARIO › ABBIGLIAMENTO",
  };
  const products: Product[] = pdefs.map(([sku, name, category, unit, minStock, unitCost, supplierId, location, description], i) => ({
    id: p(i + 1), sku, name, category, unit, minStock, unitCost, supplierId, location, description,
    ...(classification[sku] ? catId(classification[sku]) : { categoryId: null, subcategoryId: null }),
    active: true, createdAt: at(-215, 8), updatedAt: at(-30, 8),
  }));

  // -------------------------------------------------------------------------
  // Stato iniziale (senza movimenti), poi "replay" della storia
  // -------------------------------------------------------------------------
  let db: DemoDatabase = {
    schemaVersion: SCHEMA_VERSION,
    seededAt: now.toISOString(),
    organization: {
      id: ORG_ID,
      name: "Impresa Edile Demo S.r.l.",
      vatNumber: "IT00000000000 (fittizia)",
      address: "Via dell'Industria 3",
      city: "Brescia",
      phone: "+39 030 000 0000",
      email: "info@impresaedile-demo.example",
    },
    users, employees, siteAssignments, sites,
    issues: [], activities: [], dailyReports: [], workEntries: [], photos: [], warehouses, warehouseRenames: [], locations, productLocations, products, productCategories,
    movements: [], stockOperations: [], stockCounts: [], materialRequests: [], suppliers, purchaseOrders: [], equipment: [],
    equipmentAssignments: [], documents: [], expenses: [], notifications: [], auditLogs: [],
    counters,
  };

  const ctxAt = (userId: ID, iso: string): ActionContext => ({ user: userById(userId), now: new Date(iso), newId });

  const audit = (iso: string, userId: ID, action: string, entityType: string, entityId: ID, summary: string) => {
    db = { ...db, auditLogs: [{ id: newId(), at: iso, userId, action, entityType, entityId, summary }, ...db.auditLogs] };
  };

  const notify = (iso: string, n: Parameters<typeof addNotification>[2]) => {
    db = addNotification(db, { now: new Date(iso), newId }, n);
  };

  /** Registra movimenti tramite il motore applicativo. */
  const move = (userId: ID, iso: string, drafts: Omit<MovementDraft, "operationKey">[], keyPrefix: string): StockMovement[] => {
    const res = applyMovements(db, drafts.map((d, i) => ({ ...d, operationKey: `${keyPrefix}:${i}` })), ctxAt(userId, iso));
    if (!res.ok) throw new Error(`Seed incoerente (${keyPrefix}): ${res.error}`);
    db = res.db;
    return res.value.created;
  };

  // 1) Carico iniziale inventario (giorno -210)
  const initialWh1 = [120, 80, 40, 2400, 900, 24, 18, 60, 260, 30, 900, 80, 400, 160, 280, 25, 80, 10, 14, 40];
  move(USER.admin, at(-210, 8), initialWh1.map((q, i) => ({
    productId: p(i + 1), quantity: q, type: "carico_iniziale" as const, toWarehouseId: WH.central,
    reason: "Carico iniziale inventario", documentRef: "INV-APERTURA", sourceType: "seed" as const,
  })), "seed:init:mc");
  move(USER.admin, at(-210, 8, 30), [
    { productId: p(1), quantity: 40, type: "carico_iniziale", toWarehouseId: WH.bergamo, reason: "Carico iniziale inventario", documentRef: "INV-APERTURA", sourceType: "seed" },
    { productId: p(5), quantity: 300, type: "carico_iniziale", toWarehouseId: WH.bergamo, reason: "Carico iniziale inventario", documentRef: "INV-APERTURA", sourceType: "seed" },
  ], "seed:init:db");
  audit(at(-210, 9), USER.admin, "inventario.apertura", "warehouse", WH.central, "Caricato l'inventario di apertura (22 righe)");

  // Helpers per richieste e ordini --------------------------------------------
  const requestIds: ID[] = [];
  const makeRequest = (r: {
    n: number; siteId: ID; requester: ID; day: number; neededIn: number; priority: MaterialRequest["priority"];
    items: [number, number, number | null][]; // [prodotto, richiesta, approvata]
    notes: string;
  }): MaterialRequest => {
    const id = demoId(TABLE.requests, r.n);
    requestIds.push(id);
    const items: MaterialRequestItem[] = r.items.map(([pn, q, a]) => ({
      id: newId(), productId: p(pn), quantityRequested: q, quantityApproved: a, quantityDelivered: 0, note: "",
    }));
    return {
      id, number: num("req", "RIC", r.day), siteId: r.siteId, requesterId: r.requester, requestDate: date(r.day),
      neededBy: date(r.day + r.neededIn), priority: r.priority, status: "in_attesa", items, notes: r.notes,
      rejectionReason: "", purchaseOrderId: null, deliveries: [],
      history: [{ at: at(r.day, 8, 15), userId: r.requester, label: "Richiesta creata" }],
      createdAt: at(r.day, 8, 15), updatedAt: at(r.day, 8, 15),
    };
  };
  const putRequest = (r: MaterialRequest) => {
    db = { ...db, materialRequests: [...db.materialRequests.filter((x) => x.id !== r.id), r] };
  };
  const approve = (r: MaterialRequest, day: number): MaterialRequest => ({
    ...r, status: "approvata", updatedAt: at(day, 11),
    history: [...r.history, { at: at(day, 11), userId: USER.admin, label: "Richiesta approvata" }],
  });
  const deliver = (r: MaterialRequest, day: number, wh: ID, lines: [number, number][], note = ""): MaterialRequest => {
    // lines: [indice item, quantità]
    const iso = at(day, 7, 30);
    const created = move(USER.admin, iso, lines.map(([idx, q]) => ({
      productId: r.items[idx].productId, quantity: q, type: "scarico_cantiere" as const, fromWarehouseId: wh,
      siteId: r.siteId, reason: `Consegna richiesta ${r.number}`, documentRef: r.number, sourceType: "richiesta" as const, sourceId: r.id,
    })), `seed:req:${r.number}:${day}`);
    const items = r.items.map((it, idx) => {
      const l = lines.find(([i]) => i === idx);
      return l ? { ...it, quantityDelivered: it.quantityDelivered + l[1] } : it;
    });
    const complete = items.every((it) => it.quantityDelivered >= (it.quantityApproved ?? 0));
    return {
      ...r, items, status: complete ? "consegnata" : "parzialmente_consegnata", updatedAt: iso,
      deliveries: [...r.deliveries, { id: newId(), date: iso, warehouseId: wh, userId: USER.admin, note, lines: lines.map(([idx, q], k) => ({ itemId: r.items[idx].id, quantity: q, movementId: created[k].id })) }],
      history: [...r.history, { at: iso, userId: USER.admin, label: complete ? "Consegna completata" : "Consegna parziale registrata" }],
    };
  };

  const makeOrder = (o: {
    n: number; supplierId: ID; siteId: ID | null; requestId?: ID | null; day: number; expectedIn: number;
    items: [number, number, number][]; // [prodotto, quantità, prezzo]
    notes: string;
  }): PurchaseOrder => ({
    id: demoId(TABLE.orders, o.n), number: num("ord", "ORD", o.day), supplierId: o.supplierId, siteId: o.siteId,
    requestId: o.requestId ?? null, orderDate: date(o.day), expectedDate: date(o.day + o.expectedIn), status: "bozza",
    items: o.items.map(([pn, q, price]) => ({ id: newId(), productId: p(pn), quantity: q, unitPrice: price, quantityReceived: 0 })),
    notes: o.notes, deliveries: [], history: [{ at: at(o.day, 10), userId: USER.admin, label: "Ordine creato" }],
    createdBy: USER.admin, createdAt: at(o.day, 10), updatedAt: at(o.day, 10),
  });
  const putOrder = (o: PurchaseOrder) => {
    db = { ...db, purchaseOrders: [...db.purchaseOrders.filter((x) => x.id !== o.id), o] };
  };
  const orderStatus = (o: PurchaseOrder, status: PurchaseOrder["status"], day: number, label: string): PurchaseOrder => ({
    ...o, status, updatedAt: at(day, 10, 30), history: [...o.history, { at: at(day, 10, 30), userId: USER.admin, label }],
  });
  const receive = (o: PurchaseOrder, day: number, ddt: string, lines: [number, number][]): PurchaseOrder => {
    const iso = at(day, 8, 45);
    const created = move(USER.admin, iso, lines.map(([idx, q]) => ({
      productId: o.items[idx].productId, quantity: q, type: "acquisto" as const, toWarehouseId: WH.central,
      supplierId: o.supplierId, unitCost: o.items[idx].unitPrice, reason: `Ricevimento ordine ${o.number}`, documentRef: ddt,
      sourceType: "ordine" as const, sourceId: o.id,
    })), `seed:ord:${o.number}:${day}`);
    const items = o.items.map((it, idx) => {
      const l = lines.find(([i]) => i === idx);
      return l ? { ...it, quantityReceived: it.quantityReceived + l[1] } : it;
    });
    const complete = items.every((it) => it.quantityReceived >= it.quantity);
    return {
      ...o, items, status: complete ? "consegnato" : "parzialmente_consegnato", updatedAt: iso,
      deliveries: [...o.deliveries, { id: newId(), date: iso, ddtNumber: ddt, warehouseId: WH.central, userId: USER.admin, note: "", lines: lines.map(([idx, q], k) => ({ itemId: o.items[idx].id, quantity: q, movementId: created[k].id })) }],
      history: [...o.history, { at: iso, userId: USER.admin, label: complete ? `Consegna completata (DDT ${ddt})` : `Consegna parziale (DDT ${ddt})` }],
    };
  };

  // Helpers rapportini -----------------------------------------------------------
  const reports: DailyReport[] = [];
  const photos: PhotoRecord[] = [];
  let photoN = 0;
  const makeReport = (r: {
    n: number; siteId: ID; author: ID; day: number; weather: DailyReport["weather"]; temp: number;
    workers: [ID, number][]; works: [string, number | null, string][];
    materials: [number, number, "magazzino" | "cantiere", ID | null][];
    problems?: string; delays?: string; notes?: string; status: DailyReport["status"]; rejection?: string;
    incident?: string; photoCaptions?: string[];
  }): DailyReport => {
    const id = demoId(TABLE.reports, r.n);
    const submittedIso = r.status === "bozza" ? null : at(r.day, 17, 30);
    const materials: ReportMaterialLine[] = r.materials.map(([pn, q, source, wh]) => ({
      id: newId(), productId: p(pn), quantity: q, source, warehouseId: source === "magazzino" ? wh ?? WH.central : null, movementId: null,
    }));
    const number = num("rap", "RAP", r.day);
    // I materiali "da magazzino" vengono scaricati all'invio del rapportino
    if (submittedIso) {
      const toPost = materials.filter((m) => m.source === "magazzino");
      if (toPost.length) {
        const created = move(r.author, submittedIso, toPost.map((m) => ({
          productId: m.productId, quantity: m.quantity, type: "scarico_cantiere" as const, fromWarehouseId: m.warehouseId,
          siteId: r.siteId, reason: `Materiali da rapportino ${number}`, documentRef: number, sourceType: "rapportino" as const, sourceId: id,
        })), `report:${id}:submit`);
        toPost.forEach((m, k) => { m.movementId = created[k].id; });
      }
    }
    const photoIds = (r.photoCaptions ?? []).map((caption) => {
      const pid = demoId(TABLE.photos, ++photoN);
      photos.push({
        id: pid, siteId: r.siteId, reportId: id, issueId: null, caption, fileName: `foto-dimostrativa-${photoN}.jpg`,
        sizeBytes: 0, width: null, height: null, storage: "placeholder", uploadedBy: r.author, takenAt: at(r.day, 15), createdAt: at(r.day, 15),
      });
      return pid;
    });
    const reviewed = r.status === "approvato" || r.status === "respinto";
    return {
      id, number, siteId: r.siteId, date: date(r.day), authorId: r.author, weather: r.weather, temperature: r.temp,
      workers: r.workers.map(([employeeId, hours]) => ({ employeeId, hours })),
      works: r.works.map(([description, quantity, unit]) => ({ id: newId(), description, activityId: null, quantity, unit })),
      materials, problems: r.problems ?? "", delays: r.delays ?? "",
      incident: { occurred: Boolean(r.incident), description: r.incident ?? "" }, notes: r.notes ?? "", photoIds,
      status: r.status, rejectionReason: r.rejection ?? "", submittedAt: submittedIso,
      reviewedAt: reviewed ? at(r.day + 1, 9, 10) : null, reviewedBy: reviewed ? USER.admin : null,
      createdAt: at(r.day, 16, 50), updatedAt: reviewed ? at(r.day + 1, 9, 10) : submittedIso ?? at(r.day, 16, 50),
    };
  };
  const addReport = (r: DailyReport) => {
    reports.push(r);
    if (r.submittedAt) audit(r.submittedAt, r.authorId, "rapportino.inviato", "daily_report", r.id, `Inviato il rapportino ${r.number}`);
    if (r.status === "approvato" && r.reviewedAt) audit(r.reviewedAt, USER.admin, "rapportino.approvato", "daily_report", r.id, `Approvato il rapportino ${r.number}`);
    if (r.status === "respinto" && r.reviewedAt) audit(r.reviewedAt, USER.admin, "rapportino.respinto", "daily_report", r.id, `Respinto il rapportino ${r.number}`);
  };

  // -------------------------------------------------------------------------
  // Storia cronologica
  // -------------------------------------------------------------------------

  // -190 Richiesta Condominio (consegnata a -188)
  let r1 = makeRequest({ n: 1, siteId: SITE.condominio, requester: USER.andrea, day: -190, neededIn: 3, priority: "alta", items: [[5, 500, 500], [1, 40, 40]], notes: "Avvio tamponamenti vano scala." });
  r1 = approve(r1, -190);
  r1 = deliver(r1, -188, WH.central, [[0, 500], [1, 40]]);
  putRequest(r1);

  // -186 Ordine Edilforniture → ricevuto a -180
  let o1 = makeOrder({ n: 1, supplierId: SUP.edil, siteId: null, day: -186, expectedIn: 5, items: [[1, 200, 6.6], [2, 100, 4.8], [5, 600, 1.4]], notes: "Riassortimento magazzino centrale." });
  o1 = orderStatus(o1, "inviato", -186, "Ordine segnato come inviato (demo: nessun invio reale)");
  o1 = orderStatus(o1, "confermato", -185, "Conferma ricevuta dal fornitore");
  o1 = receive(o1, -180, "DDT 1184/26", [[0, 200], [1, 100], [2, 600]]);
  putOrder(o1);

  // -170 Rapportino Condominio
  addReport(makeReport({
    n: 1, siteId: SITE.condominio, author: USER.andrea, day: -170, weather: "sereno", temp: 22,
    workers: [[EMP.andrea, 8], [EMP.paolo, 8], [EMP.francesco, 8]],
    works: [["Tamponamenti vano scala piano terra", 42, "m²"], ["Pulizia e movimentazione materiali", null, ""]],
    materials: [[4, 600, "magazzino", WH.central], [2, 30, "magazzino", WH.central]], status: "approvato",
  }));

  // -148 Richiesta Villa Rossi (consegnata a -146)
  let r2 = makeRequest({ n: 2, siteId: SITE.villa, requester: USER.luca, day: -148, neededIn: 2, priority: "media", items: [[1, 40, 40], [3, 20, 20]], notes: "Avvio lavori: malte e massetti." });
  r2 = approve(r2, -148);
  r2 = deliver(r2, -146, WH.central, [[0, 40], [1, 20]]);
  putRequest(r2);

  // -140 Trasferimento mattoni verso Deposito Bergamo
  move(USER.admin, at(-140, 14), [{ productId: p(4), quantity: 400, type: "trasferimento", fromWarehouseId: WH.central, toWarehouseId: WH.bergamo, reason: "Riequilibrio scorte per cantieri bergamaschi", documentRef: "TR-001", sourceType: "manuale" }], "seed:tr:1");

  // -119 Richiesta Bianchi (consegnata a -118)
  let r3 = makeRequest({ n: 3, siteId: SITE.bianchi, requester: USER.luca, day: -119, neededIn: 1, priority: "alta", items: [[13, 120, 120], [14, 60, 60], [18, 2, 2]], notes: "Rifacimento impianto idraulico bagno e cucina." });
  r3 = approve(r3, -119);
  r3 = deliver(r3, -118, WH.central, [[0, 120], [1, 60], [2, 2]]);
  putRequest(r3);

  // -110 Consumo inerti Condominio (massetti copertura)
  move(USER.andrea, at(-110, 16), [
    { productId: p(6), quantity: 8, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.condominio, reason: "Massetti di pendenza copertura", sourceType: "consumo" },
    { productId: p(7), quantity: 6, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.condominio, reason: "Massetti di pendenza copertura", sourceType: "consumo" },
  ], "seed:cons:1");

  // -100 Ordine Termoidraulica → parziale a -92
  let o2 = makeOrder({ n: 2, supplierId: SUP.termo, siteId: null, day: -100, expectedIn: 104, items: [[13, 300, 2.9], [14, 150, 3.05]], notes: "Consegna frazionata concordata: saldo alla data prevista." });
  o2 = orderStatus(o2, "inviato", -100, "Ordine segnato come inviato (demo: nessun invio reale)");
  o2 = orderStatus(o2, "confermato", -99, "Conferma ricevuta dal fornitore");
  o2 = receive(o2, -92, "DDT 77/B", [[0, 200], [1, 100]]);
  putOrder(o2);

  // -87 Richiesta Capannone (consegnata a -86)
  let r4 = makeRequest({ n: 4, siteId: SITE.capannone, requester: USER.luca, day: -87, neededIn: 1, priority: "urgente", items: [[8, 30, 30], [1, 60, 60]], notes: "Armature e magroni per platea di fondazione." });
  r4 = approve(r4, -87);
  r4 = deliver(r4, -86, WH.central, [[0, 30], [1, 60]]);
  putRequest(r4);

  // -80 Rettifica inventario guanti
  move(USER.admin, at(-80, 17), [{ productId: p(17), quantity: 6, type: "rettifica", fromWarehouseId: WH.central, reason: "Differenza da inventario trimestrale", documentRef: "INV-Q3", sourceType: "manuale" }], "seed:rett:1");

  // -75 Rapportino Bianchi
  addReport(makeReport({
    n: 2, siteId: SITE.bianchi, author: USER.luca, day: -75, weather: "nuvoloso", temp: 18,
    workers: [[EMP.luca, 4], [EMP.davide, 8], [EMP.giuseppe, 8]],
    works: [["Tinteggiatura camere e corridoio", 145, "m²"], ["Posa scatole di derivazione", 12, "pz"]],
    materials: [[15, 70, "magazzino", WH.central], [12, 12, "magazzino", WH.central]], status: "approvato",
    photoCaptions: ["Corridoio dopo la prima mano"],
  }));

  // -60 Reso da cantiere Bianchi
  move(USER.luca, at(-60, 15), [{ productId: p(13), quantity: 20, type: "reso_cantiere", toWarehouseId: WH.central, siteId: SITE.bianchi, reason: "Materiale non utilizzato a fine impianto", documentRef: r3.number, sourceType: "manuale" }], "seed:reso:1");

  // -55 Richiesta Condominio (consegna parziale a -52)
  let r5 = makeRequest({ n: 5, siteId: SITE.condominio, requester: USER.andrea, day: -55, neededIn: 5, priority: "media", items: [[5, 600, 600]], notes: "Tamponamenti sottotetto. Consegna anche frazionata." });
  r5 = approve(r5, -55);
  r5 = deliver(r5, -52, WH.central, [[0, 400]], "Prima tranche: spazio di stoccaggio limitato in cantiere");
  putRequest(r5);

  // -50 Reso a fornitore cavo difettoso
  move(USER.admin, at(-50, 11), [{ productId: p(11), quantity: 100, type: "reso_fornitore", fromWarehouseId: WH.central, supplierId: SUP.elettro, reason: "Bobina con guaina danneggiata", documentRef: "RES-014", sourceType: "manuale" }], "seed:resof:1");

  // -45 Rapportino Villa Rossi
  addReport(makeReport({
    n: 3, siteId: SITE.villa, author: USER.luca, day: -45, weather: "sereno", temp: 24,
    workers: [[EMP.luca, 8], [EMP.giuseppe, 8], [EMP.davide, 6]],
    works: [["Muratura partizioni interne piano terra", 38, "m²"], ["Tracce per impianto idraulico bagno", 24, "m"]],
    materials: [[2, 20, "magazzino", WH.central], [4, 300, "magazzino", WH.bergamo]], status: "approvato",
    photoCaptions: ["Partizioni piano terra", "Tracce bagno"],
  }));

  // -40 Rapportino Capannone
  addReport(makeReport({
    n: 4, siteId: SITE.capannone, author: USER.luca, day: -40, weather: "nuvoloso", temp: 19,
    workers: [[EMP.stefano, 8], [EMP.matteo, 8], [EMP.luca, 3]],
    works: [["Posa cavidotti interrati area uffici", 120, "m"], ["Rinterri e compattazione", 85, "m³"]],
    materials: [[11, 250, "magazzino", WH.central], [12, 20, "magazzino", WH.central]], status: "approvato",
  }));

  // -35 Distribuzione DPI Condominio
  move(USER.andrea, at(-35, 7, 45), [
    { productId: p(17), quantity: 30, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.condominio, reason: "Distribuzione DPI squadra", sourceType: "consumo" },
    { productId: p(16), quantity: 8, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.condominio, reason: "Distribuzione DPI squadra", sourceType: "consumo" },
  ], "seed:cons:2");

  // -30 Ordine Colorificio → ricevuto a -27
  let o6 = makeOrder({ n: 3, supplierId: SUP.colori, siteId: null, day: -30, expectedIn: 3, items: [[16, 10, 12.2], [20, 20, 5.5], [19, 6, 23.5]], notes: "" });
  o6 = orderStatus(o6, "inviato", -30, "Ordine segnato come inviato (demo: nessun invio reale)");
  o6 = orderStatus(o6, "confermato", -29, "Conferma ricevuta dal fornitore");
  o6 = receive(o6, -27, "DDT 3391", [[0, 10], [1, 20], [2, 6]]);
  putOrder(o6);

  // -20 Consumo cemento Villa Rossi (registrato dall'operaio)
  move(USER.giuseppe, at(-20, 15, 20), [{ productId: p(1), quantity: 25, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.villa, reason: "Massetto bagno piano terra", sourceType: "consumo" }], "seed:cons:3");

  // -18 Idropittura per facciata Condominio
  move(USER.andrea, at(-18, 8), [{ productId: p(15), quantity: 160, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.condominio, reason: "Fondo per finitura vano scala", sourceType: "consumo" }], "seed:cons:4");

  // -15 Rete elettrosaldata Capannone
  move(USER.luca, at(-15, 9), [{ productId: p(8), quantity: 12, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.capannone, reason: "Armatura cordoli piazzale", sourceType: "consumo" }], "seed:cons:5");

  // -12 Richiesta Capannone rifiutata
  let r6 = makeRequest({ n: 6, siteId: SITE.capannone, requester: USER.luca, day: -12, neededIn: 7, priority: "bassa", items: [[11, 500, null]], notes: "Cavo per linee area uffici." });
  r6 = { ...r6, status: "rifiutata", rejectionReason: "Quantità già coperta dall'ordine in corso al fornitore elettrico: rivedere il computo.", updatedAt: at(-11, 9), history: [...r6.history, { at: at(-11, 9), userId: USER.admin, label: "Richiesta rifiutata" }] };
  putRequest(r6);
  move(USER.luca, at(-12, 16), [{ productId: p(19), quantity: 4, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.capannone, reason: "Taglio pannelli e cordoli", sourceType: "consumo" }], "seed:cons:6");

  // -10 Guanti Capannone
  move(USER.luca, at(-10, 7, 40), [{ productId: p(17), quantity: 20, type: "scarico_cantiere", fromWarehouseId: WH.central, siteId: SITE.capannone, reason: "Dotazione nuova squadra montaggio", sourceType: "consumo" }], "seed:cons:7");

  // -9 Rapportino Condominio (approvato)
  addReport(makeReport({
    n: 5, siteId: SITE.condominio, author: USER.andrea, day: -9, weather: "vento", temp: 12,
    workers: [[EMP.andrea, 8], [EMP.paolo, 8], [EMP.francesco, 8]],
    works: [["Posa pannelli isolanti facciata nord", 80, "m²"], ["Fissaggio meccanico con tasselli", null, ""]],
    materials: [[9, 80, "magazzino", WH.central], [10, 6, "magazzino", WH.central]],
    delays: "Sospensione di 2 ore per vento forte in quota.", status: "approvato",
  }));

  // -6 Richiesta Capannone approvata e messa in ordine
  let r7 = makeRequest({ n: 7, siteId: SITE.capannone, requester: USER.luca, day: -6, neededIn: 8, priority: "urgente", items: [[8, 30, 30]], notes: "Necessaria per getto solaio area uffici." });
  r7 = approve(r7, -6);
  const o4 = (() => {
    let o = makeOrder({ n: 4, supplierId: SUP.edil, siteId: SITE.capannone, requestId: r7.id, day: -5, expectedIn: 5, items: [[8, 40, 18.2]], notes: `Generato da richiesta ${r7.number}. Consegna in magazzino centrale.` });
    o = orderStatus(o, "inviato", -5, "Ordine segnato come inviato (demo: nessun invio reale)");
    o = orderStatus(o, "confermato", -4, "Conferma ricevuta dal fornitore");
    return o;
  })();
  r7 = { ...r7, status: "in_ordine", purchaseOrderId: o4.id, updatedAt: at(-5, 10), history: [...r7.history, { at: at(-5, 10), userId: USER.admin, label: `Creato ordine al fornitore ${o4.number}` }] };
  putRequest(r7);
  putOrder(o4);

  // -6 Rapportino Villa Rossi (approvato)
  addReport(makeReport({
    n: 6, siteId: SITE.villa, author: USER.luca, day: -6, weather: "sereno", temp: 14,
    workers: [[EMP.luca, 8], [EMP.giuseppe, 8], [EMP.davide, 8]],
    works: [["Distribuzione impianto idrico bagni piano primo", 60, "m"], ["Ripristino massetto bagno", 6, "m²"]],
    materials: [[13, 60, "magazzino", WH.central], [14, 40, "magazzino", WH.central], [1, 5, "cantiere", null]],
    status: "approvato", photoCaptions: ["Collettore bagno piano primo", "Distribuzione a pavimento"],
  }));

  // -4 Rapportino Capannone (da revisionare)
  addReport(makeReport({
    n: 7, siteId: SITE.capannone, author: USER.luca, day: -4, weather: "nebbia", temp: 7,
    workers: [[EMP.stefano, 8], [EMP.matteo, 9], [EMP.luca, 2]],
    works: [["Magrone di sottofondazione area uffici", 18, "m³"], ["Posa cassette e tubazioni impianto elettrico", 35, "m"]],
    materials: [[1, 30, "magazzino", WH.central], [6, 4, "magazzino", WH.central]],
    problems: "Accesso mezzi pesanti ostruito da materiale di terzi.", status: "da_revisionare",
  }));

  // -3 Ordine Elettroforniture inviato
  let o3 = makeOrder({ n: 5, supplierId: SUP.elettro, siteId: SITE.capannone, day: -3, expectedIn: 6, items: [[11, 500, 1.8], [12, 60, 3.3]], notes: "Linee area uffici capannone." });
  o3 = orderStatus(o3, "inviato", -3, "Ordine segnato come inviato (demo: nessun invio reale)");
  putOrder(o3);

  // -2 Rapportino Villa Rossi (inviato) → calce sotto scorta
  addReport(makeReport({
    n: 8, siteId: SITE.villa, author: USER.luca, day: -2, weather: "pioggia", temp: 9,
    workers: [[EMP.luca, 8], [EMP.giuseppe, 8], [EMP.davide, 7.5]],
    works: [["Rinzaffo pareti bagno piano primo", 28, "m²"], ["Completamento partizioni piano primo", 12, "m²"]],
    materials: [[3, 4, "magazzino", WH.central]],
    problems: "Infiltrazione dal solaio del bagno al piano primo: da verificare con la proprietà.",
    delays: "Mezza giornata persa per pioggia (lavori esterni sospesi).", status: "inviato",
    photoCaptions: ["Macchia di umidità sul solaio", "Rinzaffo completato"],
  }));

  // -2 Richiesta Condominio in attesa
  const r8 = makeRequest({ n: 8, siteId: SITE.condominio, requester: USER.andrea, day: -2, neededIn: 6, priority: "alta", items: [[15, 84, null], [20, 10, null]], notes: "Tinteggiatura vano scala e protezione infissi." });
  putRequest(r8);

  // -1 Rapportino Condominio respinto
  addReport(makeReport({
    n: 9, siteId: SITE.condominio, author: USER.andrea, day: -1, weather: "nuvoloso", temp: 10,
    workers: [[EMP.andrea, 8], [EMP.paolo, 10], [EMP.francesco, 8]],
    works: [["Ripristino frontalini balconi lato sud", 9, "m"]],
    materials: [[5, 120, "cantiere", null]], status: "respinto",
    rejection: "Ore di Paolo Conti (10 h) non coerenti con l'orario concordato: verificare e reinviare.",
  }));

  // -1 Richiesta Villa Rossi in attesa
  const r9 = makeRequest({ n: 9, siteId: SITE.villa, requester: USER.luca, day: -1, neededIn: 3, priority: "urgente", items: [[13, 80, null], [14, 40, null], [3, 20, null]], notes: "Completamento impianto bagni piano primo e intonaci." });
  putRequest(r9);

  // -1 Ordine Colorificio in bozza
  putOrder(makeOrder({ n: 6, supplierId: SUP.colori, siteId: null, day: -1, expectedIn: 7, items: [[15, 140, 4.1], [17, 50, 3.7]], notes: "Riassortimento pitture e DPI sotto scorta." }));

  // 0 Rapportino Capannone in bozza
  addReport(makeReport({
    n: 10, siteId: SITE.capannone, author: USER.luca, day: 0, weather: "nuvoloso", temp: 8,
    workers: [[EMP.stefano, 8], [EMP.matteo, 8]],
    works: [["Preparazione armature solaio area uffici", null, ""]],
    materials: [[8, 4, "magazzino", WH.central]], status: "bozza",
  }));

  db = { ...db, dailyReports: reports, photos };

  // Audit e notifiche degli eventi recenti ---------------------------------------
  for (const r of db.materialRequests) {
    audit(r.createdAt, r.requesterId, "richiesta.creata", "material_request", r.id, `Creata la richiesta ${r.number}`);
    for (const d of r.deliveries) audit(d.date, d.userId, "richiesta.consegna", "material_request", r.id, `Registrata consegna per ${r.number}`);
  }
  for (const o of db.purchaseOrders) {
    audit(o.createdAt, o.createdBy, "ordine.creato", "purchase_order", o.id, `Creato l'ordine ${o.number}`);
    for (const d of o.deliveries) audit(d.date, d.userId, "ordine.ricevuto", "purchase_order", o.id, `Ricevuta merce per ${o.number} (${d.ddtNumber})`);
  }
  const rep = (n: number) => reports[n - 1];
  notify(rep(7).submittedAt as string, { type: "nuovo_rapportino", title: `Nuovo rapportino ${rep(7).number}`, message: "Capannone Industriale · inviato da Luca Moretti", href: `/rapportini/${rep(7).id}`, audience: ["admin"], siteId: SITE.capannone, readBy: [USER.admin] });
  notify(rep(8).submittedAt as string, { type: "nuovo_rapportino", title: `Nuovo rapportino ${rep(8).number}`, message: "Ristrutturazione Villa Rossi · inviato da Luca Moretti", href: `/rapportini/${rep(8).id}`, audience: ["admin"], siteId: SITE.villa });
  notify(rep(9).reviewedAt as string, { type: "rapportino_esito", title: `Rapportino ${rep(9).number} respinto`, message: rep(9).rejectionReason, href: `/rapportini/${rep(9).id}`, audience: ["capocantiere"], siteId: SITE.condominio });
  notify(r7.history[1].at, { type: "richiesta_approvata", title: `Richiesta ${r7.number} approvata`, message: "Capannone Industriale · materiale ordinato al fornitore", href: `/richieste/${r7.id}`, audience: ["capocantiere"], siteId: SITE.capannone });
  notify(r8.createdAt, { type: "richiesta_materiali", title: `Nuova richiesta ${r8.number}`, message: "Condominio Via Roma · priorità alta", href: `/richieste/${r8.id}`, audience: ["admin"], siteId: SITE.condominio });
  notify(r9.createdAt, { type: "richiesta_materiali", title: `Nuova richiesta ${r9.number}`, message: "Ristrutturazione Villa Rossi · priorità urgente", href: `/richieste/${r9.id}`, audience: ["admin"], siteId: SITE.villa });

  // -------------------------------------------------------------------------
  // Attività
  // -------------------------------------------------------------------------
  type ADef = [ID, string, string, ID, number, number, Activity["status"], Activity["priority"], number, number, number, string];
  const adefs: ADef[] = [
    [SITE.villa, "Demolizione tramezzi piano terra", "Demolizioni", EMP.giuseppe, -150, -135, "completata", "media", 100, 80, 86, "Demolizione e trasporto macerie a discarica autorizzata."],
    [SITE.villa, "Rifacimento impianto idraulico bagni", "Impianti idraulici", EMP.davide, -40, 5, "in_corso", "alta", 70, 120, 92, "Distribuzione con multistrato e collettori."],
    [SITE.villa, "Muratura nuove partizioni interne", "Muratura", EMP.giuseppe, -60, -3, "in_corso", "alta", 85, 160, 151, "Partizioni in laterizio piano terra e primo."],
    [SITE.villa, "Intonaci interni piano primo", "Intonaci", EMP.giuseppe, 2, 25, "da_iniziare", "media", 0, 140, 0, "Intonaco a base calce."],
    [SITE.villa, "Coordinamento subappalto impianto elettrico", "Impianti elettrici", EMP.luca, -20, 10, "bloccata", "alta", 20, 40, 9, "In attesa del progetto esecutivo della variante richiesta dal cliente."],
    [SITE.condominio, "Isolamento a cappotto facciata nord", "Finiture", EMP.paolo, -30, -5, "in_corso", "urgente", 60, 220, 148, "EPS 100 mm, rasatura armata e finitura."],
    [SITE.condominio, "Rifacimento copertura", "Coperture", EMP.paolo, -120, -60, "completata", "alta", 100, 300, 318, ""],
    [SITE.condominio, "Ripristino frontalini balconi", "Muratura", EMP.francesco, -15, 12, "in_corso", "media", 35, 90, 30, "Trattamento ferri e ripristino con malta tixotropica."],
    [SITE.condominio, "Tinteggiatura vano scala", "Tinteggiatura", EMP.francesco, 5, 20, "da_iniziare", "bassa", 0, 60, 0, ""],
    [SITE.capannone, "Scavi di fondazione", "Scavi", EMP.matteo, -88, -70, "completata", "alta", 100, 120, 112, ""],
    [SITE.capannone, "Getto platea di fondazione", "Fondazioni", EMP.matteo, -65, -40, "completata", "alta", 100, 200, 214, ""],
    [SITE.capannone, "Predisposizione impianto elettrico area uffici", "Impianti elettrici", EMP.stefano, -20, 15, "in_corso", "media", 40, 160, 66, ""],
    [SITE.capannone, "Montaggio strutture prefabbricate", "Strutture", EMP.matteo, -5, 40, "bloccata", "urgente", 5, 400, 12, "In attesa della rete elettrosaldata (ordine in corso) e della gru."],
    [SITE.bianchi, "Posa pavimenti in gres", "Pavimentazioni", EMP.giuseppe, -60, -35, "completata", "media", 100, 70, 74, ""],
    [SITE.bianchi, "Tinteggiatura finale", "Tinteggiatura", EMP.giuseppe, -40, -25, "completata", "bassa", 100, 40, 36, ""],
  ];
  db = {
    ...db,
    activities: adefs.map(([siteId, title, category, assigneeId, s, e, status, priority, progress, planned, actual, description], i) => ({
      id: demoId(TABLE.activities, i + 1), siteId, title, category, description, assigneeId,
      startDate: date(s), dueDate: date(e), status, priority, progress, plannedHours: planned, actualHours: actual,
      notes: "", createdAt: at(Math.min(s, 0) - 3, 9), updatedAt: at(Math.min(e, -1), 17),
    })),
  };

  // -------------------------------------------------------------------------
  // Segnalazioni
  // -------------------------------------------------------------------------
  const issuePhoto = demoId(TABLE.photos, ++photoN);
  const issues: SiteIssue[] = [
    { id: demoId(TABLE.issues, 1), siteId: SITE.villa, title: "Infiltrazione dal solaio bagno piano primo", description: "Macchia di umidità estesa sul solaio dopo le piogge. Possibile perdita dalla copertura o da impianto esistente.", severity: "alta", status: "aperta", reportedBy: USER.giuseppe, reportId: null, photoIds: [issuePhoto], createdAt: at(-3, 10, 20), resolvedAt: null, resolvedBy: null, resolutionNote: "" },
    { id: demoId(TABLE.issues, 2), siteId: SITE.capannone, title: "Accesso mezzi pesanti ostruito", description: "Materiale di un'altra impresa depositato sull'accesso nord del lotto.", severity: "media", status: "aperta", reportedBy: USER.luca, reportId: null, photoIds: [], createdAt: at(-5, 8, 10), resolvedAt: null, resolvedBy: null, resolutionNote: "" },
    { id: demoId(TABLE.issues, 3), siteId: SITE.condominio, title: "Rete di protezione ponteggio lato nord da ripristinare", description: "Rete strappata dal vento al terzo impalcato.", severity: "alta", status: "risolta", reportedBy: USER.andrea, reportId: null, photoIds: [], createdAt: at(-20, 9), resolvedAt: at(-19, 12), resolvedBy: USER.admin, resolutionNote: "Rete sostituita dalla squadra ponteggi." },
  ];
  db = {
    ...db,
    issues,
    photos: [...db.photos, { id: issuePhoto, siteId: SITE.villa, reportId: null, issueId: issues[0].id, caption: "Solaio bagno piano primo", fileName: `foto-dimostrativa-${photoN}.jpg`, sizeBytes: 0, width: null, height: null, storage: "placeholder", uploadedBy: USER.giuseppe, takenAt: at(-3, 10, 15), createdAt: at(-3, 10, 20) }],
  };
  notify(issues[0].createdAt, { type: "segnalazione", title: "Segnalazione: infiltrazione solaio bagno", message: "Villa Rossi · gravità alta · da Giuseppe Esposito", href: `/cantieri/${SITE.villa}?tab=panoramica`, audience: ["admin", "capocantiere"], siteId: SITE.villa });
  audit(issues[0].createdAt, USER.giuseppe, "segnalazione.creata", "site_issue", issues[0].id, "Aperta segnalazione: infiltrazione dal solaio bagno");

  // -------------------------------------------------------------------------
  // Mezzi e attrezzature
  // -------------------------------------------------------------------------
  type EDef = [string, string, Equipment["category"], Equipment["status"], ID | null, ID | null, string, number | null, number, string];
  const edefs: EDef[] = [
    ["BET-01", "Betoniera 350 l", "macchinari", "in_uso", SITE.villa, EMP.giuseppe, "2019-04-15", 40, 18, ""],
    ["PON-01", "Ponteggio a telaio (circa 600 m²)", "opere_provvisionali", "in_uso", SITE.condominio, EMP.paolo, "2017-03-10", 12, 65, "Montato su facciate nord e est."],
    ["ESC-01", "Miniescavatore 3,5 t", "mezzi_movimento_terra", "in_uso", SITE.capannone, EMP.matteo, "2021-06-01", 8, 120, ""],
    ["FUR-01", "Furgone cassonato 35 q", "veicoli", "disponibile", null, EMP.luca, "2020-11-20", 60, 45, "Parcheggiato presso il magazzino centrale."],
    ["DEM-01", "Martello demolitore 15 kg", "utensili", "manutenzione", null, null, "2018-02-05", -2, 12, "Sostituzione scalpello e controllo generale."],
    ["CMP-01", "Compressore 2.500 l/min", "macchinari", "disponibile", null, null, "2016-09-14", 90, 35, ""],
    ["GRU-01", "Gru a torre automontante", "sollevamento", "manutenzione", null, EMP.matteo, "2015-05-22", 6, 150, "Intervento di manutenzione programmata prima del trasferimento al Capannone."],
  ];
  const equipment: Equipment[] = edefs.map(([code, name, category, status, siteId, responsibleId, purchaseDate, maint, dailyCost, notes], i) => ({
    id: demoId(TABLE.equipment, i + 1), code, name, category, status, siteId, responsibleId, purchaseDate,
    nextMaintenance: maint === null ? null : date(maint), dailyCost, notes, createdAt: at(-300), updatedAt: at(-10),
  }));
  const equipmentAssignments: EquipmentAssignment[] = [
    { id: demoId(TABLE.equipmentAssignments, 1), equipmentId: equipment[0].id, siteId: SITE.bianchi, responsibleId: EMP.giuseppe, startDate: date(-118), endDate: date(-58), note: "", createdBy: USER.admin },
    { id: demoId(TABLE.equipmentAssignments, 2), equipmentId: equipment[0].id, siteId: SITE.villa, responsibleId: EMP.giuseppe, startDate: date(-57), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.equipmentAssignments, 3), equipmentId: equipment[1].id, siteId: SITE.condominio, responsibleId: EMP.paolo, startDate: date(-195), endDate: null, note: "", createdBy: USER.admin },
    { id: demoId(TABLE.equipmentAssignments, 4), equipmentId: equipment[2].id, siteId: SITE.capannone, responsibleId: EMP.matteo, startDate: date(-90), endDate: null, note: "", createdBy: USER.admin },
  ];
  db = { ...db, equipment, equipmentAssignments };

  // -------------------------------------------------------------------------
  // Documenti (dimostrativi: nessun file reale allegato)
  // -------------------------------------------------------------------------
  type DDef = [string, DocumentRecord["category"], ID | null, number, DocumentRecord["status"], number | null, string, string, number];
  const ddefs: DDef[] = [
    ["Contratto d'appalto – Villa Rossi (esempio)", "contratti", SITE.villa, -158, "valido", null, "contratto-villa-rossi.pdf", "application/pdf", 482_000],
    ["Preventivo riqualificazione facciata – Condominio (esempio)", "preventivi", SITE.condominio, -230, "valido", null, "preventivo-condominio.pdf", "application/pdf", 911_000],
    ["DDT 1184/26 – Edilforniture Lombarde Demo", "ddt", null, -180, "valido", null, "ddt-1184-26.pdf", "application/pdf", 156_000],
    [`Ordine ${o4.number} – rete elettrosaldata`, "ordini", SITE.capannone, -5, "valido", null, "ordine-rete.pdf", "application/pdf", 98_000],
    ["Polizza assicurativa cantiere (esempio fittizio)", "altro", SITE.condominio, -350, "valido", 12, "polizza-cantiere.pdf", "application/pdf", 640_000],
    ["Relazione tecnica strutture (esempio)", "tecnici", SITE.capannone, -95, "valido", null, "relazione-strutture.pdf", "application/pdf", 2_350_000],
    ["Esportazione rapportini settimana corrente (esempio)", "rapportini", SITE.villa, -1, "bozza", null, "rapportini-settimana.pdf", "application/pdf", 210_000],
    ["Documentazione fotografica fine lavori (esempio)", "fotografie", SITE.bianchi, -21, "valido", null, "foto-fine-lavori.zip", "application/zip", 8_400_000],
    ["Verbale di consegna lavori (esempio)", "contratti", SITE.bianchi, -20, "archiviato", null, "verbale-consegna.pdf", "application/pdf", 120_000],
    ["Attestato formazione addetti (esempio fittizio)", "sicurezza", SITE.villa, -370, "valido", -3, "attestato-formazione.pdf", "application/pdf", 330_000],
  ];
  db = {
    ...db,
    documents: ddefs.map(([name, category, siteId, d, status, expiry, fileName, mimeType, sizeBytes], i) => ({
      id: demoId(TABLE.documents, i + 1), name, category, siteId, date: date(d), authorId: USER.admin, status,
      expiryDate: expiry === null ? null : date(expiry), fileName, mimeType, sizeBytes, storage: "demo",
      notes: "Documento dimostrativo: nessun file reale allegato.", createdAt: at(Math.min(d, 0), 12), updatedAt: at(Math.min(d, 0), 12), deletedAt: null,
    })),
  };

  // -------------------------------------------------------------------------
  // Costi registrati e stimati (dimostrativi)
  // -------------------------------------------------------------------------
  type XDef = [ID, Expense["category"], Expense["nature"], string, number, number, ID | null, string];
  const xdefs: XDef[] = [
    [SITE.villa, "altri", "registrato", "Smaltimento macerie demolizioni", 2850, -130, null, "FT 2026/118 (demo)"],
    [SITE.villa, "mezzi", "registrato", "Noleggio ponteggio facciata", 4200, -100, null, "FT 2026/131 (demo)"],
    [SITE.villa, "fornitori", "registrato", "Fornitura serramenti – acconto", 42000, -70, null, "FT 2026/162 (demo)"],
    [SITE.villa, "fornitori", "registrato", "Subappalto impianto termico", 36000, -38, SUP.termo, "FT 2026/201 (demo)"],
    [SITE.villa, "fornitori", "registrato", "Subappalto impianto elettrico – acconto", 18500, -30, null, "FT 2026/214 (demo)"],
    [SITE.villa, "altri", "stimato", "Progettazione variante impianti", 3000, -10, null, ""],
    [SITE.condominio, "altri", "registrato", "Oneri occupazione suolo pubblico", 2100, -190, null, "Ricevuta 44/26 (demo)"],
    [SITE.condominio, "mezzi", "registrato", "Ponteggio – noleggio e montaggio", 21500, -180, null, "FT 2026/060 (demo)"],
    [SITE.condominio, "fornitori", "registrato", "Fornitura sistema a cappotto", 96000, -95, SUP.edil, "FT 2026/140 (demo)"],
    [SITE.condominio, "fornitori", "registrato", "Subappalto lattoneria copertura", 24000, -90, null, "FT 2026/143 (demo)"],
    [SITE.condominio, "fornitori", "registrato", "Subappalto posa cappotto – SAL 1", 68000, -40, null, "FT 2026/205 (demo)"],
    [SITE.condominio, "mezzi", "registrato", "Noleggio piattaforma aerea", 6800, -60, null, "FT 2026/170 (demo)"],
    [SITE.capannone, "fornitori", "registrato", "Fornitura calcestruzzo platea", 64000, -50, null, "FT 2026/190 (demo)"],
    [SITE.capannone, "mezzi", "registrato", "Noleggio escavatore aggiuntivo", 7200, -80, null, "FT 2026/150 (demo)"],
    [SITE.capannone, "altri", "registrato", "Prove sui materiali", 1800, -38, null, "FT 2026/207 (demo)"],
    [SITE.capannone, "mezzi", "registrato", "Noleggio autogru", 9600, -25, null, "FT 2026/220 (demo)"],
    [SITE.capannone, "fornitori", "registrato", "Subappalto carpenteria metallica – acconto", 85000, -20, null, "FT 2026/226 (demo)"],
    [SITE.bianchi, "fornitori", "registrato", "Fornitura serramenti", 16900, -100, null, "FT 2026/128 (demo)"],
    [SITE.bianchi, "fornitori", "registrato", "Subappalto impianti", 12400, -80, null, "FT 2026/149 (demo)"],
    [SITE.bianchi, "fornitori", "registrato", "Subappalto posa pavimenti", 14800, -50, null, "FT 2026/181 (demo)"],
    [SITE.bianchi, "altri", "registrato", "Pulizie finali", 650, -22, null, "FT 2026/230 (demo)"],
  ];
  db = {
    ...db,
    expenses: xdefs.map(([siteId, category, nature, description, amount, d, supplierId, documentRef], i) => ({
      id: demoId(TABLE.expenses, i + 1), siteId, category, nature, description, amount, date: date(d), supplierId, documentRef,
      createdBy: USER.admin, createdAt: at(d, 12),
    })),
  };

  // Avvisi automatici (attività in ritardo, documenti in scadenza, consegne previste, scorte)
  db = syncAlerts(db, { now, newId });

  db = { ...db, auditLogs: [...db.auditLogs].sort((a, b) => b.at.localeCompare(a.at)), counters: { ...counters } };
  return db;
}
