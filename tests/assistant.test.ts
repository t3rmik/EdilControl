import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { companyKpis } from "@/lib/domain/metrics";
import { getStock, lowStockProducts } from "@/lib/domain/inventory";
import { confirmWorkEntry, registerWork, requestWorkEntryCorrection, type WorkEntryInput } from "@/features/worker/service";
import { approveRequest } from "@/features/procurement/requests";
import { answerQuestion, detectIntent, suggestedQuestions, welcomeMessage, type AssistantAnswer } from "@/features/assistant/engine";
import { EMP, SITE, USER, p } from "@/lib/seed/ids";
import { entrustToSite } from "./helpers/entrust";

/**
 * Assistente digitale: motore deterministico in sola lettura.
 * Verifica risposte calcolate sui dati, perimetri per ruolo e assenza di modifiche.
 */

const NOW = new Date("2026-12-03T10:00:00");
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string): ActionContext => ({ user: user(userId), now: NOW, newId: () => `as-${++counter}` });
  return {
    get db() {
      return db;
    },
    user,
    run<I, T>(action: Action<I, T>, input: I, userId: string) {
      const res = action(db, input, ctx(userId));
      if (res.ok) db = res.db;
      return res;
    },
    ask(userId: string, question: string): AssistantAnswer {
      return answerQuestion(db, user(userId), question, NOW);
    },
  };
}

/** Le domande dell'elenco richiesto, più varianti. */
const QUESTIONS = [
  "Quanti cantieri sono attivi?",
  "Quali cantieri richiedono attenzione?",
  "Quali attività sono in ritardo?",
  "Quali richieste di materiale sono in attesa?",
  "Quali prodotti sono sotto la scorta minima?",
  "Quali rapportini devono essere verificati?",
  "Quali lavori degli operai sono ancora da verificare?",
  "Quali sono le prossime scadenze?",
  "Quali attività devo svolgere oggi?",
  "Qual è la situazione del magazzino?",
];
const ALL_USERS = [USER.admin, USER.luca, USER.andrea, USER.giuseppe];

const text = (a: AssistantAnswer) =>
  [a.title, a.summary, ...a.kpis.map((k) => `${k.label} ${k.value}`), ...a.items.map((i) => `${i.title} ${i.detail ?? ""} ${i.href ?? ""}`), ...a.links.map((l) => l.href)].join("\n");
const kpi = (a: AssistantAnswer, label: string) => a.kpis.find((k) => k.label === label)?.value;

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

