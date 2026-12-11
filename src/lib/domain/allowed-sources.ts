import type { AppRole, DailyReport, DemoDatabase, DemoUser, ID, Warehouse } from "@/types/domain";
import { DomainError, roundQty } from "./core";
import { isPermanentWarehouse, stockIndexOf } from "./inventory";
import { availabilityOf, knownEmployee } from "./people";

/**
 * Da quali magazzini si può consumare materiale e per chi (pacchetto 7, migrazione 0017).
 * Replica TS delle funzioni SQL `_authorized_people`, `_consume_allowed` e `_material_user`: in modalità Supabase
 * la regola autoritativa è quella del server; qui serve alla demo, ai controlli prima dell'invio e ai test di
 * coerenza (stessa matrice eseguita in TS e in SQL, `scripts/verify-sql.ts`).
 *
 * Regola: il materiale si consuma SOLO da un magazzino temporaneo attivo (furgone, squadra, magazzino di
 * cantiere), mai da un magazzino fisso. Il movimento conserva chi registra (`userId`) e chi ha usato il
 * materiale (`employeeId`): sono due dati distinti.
 */

/** Contesto della richiesta: rapportino (presenti di QUEL rapportino), consumo rapido, lavoro dell'operaio. */
export type ConsumeContext = "rapportino" | "consumo" | "lavoro";

export interface ConsumeScope {
  siteId: ID;
  context: ConsumeContext;
  /** Rapportino (solo contesto `rapportino`): i suoi presenti e il suo autore sono autorizzati. */
  report?: Pick<DailyReport, "id" | "siteId" | "authorId" | "workers"> | null;
  role: AppRole;
  /** Dipendente collegato a chi registra. */
  callerEmployeeId: ID | null;
}

const ACTIVE_ROLES: readonly AppRole[] = ["admin", "capocantiere", "operaio"];

/** Assegnati al cantiere: dipendenti attivi con quel cantiere e il suo capocantiere (come `can_access_site`). */
export function assignedToSite(db: Pick<DemoDatabase, "employees" | "sites">, siteId: ID): Set<ID> {
  const out = new Set<ID>();
  for (const e of db.employees) if (e.siteId === siteId && availabilityOf(e) !== "non_attivo") out.add(e.id);
  const site = db.sites.find((s) => s.id === siteId);
  if (site?.foremanId) out.add(site.foremanId);
  return out;
}

/** Persone autorizzate nel contesto (`_authorized_people`). Per l'operaio al massimo sé stesso. */
export function authorizedPeople(db: Pick<DemoDatabase, "employees" | "sites" | "users">, scope: ConsumeScope): Set<ID> {
  const { siteId, context, report, role, callerEmployeeId } = scope;
  const assigned = assignedToSite(db, siteId);
  const out = new Set<ID>();
  if (context === "rapportino") {
    if (report && report.siteId === siteId) {
      for (const id of assigned) out.add(id);
      for (const w of report.workers) out.add(w.employeeId);
      const author = db.users.find((u) => u.id === report.authorId);
      if (author?.employeeId) out.add(author.employeeId);
    }
  } else if (context === "consumo") {
    if (callerEmployeeId) out.add(callerEmployeeId);
    if (role === "admin" || role === "capocantiere") for (const id of assigned) out.add(id);
  } else if (callerEmployeeId && assigned.has(callerEmployeeId)) {
    out.add(callerEmployeeId);
  }
  if (role === "operaio") return new Set(callerEmployeeId && out.has(callerEmployeeId) ? [callerEmployeeId] : []);
  return out;
}

