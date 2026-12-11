import {
  Archive,
  BarChart3,
  Bell,
  Bot,
  Building2,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  ClipboardPen,
  HardHat,
  Home,
  LayoutDashboard,
  ListChecks,
  MoreHorizontal,
  Package,
  PackagePlus,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  ShoppingCart,
  TriangleAlert,
  Truck,
  UserRound,
  Users,
  Wallet,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { AppRole } from "@/types/domain";
import type { Permission } from "@/lib/permissions";

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Permesso necessario per vedere la voce (assente = visibile a chi vede il gruppo). */
  permission?: Permission;
  /** Ruoli che vedono la voce (assente = tutti i ruoli del gruppo). */
  roles?: AppRole[];
  /** Etichetta diversa per ruolo (es. "Il mio cantiere" per l'operaio). */
  labelFor?: Partial<Record<AppRole, string>>;
  /**
   * Destinazione calcolata: "my-site" porta direttamente alla scheda del cantiere
   * quando l'utente ne vede uno solo (operaio, capocantiere con un cantiere).
   */
  dynamic?: "my-site";
  /** Funzionalità pianificata, non ancora attiva. */
  planned?: boolean;
  /** Contatore da mostrare accanto alla voce (lavori da verificare o da correggere, notifiche non lette). */
  counter?: "work-pending" | "work-to-fix" | "unread";
  /** Voce principale della bottom nav (l'azione più frequente del ruolo), resa in evidenza. */
  accent?: boolean;
}

export interface NavGroup {
  label: string;
  /** Ruoli che vedono il gruppo (assente = tutti). */
  roles?: AppRole[];
  labelFor?: Partial<Record<AppRole, string>>;
  items: NavItem[];
}

const STAFF: AppRole[] = ["admin", "capocantiere"];

/**
 * Menu laterale (desktop e drawer mobile), raggruppato per flusso di lavoro:
 * cantieri e squadra → materiali → risorse → direzione → azienda.
 * Le voci compaiono solo con il permesso richiesto; un gruppo senza voci non si mostra.
 * Operaio: un gruppo con il proprio lavoro (6 voci) e l'account.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Operatività",
    roles: STAFF,
    items: [
      { href: "/dashboard", label: "Home", icon: LayoutDashboard },
      { href: "/cantieri", label: "Cantieri", icon: Building2, labelFor: { capocantiere: "I miei cantieri" } },
      { href: "/attivita", label: "Attività", icon: ListChecks },
      { href: "/rapportini", label: "Rapportini", icon: ClipboardList, permission: "reports.create" },
      { href: "/lavori-operai", label: "Lavori degli operai", icon: ClipboardCheck, permission: "reports.create", counter: "work-pending" },
      { href: "/segnalazioni", label: "Segnalazioni", icon: TriangleAlert },
    ],
  },
  {
    label: "Materiali",
    roles: STAFF,
    items: [
      { href: "/richieste", label: "Richieste materiali", icon: PackagePlus, permission: "requests.view" },
      { href: "/magazzino", label: "Magazzino", icon: Package, permission: "inventory.view" },
      { href: "/acquisti", label: "Acquisti e ordini", icon: ShoppingCart, permission: "orders.manage" },
      { href: "/fornitori", label: "Fornitori", icon: Truck, permission: "suppliers.manage" },
    ],
  },
  {
    label: "Risorse",
    roles: STAFF,
    items: [
      { href: "/personale", label: "Personale", icon: Users, permission: "employees.view" },
      { href: "/attrezzature", label: "Mezzi e attrezzature", icon: Wrench, permission: "equipment.view" },
      { href: "/documenti", label: "Archivio documentale", icon: Archive, permission: "documents.view" },
      { href: "/scadenze", label: "Scadenze", icon: CalendarClock, permission: "documents.view" },
    ],
  },
  {
    label: "Direzione",
    roles: STAFF,
    labelFor: { capocantiere: "Strumenti" },
    items: [
      { href: "/report", label: "Report e statistiche", icon: BarChart3, permission: "analytics.view" },
      { href: "/costi", label: "Costi e contabilità", icon: Wallet, permission: "costs.view" },
      { href: "/assistente", label: "Assistente digitale", icon: Bot },
    ],
  },
  {
    label: "Azienda",
    roles: STAFF,
    labelFor: { capocantiere: "Account" },
    items: [
      { href: "/notifiche", label: "Notifiche", icon: Bell, counter: "unread" },
      { href: "/profilo", label: "Profilo", icon: UserRound, roles: ["capocantiere"] },
      { href: "/impostazioni", label: "Impostazioni", icon: Settings },
      { href: "/impostazioni/utenti", label: "Gestione utenti", icon: ShieldCheck, permission: "settings.manage" },
      { href: "/impostazioni/magazzino", label: "Impostazioni magazzino", icon: SlidersHorizontal, permission: "warehouses.manage" },
    ],
  },
  {
    label: "Il mio lavoro",
    roles: ["operaio"],
    items: [
      { href: "/dashboard", label: "Home", icon: Home },
      { href: "/attivita", label: "Le mie attività", icon: ListChecks },
      { href: "/lavori-operai", label: "I miei lavori", icon: ClipboardPen, counter: "work-to-fix" },
      { href: "/cantieri", label: "Il mio cantiere", icon: HardHat, dynamic: "my-site" },
      { href: "/segnalazioni", label: "Segnalazioni", icon: TriangleAlert },
      { href: "/assistente", label: "Assistente digitale", icon: Bot },
    ],
  },
  {
    label: "Account",
    roles: ["operaio"],
    items: [
      { href: "/notifiche", label: "Notifiche", icon: Bell, counter: "unread" },
      { href: "/profilo", label: "Profilo", icon: UserRound },
    ],
  },
];

/** Voce della barra di navigazione mobile: un link oppure "Altro" (apre il menu completo). */
export type MobileNavItem = (NavItem & { kind?: "link" }) | { kind: "menu"; label: string; icon: LucideIcon };