describe("Assistente digitale (sola lettura)", () => {
  let h: ReturnType<typeof harness>;
  beforeEach(() => {
    h = harness();
  });

  it("riconosce le domande previste", () => {
    expect(QUESTIONS.map(detectIntent)).toEqual([
      "cantieri_attivi",
      "cantieri_attenzione",
      "attivita_ritardo",
      "richieste_attesa",
      "sotto_scorta",
      "rapportini_verifica",
      "lavori_operai",
      "scadenze",
      "oggi",
      "magazzino",
    ]);
    // forme diverse della stessa domanda
    expect(detectIntent("cantieri attivi")).toBe("cantieri_attivi");
    expect(detectIntent("QUALI ATTIVITA SONO SCADUTE")).toBe("attivita_ritardo");
    expect(detectIntent("richieste materiali da approvare")).toBe("richieste_attesa");
    expect(detectIntent("Come sono i miei lavori registrati?")).toBe("lavori_operai");
  });

  it("1. il titolare riceve i dati generali dell'impresa, coerenti con la dashboard", () => {
    const k = companyKpis(h.db, "30g", NOW);
    const sites = h.ask(USER.admin, "Quanti cantieri sono attivi?");
    expect(sites.kind).toBe("answer");
    expect(kpi(sites, "Attivi")).toBe(String(k.activeSites));
    expect(kpi(sites, "In ritardo")).toBe(String(k.lateSites));
    expect(kpi(sites, "Completati")).toBe(String(k.completedSites));
    expect(sites.items).toHaveLength(k.activeSites);

    const welcome = welcomeMessage(h.db, h.user(USER.admin), NOW);
    expect(kpi(welcome, "Richieste in attesa")).toBe(String(k.pendingRequests));
    expect(kpi(welcome, "Rapportini da verificare")).toBe(String(k.reportsToReview));
    expect(welcome.summary).toContain(h.db.organization.name);

    const reports = h.ask(USER.admin, "Quali rapportini devono essere verificati?");
    expect(kpi(reports, "Da verificare")).toBe(String(k.reportsToReview));
    const stock = h.ask(USER.admin, "Qual è la situazione del magazzino?");
    expect(kpi(stock, "Sotto scorta")).toBe(String(k.lowStock));
  });

  it("2. il capocantiere non vede cantieri non assegnati", () => {
    const own = new Set(h.db.sites.filter((s) => s.foremanId === EMP.luca).map((s) => s.id));
    const others = h.db.sites.filter((s) => s.foremanId !== EMP.luca);
    expect(others.length).toBeGreaterThan(0);
    for (const q of QUESTIONS) {
      const a = h.ask(USER.luca, q);
      const body = text(a);
      for (const s of others) {
        expect(body, `${q} → ${s.name}`).not.toContain(s.name);
        expect(body, `${q} → ${s.id}`).not.toContain(s.id);
      }
    }
    const sites = h.ask(USER.luca, "Quanti cantieri sono attivi?");
    for (const it of sites.items) expect(own.has(it.id)).toBe(true);
    // stessa domanda, altro capocantiere: altri cantieri
    const andrea = h.ask(USER.andrea, "Quanti cantieri sono attivi?");
    expect(andrea.items.every((it) => !own.has(it.id))).toBe(true);
  });

  it("3. l'operaio non vede dati di altri dipendenti né dati globali dell'impresa", () => {
    // un collega dello stesso cantiere registra un lavoro: l'operaio non deve vederlo
    const davide = h.db.users.find((u) => u.role === "operaio" && u.id !== USER.giuseppe);
    const otherNames = h.db.employees.filter((e) => e.id !== EMP.giuseppe).map((e) => `${e.firstName} ${e.lastName}`);
    for (const q of [...QUESTIONS, "Come sono i miei lavori registrati?", "Quali mie attività sono in ritardo?"]) {
      const a = h.ask(USER.giuseppe, q);
      const body = text(a);
      for (const n of otherNames) expect(body, `${q} → ${n}`).not.toContain(n);
      if (davide) expect(body).not.toContain(davide.fullName);
    }
    for (const q of [
      "Quanti cantieri sono attivi?",
      "Quali cantieri richiedono attenzione?",
      "Quali richieste di materiale sono in attesa?",
      "Quali prodotti sono sotto la scorta minima?",
      "Quali rapportini devono essere verificati?",
      "Qual è la situazione del magazzino?",
    ]) {
      const a = h.ask(USER.giuseppe, q);
      expect(a.kind, q).toBe("not_allowed");
      expect(a.kpis).toEqual([]);
      expect(a.items).toEqual([]);
    }
    // attività: solo quelle assegnate a lui
    const mine = new Set(h.db.activities.filter((x) => x.assigneeId === EMP.giuseppe).map((x) => x.id));
    for (const q of ["Quali attività sono in ritardo?", "Quali attività devo svolgere oggi?"]) {
      for (const it of h.ask(USER.giuseppe, q).items) expect(mine.has(it.id), q).toBe(true);
    }
    for (const it of h.ask(USER.giuseppe, "Quali sono le prossime scadenze?").items) {
      expect(it.id.startsWith("act-") && mine.has(it.id.slice(4))).toBe(true);
    }
    // le domande proposte all'operaio sono solo quelle consentite
    expect(suggestedQuestions(h.user(USER.giuseppe)).every((q) => h.ask(USER.giuseppe, q).kind !== "not_allowed")).toBe(true);
  });

  it("4. le richieste in attesa sono conteggiate correttamente e seguono i dati", () => {
    const pending = () => h.db.materialRequests.filter((r) => r.status === "in_attesa");
    const admin = h.ask(USER.admin, "Quali richieste di materiale sono in attesa?");
    expect(kpi(admin, "In attesa")).toBe(String(pending().length));
    expect(admin.items.map((i) => i.id).sort()).toEqual(pending().map((r) => r.id).sort());
    const lucaSites = new Set(h.db.sites.filter((s) => s.foremanId === EMP.luca).map((s) => s.id));
    const luca = h.ask(USER.luca, "Quali richieste di materiale sono in attesa?");
    expect(kpi(luca, "In attesa")).toBe(String(pending().filter((r) => lucaSites.has(r.siteId)).length));

    // dopo un'approvazione (fatta nel gestionale, non dall'assistente) il conteggio scende
    const first = pending()[0];
    expect(h.run(approveRequest, { id: first.id, quantities: {} }, USER.admin).ok).toBe(true);
    const after = h.ask(USER.admin, "Quali richieste di materiale sono in attesa?");
    expect(kpi(after, "In attesa")).toBe(String(pending().length));
    expect(after.items.some((i) => i.id === first.id)).toBe(false);
  });

  it("5. le giacenze vengono lette senza modifiche", () => {
    const before = JSON.stringify(h.db.movements);
    const stockBefore = h.db.products.map((x) => getStock(h.db, x.id));
    deepFreeze(h.db);
    const low = h.ask(USER.admin, "Quali prodotti sono sotto la scorta minima?");
    const ware = h.ask(USER.luca, "Qual è la situazione del magazzino?");
    const expected = lowStockProducts(h.db);
    expect(kpi(low, "Sotto scorta")).toBe(String(expected.length));
    expect(low.items.map((i) => i.id)).toEqual(expected.map((x) => x.product.id).slice(0, low.items.length));
    expect(kpi(ware, "Sotto scorta")).toBe(String(expected.length));
    expect(JSON.stringify(h.db.movements)).toBe(before);
    expect(h.db.products.map((x) => getStock(h.db, x.id))).toEqual(stockBefore);
  });

  it("6. le registrazioni degli operai vengono conteggiate correttamente", () => {
    const activity = h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
    // 0018: il lavoro usa solo materiale affidato al cantiere (contesto «lavoro»).
    const siteWh = entrustToSite(h, activity.siteId!, p(1), 10);
    const input = (key: string): WorkEntryInput => ({
      activityId: activity.id,
      progress: 70,
      hours: 4,
      description: "Posati blocchi",
      materials: [{ productId: p(1), quantity: 4 }],
      warehouseId: siteWh,
      photos: [],
      notes: "",
      operationKey: key,
    });
    const pendingOf = (userId: string) => kpi(h.ask(userId, "Quali lavori degli operai sono ancora da verificare?"), "Da verificare");
    expect(pendingOf(USER.luca)).toBe("0");

    const r1 = h.run(registerWork, input("a1"), USER.giuseppe);
    const r2 = h.run(registerWork, input("a2"), USER.giuseppe);
    expect(r1.ok && r2.ok).toBe(true);
    expect(pendingOf(USER.luca)).toBe("2");
    expect(pendingOf(USER.admin)).toBe("2");
    expect(pendingOf(USER.andrea)).toBe("0"); // non è un suo cantiere

    const id1 = r1.ok ? r1.value.id : "";
    const id2 = r2.ok ? r2.value.id : "";
    h.run(confirmWorkEntry, { id: id1 }, USER.luca);
    h.run(requestWorkEntryCorrection, { id: id2, reason: "Ore da ricontrollare" }, USER.luca);
    const luca = h.ask(USER.luca, "Quali lavori degli operai sono ancora da verificare?");
    expect(kpi(luca, "Da verificare")).toBe("0");
    expect(kpi(luca, "In correzione dall'operaio")).toBe("1");
    expect(kpi(luca, "Confermati da usare nel rapportino")).toBe("1");

    const mine = h.ask(USER.giuseppe, "Come sono i miei lavori registrati?");
    expect(kpi(mine, "Confermati")).toBe("1");
    expect(kpi(mine, "Da correggere")).toBe("1");
    expect(mine.items[0]).toMatchObject({ id: id2, detail: "Da correggere: Ore da ricontrollare" });
  });

  it("7. le domande non supportate non producono risposte inventate", () => {
    for (const q of ["Che tempo farà domani?", "Qual è il fatturato del 2025?", "Chi vincerà il campionato?", "asdfgh", ""]) {
      const a = h.ask(USER.admin, q);
      expect(a.kind, q).toBe("unsupported");
      expect(a.kpis).toEqual([]);
      expect(a.items).toEqual([]);
      expect(a.summary).not.toMatch(/\d/);
      expect(a.suggestions.length).toBeGreaterThan(0);
    }
    // le richieste di azioni sono rifiutate: l'assistente è in sola lettura
    for (const q of ["Elimina il cantiere Villa Rossi", "Approva la richiesta RIC-2026-009", "Scarica 4 sacchi di cemento", "Conferma il lavoro LAV-2026-001"]) {
      const a = h.ask(USER.admin, q);
      expect(a.kind, q).toBe("read_only");
      expect(a.items).toEqual([]);
    }
    // nessun risultato: lo dichiara invece di inventare
    const empty = h.ask(USER.andrea, "Quali lavori degli operai sono ancora da verificare?");
    expect(empty.kind).toBe("empty");
    expect(empty.summary).toContain("Nessun");
  });

  it("8. l'assistente non modifica nessun dato", () => {
    const snapshot = JSON.stringify(h.db);
    deepFreeze(h.db); // qualunque scrittura lancerebbe un errore
    for (const userId of ALL_USERS) {
      const user = h.user(userId);
      welcomeMessage(h.db, user, NOW);
      for (const q of [...QUESTIONS, ...suggestedQuestions(user), "Elimina tutto", "domanda non prevista"]) answerQuestion(h.db, user, q, NOW);
    }
    expect(JSON.stringify(h.db)).toBe(snapshot);
  });

  it("9. il cambio di ruolo cambia le informazioni disponibili", () => {
    const q = "Quali attività sono in ritardo?";
    const admin = new Set(h.ask(USER.admin, q).items.map((i) => i.id));
    const luca = h.ask(USER.luca, q).items.map((i) => i.id);
    const giuseppe = h.ask(USER.giuseppe, q).items.map((i) => i.id);
    expect(admin.size).toBeGreaterThan(luca.length);
    expect(luca.every((id) => admin.has(id))).toBe(true);
    expect(giuseppe.every((id) => luca.includes(id))).toBe(true);
    // domande proposte diverse per ruolo
    expect(suggestedQuestions(h.user(USER.admin))).toContain("Quali richieste di materiale sono in attesa?");
    expect(suggestedQuestions(h.user(USER.giuseppe))).not.toContain("Quali richieste di materiale sono in attesa?");
    expect(welcomeMessage(h.db, h.user(USER.luca), NOW).summary).toContain("Ristrutturazione Villa Rossi");
    expect(welcomeMessage(h.db, h.user(USER.giuseppe), NOW).summary).not.toContain(h.db.organization.name);
    expect(h.ask(USER.giuseppe, "Quanti cantieri sono attivi?").kind).toBe("not_allowed");
    expect(h.ask(USER.admin, "Quanti cantieri sono attivi?").kind).toBe("answer");
    expect(SITE.villa).toBeTruthy();
  });
});