/** Vero se nel contesto si può consumare dal magazzino (`_consume_allowed`). */
export function canConsumeFrom(db: Pick<DemoDatabase, "employees" | "sites" | "users" | "warehouses">, warehouseId: ID, scope: ConsumeScope): boolean {
  const w = db.warehouses.find((x) => x.id === warehouseId);
  if (!w || !w.active || isPermanentWarehouse(w)) return false;
  if (!ACTIVE_ROLES.includes(scope.role)) return false;
  if (w.kind === "cantiere") {
    if (w.siteId !== scope.siteId) return false;
    if (scope.role === "admin") return true;
    if (!scope.callerEmployeeId) return false;
    const me = db.employees.find((e) => e.id === scope.callerEmployeeId);
    return me?.siteId === scope.siteId || db.sites.some((s) => s.id === scope.siteId && s.foremanId === scope.callerEmployeeId);
  }
  if (scope.role === "admin") return true;
  return !!w.responsibleEmployeeId && authorizedPeople(db, scope).has(w.responsibleEmployeeId);
}

/**
 * Chi ha usato il materiale (`_material_user`): capocantiere e operaio sempre sé stessi (un'altra persona è un
 * errore, mai ignorata); il titolare la persona indicata (dell'organizzazione e attiva) o il proprio dipendente.
 */
export function materialUser(db: DemoDatabase, user: Pick<DemoUser, "role" | "employeeId">, requested: ID | null | undefined): ID {
  if (user.role === "admin") {
    const id = requested ?? user.employeeId;
    if (!id) throw new DomainError("Indica chi ha usato il materiale.");
    const known = knownEmployee(db, id);
    if (!known) throw new DomainError("Persona non trovata: scegli chi ha usato il materiale dall'elenco.");
    if (known.employee && availabilityOf(known.employee) === "non_attivo") throw new DomainError(`${known.name} non è attivo: scegli chi ha usato il materiale.`);
    return id;
  }
  if (!user.employeeId) throw new DomainError("Il tuo profilo non è collegato a un dipendente: chiedi al titolare.");
  if (requested && requested !== user.employeeId) {
    throw new DomainError("Puoi registrare solo il materiale che hai usato tu: per un collega lo indica il rapportino o il titolare.");
  }
  return user.employeeId;
}

/** Riga dell'elenco dei materiali disponibili (come `report_material_sources`, senza costi). */
export interface MaterialSource {
  warehouseId: ID;
  warehouseName: string;
  warehouseKind: Warehouse["kind"];
  plate: string | null;
  responsibleEmployeeId: ID | null;
  responsibleName: string | null;
  productId: ID;
  available: number;
}

/** Magazzini ammessi e giacenze disponibili per un cantiere nel contesto (demo: calcolate dai movimenti). */
export function materialSources(db: DemoDatabase, scope: ConsumeScope): MaterialSource[] {
  const index = stockIndexOf(db);
  const out: MaterialSource[] = [];
  const allowed = db.warehouses
    .filter((w) => canConsumeFrom(db, w.id, scope))
    .sort((a, b) => a.name.localeCompare(b.name, "it"));
  for (const w of allowed) {
    const responsible = w.responsibleEmployeeId ? knownEmployee(db, w.responsibleEmployeeId) : null;
    for (const [productId, byWh] of index) {
      const available = roundQty(byWh.get(w.id) ?? 0);
      if (available <= 0) continue;
      out.push({
        warehouseId: w.id,
        warehouseName: w.name,
        warehouseKind: w.kind,
        plate: w.plate,
        responsibleEmployeeId: w.responsibleEmployeeId,
        responsibleName: responsible?.name ?? null,
        productId,
        available,
      });
    }
  }
  return out;
}

/** Ambito del rapportino per l'utente che lo compila. */
export function reportScope(user: Pick<DemoUser, "role" | "employeeId">, report: ConsumeScope["report"] & object): ConsumeScope {
  return { siteId: report.siteId, context: "rapportino", report, role: user.role, callerEmployeeId: user.employeeId };
}

/** Ambito del consumo rapido sul cantiere. */
export function consumptionScope(user: Pick<DemoUser, "role" | "employeeId">, siteId: ID): ConsumeScope {
  return { siteId, context: "consumo", report: null, role: user.role, callerEmployeeId: user.employeeId };
}