/**
 * Bottom navigation per ruolo: massimo cinque voci, sempre con etichetta, scelte per frequenza
 * d'uso al telefono. Tutto il resto sta in "Altro" (menu completo) e nella home.
 * - Titolare: decidere (richieste, lavori da verificare) e controllare i cantieri.
 * - Capocantiere: attività, verifica dei lavori, rapportino.
 * - Operaio: "Registra" al centro, in evidenza; i lavori da correggere con il contatore.
 */
export const MOBILE_NAV: Record<AppRole, MobileNavItem[]> = {
  admin: [
    { href: "/dashboard", label: "Home", icon: Home },
    { href: "/cantieri", label: "Cantieri", icon: Building2 },
    { href: "/richieste", label: "Richieste", icon: PackagePlus, permission: "requests.view" },
    { href: "/lavori-operai", label: "Lavori", icon: ClipboardCheck, permission: "reports.create", counter: "work-pending" },
    { kind: "menu", label: "Altro", icon: MoreHorizontal },
  ],
  capocantiere: [
    { href: "/dashboard", label: "Home", icon: Home },
    { href: "/attivita", label: "Attività", icon: ListChecks },
    { href: "/lavori-operai", label: "Lavori", icon: ClipboardCheck, permission: "reports.create", counter: "work-pending" },
    { href: "/rapportini", label: "Rapportini", icon: ClipboardList, permission: "reports.create" },
    { kind: "menu", label: "Altro", icon: MoreHorizontal },
  ],
  operaio: [
    { href: "/dashboard", label: "Home", icon: Home },
    { href: "/attivita", label: "Attività", icon: ListChecks },
    { href: "/lavoro", label: "Registra", icon: ClipboardPen, accent: true },
    { href: "/lavori-operai", label: "I miei lavori", icon: ClipboardCheck, counter: "work-to-fix" },
    { kind: "menu", label: "Altro", icon: MoreHorizontal },
  ],
};

/** Etichette per il breadcrumb (segmenti di URL). */
export const SEGMENT_LABELS: Record<string, string> = {
  dashboard: "Home",
  cantieri: "Cantieri",
  rapportini: "Rapportini",
  attivita: "Attività",
  magazzino: "Magazzino",
  richieste: "Richieste materiali",
  acquisti: "Acquisti e ordini",
  personale: "Personale",
  fornitori: "Fornitori",
  documenti: "Archivio documentale",
  scadenze: "Scadenze",
  segnalazioni: "Segnalazioni",
  attrezzature: "Mezzi e attrezzature",
  costi: "Costi e contabilità",
  report: "Report e statistiche",
  notifiche: "Notifiche",
  "invii-in-attesa": "Invii in attesa",
  "inventario-iniziale": "Inventario iniziale",
  impostazioni: "Impostazioni",
  utenti: "Gestione utenti",
  profilo: "Profilo",
  lavoro: "Registra lavoro",
  "lavori-operai": "Lavori degli operai",
  assistente: "Assistente digitale",
  nuovo: "Nuovo",
  nuova: "Nuova",
  modifica: "Modifica",
};

/** Etichetta di "nuovo"/"nuova" nel percorso, in base alla sezione: "Cantieri › Nuovo cantiere". */
export const NEW_SEGMENT_LABELS: Record<string, string> = {
  cantieri: "Nuovo cantiere",
  rapportini: "Nuovo rapportino",
  acquisti: "Nuovo ordine",
  richieste: "Nuova richiesta",
};

/** Etichette del percorso diverse per ruolo: le stesse parole del menu di quel ruolo. */
export const SEGMENT_LABELS_BY_ROLE: Partial<Record<AppRole, Record<string, string>>> = {
  operaio: { dashboard: "Home", "lavori-operai": "I miei lavori", attivita: "Le mie attività", cantieri: "Il mio cantiere" },
  capocantiere: { dashboard: "Home", cantieri: "I miei cantieri" },
};
