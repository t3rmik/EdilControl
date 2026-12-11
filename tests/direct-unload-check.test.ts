import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import type { DemoDatabase, DemoUser, ReportMaterialLine } from "@/types/domain";
import type { Action, ActionContext } from "@/lib/domain/core";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { getStock } from "@/lib/domain/inventory";
import { registerConsumption } from "@/features/inventory/service";
import { saveReportDraft, submitReport } from "@/features/reports/service";
import { directUnloadOverlaps } from "@/features/reports/direct-unload-check";
import type { ReportInput } from "@/lib/validation/schemas";
import { EMP, SITE, USER, p } from "@/lib/seed/ids";
import { entrustToSite } from "./helpers/entrust";

/**
 * Avviso di possibile doppio scarico tra «Materiale usato» e rapportino.
 * Scenario: il capocantiere scarica 4 sacchi di cemento con «Materiale usato» e poi
 * compila il rapportino dello stesso giorno sullo stesso cantiere.
 * 0017: il materiale si consuma solo dopo l'affidamento al magazzino del cantiere; la riga del rapportino è «affidato».
 */

const NOW = new Date("2026-12-03T10:00:00");
const TODAY = "2026-12-03";
const CEMENTO = p(1);
const SABBIA = p(5);
let counter = 0;

function harness() {
  let db: DemoDatabase = createDemoDatabase(NOW);
  const user = (id: string) => db.users.find((u) => u.id === id) as DemoUser;
  const ctx = (userId: string, now = NOW): ActionContext => ({ user: user(userId), now, newId: () => `id-${++counter}` });
  return {
    get db() {
      return db;
    },
    run<I, T>(action: Action<I, T>, input: I, userId: string, now = NOW) {
      const res = action(db, input, ctx(userId, now));
      if (res.ok) db = res.db;
      return res;
    },
  };
}

let villaWh = "";
let capWh = "";
const line = (over: Partial<ReportMaterialLine> = {}): ReportMaterialLine => ({
  id: `mat-${++counter}`,
  productId: CEMENTO,
  quantity: 4,
  source: "affidato",
  warehouseId: villaWh,
  employeeId: EMP.giuseppe,
  movementId: null,
  ...over,
});

const reportValues = (materials: ReportMaterialLine[], over: Partial<ReportInput> = {}): ReportInput => ({
  siteId: SITE.villa,
  date: TODAY,
  weather: "sereno",
  temperature: null,
  workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
  works: [{ id: `work-${++counter}`, description: "Getto massetto bagno", activityId: null, quantity: null, unit: "" }],
  materials,
  problems: "",
  delays: "",
  incident: { occurred: false, description: "" },
  notes: "",
  photoIds: [],
  ...over,
});

describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
  let h: ReturnType<typeof harness>;
  const consume = (over: { productId?: string; siteId?: string; quantity?: number } = {}, now = NOW) => {
    const res = h.run(
      registerConsumption,
      {
        values: { siteId: over.siteId ?? SITE.villa, warehouseId: over.siteId === SITE.capannone ? capWh : villaWh, productId: over.productId ?? CEMENTO, quantity: over.quantity ?? 4, note: "" },
        operationKey: `cons-${++counter}`,
      },
      USER.luca,
      now,
    );
    expect(res.ok).toBe(true);
  };

  beforeEach(() => {
    h = harness();
    villaWh = entrustToSite(h, SITE.villa, CEMENTO, 20);
    entrustToSite(h, SITE.villa, SABBIA, 10);
    capWh = entrustToSite(h, SITE.capannone, CEMENTO, 10);
  });

  it("nessun avviso senza scarichi «Materiale usato» nello stesso giorno (dati demo)", () => {
    // Nei dati demo esiste uno scarico «Materiale usato» di cemento sulla villa, ma in un altro giorno.
    expect(h.db.movements.some((m) => m.sourceType === "consumo" && m.productId === CEMENTO && m.siteId === SITE.villa)).toBe(true);
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
  });

  it("segnala la riga «Materiale affidato» con stesso prodotto, cantiere e giorno", () => {
    consume();
    const l = line();
    const res = directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] });
    expect(res.get(l.id)).toEqual({ quantity: 4, count: 1 });
  });

  it("somma più scarichi dello stesso prodotto nello stesso giorno", () => {
    consume({ quantity: 4 });
    consume({ quantity: 2 }, new Date("2026-12-03T16:30:00"));
    const l = line();
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] }).get(l.id)).toEqual({ quantity: 6, count: 2 });
  });

  it("nessun falso avviso per un prodotto diverso", () => {
    consume({ productId: SABBIA });
    const cemento = line();
    const sabbia = line({ productId: SABBIA });
    const res = directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [cemento, sabbia] });
    expect(res.has(cemento.id)).toBe(false);
    expect(res.has(sabbia.id)).toBe(true);
  });

  it("nessun falso avviso per un cantiere diverso", () => {
    consume({ siteId: SITE.capannone });
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
    expect(directUnloadOverlaps(h.db, { siteId: SITE.capannone, date: TODAY, materials: [line({ warehouseId: capWh })] }).size).toBe(1);
  });

  it("nessun falso avviso per date diverse, anche a cavallo della mezzanotte", () => {
    consume({}, new Date("2026-12-02T23:50:00"));
    consume({}, new Date("2026-12-04T00:10:00"));
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: "2026-12-02", materials: [line()] }).size).toBe(1);
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: "2026-12-04", materials: [line()] }).size).toBe(1);
  });

  it("nessun avviso per righe «Già presente in cantiere», già scaricate o senza prodotto", () => {
    consume();
    const materials = [line({ source: "cantiere", warehouseId: null }), line({ movementId: "mov-già-registrato" }), line({ productId: "" })];
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials }).size).toBe(0);
  });

  it("ignora gli scarichi che non vengono da «Materiale usato» (consegne, rapportini)", () => {
    // Un rapportino inviato oggi scarica 4 sacchi: non è «Materiale usato», quindi nessun avviso su un secondo rapportino.
    const saved = h.run(saveReportDraft, { values: reportValues([line()]), photos: [] }, USER.luca);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(h.run(submitReport, { id: saved.value.id }, USER.luca).ok).toBe(true);
    expect(h.db.movements.some((m) => m.sourceType === "rapportino" && m.productId === CEMENTO && m.siteId === SITE.villa)).toBe(true);
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
  });

  it("non modifica il database", () => {
    consume();
    const before = JSON.stringify(h.db);
    directUnloadOverlaps(Object.freeze(h.db), { siteId: SITE.villa, date: TODAY, materials: Object.freeze([line()]) });
    expect(JSON.stringify(h.db)).toBe(before);
  });

  it("con «Già presente in cantiere» l'invio del rapportino non genera un secondo movimento", () => {
    const stock0 = getStock(h.db, CEMENTO, villaWh);
    consume();
    const afterConsumption = h.db.movements.length;
    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 4);

    // Riga inizialmente «Dal magazzino»: l'avviso compare; l'utente sceglie «Già presente in cantiere».
    const l = line();
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] }).has(l.id)).toBe(true);
    const chosen = { ...l, source: "cantiere" as const };
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [chosen] }).size).toBe(0);

    const saved = h.run(saveReportDraft, { values: reportValues([chosen]), photos: [] }, USER.luca);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    const sent = h.run(submitReport, { id: saved.value.id }, USER.luca);
    expect(sent.ok).toBe(true);
    if (sent.ok) expect(sent.value.movements).toBe(0);
    expect(h.db.movements.length).toBe(afterConsumption);
    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 4);
  });

  it("se l'utente lascia «Materiale affidato» il comportamento resta quello attuale (secondo scarico)", () => {
    const stock0 = getStock(h.db, CEMENTO, villaWh);
    consume();
    const saved = h.run(saveReportDraft, { values: reportValues([line()]), photos: [] }, USER.luca);
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(h.run(submitReport, { id: saved.value.id }, USER.luca).ok).toBe(true);
    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 8);
  });

  it("le righe storiche «Dal magazzino» non ancora scaricate restano segnalate", () => {
    consume();
    const l = line({ source: "magazzino", warehouseId: null, employeeId: null });
    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] }).has(l.id)).toBe(true);
  });

  it("il form del rapportino usa il controllo e cambia la provenienza solo su azione esplicita", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/components/rapportini/report-form.tsx", import.meta.url)), "utf8");
    expect(src).toContain("directUnloadOverlaps(db, { siteId, date: reportDate, materials: watchedMaterials ?? [] })");
    // L'unico punto che imposta "cantiere" dall'avviso è il pulsante (onClick), mai un effetto automatico.
    const sets = src.match(/setValue\(`materials\.\$\{i\}\.source`, "cantiere"[^)]*\)/g) ?? [];
    expect(sets).toHaveLength(1);
    expect(src).toMatch(/onClick=\{\(\) => setValue\(`materials\.\$\{i\}\.source`, "cantiere"/);
  });
});
