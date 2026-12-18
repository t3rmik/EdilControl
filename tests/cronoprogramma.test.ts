import { describe, expect, it } from "vitest";
import type { Activity } from "@/types/domain";
import {
  EMPTY_FILTERS,
  activeFilterCount,
  barPlacement,
  buildAxis,
  filterActivities,
  isActivityLate,
  overlapsRange,
  shortcutRange,
} from "@/features/activities/schedule";

const NOW = new Date(2026, 11, 18, 10, 0, 0); // 18/12/2026

function act(id: string, startDate: string, dueDate: string, extra: Partial<Activity> = {}): Activity {
  return {
    id, siteId: "s", title: id, category: "", description: "", assigneeId: "e1", startDate, dueDate,
    status: "in_corso", priority: "media", progress: 0, plannedHours: 0, actualHours: 0, notes: "",
    createdAt: "", updatedAt: "", ...extra,
  };
}

const LIST = [
  act("a", "2026-11-01", "2026-11-30"),
  act("b", "2026-12-10", "2026-12-18"),
  act("c", "2026-12-18", "2027-01-20", { assigneeId: null, priority: "alta" }),
  act("d", "2027-02-01", "2027-03-01", { status: "da_iniziare", assigneeId: "e2" }),
  act("e", "2026-10-01", "2026-10-31", { status: "completata", progress: 100 }),
];

describe("cronoprogramma: intervallo di date", () => {
  it("restituisce solo le attività che si sovrappongono (estremi inclusi)", () => {
    const ids = (from: string, to: string) => filterActivities(LIST, { ...EMPTY_FILTERS, range: { from, to } }, NOW).map((a) => a.id);
    expect(ids("2026-12-01", "2026-12-31")).toEqual(["b", "c"]);
    expect(ids("2026-11-30", "2026-11-30")).toEqual(["a"]); // tocca la fine di a
    expect(ids("2026-12-01", "2026-12-09")).toEqual([]); // nessuna
    expect(ids("2027-01-01", "")).toEqual(["c", "d"]); // solo «Dal»
    expect(ids("", "2026-10-15")).toEqual(["e"]); // solo «Al»
    expect(ids("", "")).toHaveLength(5);
  });

  it("overlapsRange: attività che contiene l'intervallo e intervallo che la contiene", () => {
    expect(overlapsRange(act("x", "2026-01-01", "2026-12-31"), { from: "2026-06-01", to: "2026-06-02" })).toBe(true);
    expect(overlapsRange(act("x", "2026-06-01", "2026-06-02"), { from: "2026-01-01", to: "2026-12-31" })).toBe(true);
  });
});

describe("cronoprogramma: scorciatoie", () => {
  it("Oggi", () => expect(shortcutRange("oggi", NOW)).toEqual({ from: "2026-12-18", to: "2026-12-18" }));
  it("Prossimi 30 giorni = oggi + 29", () => expect(shortcutRange("30g", NOW)).toEqual({ from: "2026-12-18", to: "2027-01-16" }));
  it("Questo mese", () => expect(shortcutRange("mese", NOW)).toEqual({ from: "2026-12-01", to: "2026-12-31" }));
  it("Questo mese a febbraio non bisestile", () => expect(shortcutRange("mese", new Date(2027, 1, 10))).toEqual({ from: "2027-02-01", to: "2027-02-28" }));
  it("Tutto toglie ogni limite", () => expect(shortcutRange("tutto", NOW)).toEqual({ from: "", to: "" }));
});

describe("cronoprogramma: in ritardo", () => {
  it("non completata con scadenza passata", () => expect(isActivityLate(act("x", "2026-12-01", "2026-12-17"), NOW)).toBe(true));
  it("la scadenza di oggi non è in ritardo", () => expect(isActivityLate(act("x", "2026-12-01", "2026-12-18"), NOW)).toBe(false));
  it("completata non è mai in ritardo", () => expect(isActivityLate(act("x", "2026-01-01", "2026-01-02", { status: "completata" }), NOW)).toBe(false));
  it("bloccata e da iniziare scadute sono in ritardo", () => {
    expect(isActivityLate(act("x", "2026-01-01", "2026-01-02", { status: "bloccata" }), NOW)).toBe(true);
    expect(isActivityLate(act("x", "2026-01-01", "2026-01-02", { status: "da_iniziare" }), NOW)).toBe(true);
  });
});

describe("cronoprogramma: filtri combinabili", () => {
  it("responsabile, stato, priorità", () => {
    const f = (p: Partial<typeof EMPTY_FILTERS>) => filterActivities(LIST, { ...EMPTY_FILTERS, ...p }, NOW).map((a) => a.id);
    expect(f({ assignee: "e1" })).toEqual(["a", "b", "e"]);
    expect(f({ assignee: "none" })).toEqual(["c"]);
    expect(f({ status: "in_ritardo" })).toEqual(["a"]);
    expect(f({ status: "completata" })).toEqual(["e"]);
    expect(f({ priority: "alta" })).toEqual(["c"]);
    expect(f({ assignee: "e1", status: "in_corso", range: { from: "2026-12-01", to: "" } })).toEqual(["b"]);
  });
  it("conta i filtri attivi e Azzera li riporta a zero", () => {
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...EMPTY_FILTERS, assignee: "e1", range: { from: "2026-01-01", to: "" } })).toBe(2);
  });
});

describe("cronoprogramma: asse", () => {
  it("copre tutto il periodo delle attività (anche 6 mesi)", () => {
    const axis = buildAxis(LIST, { from: "", to: "" });
    expect(axis).toEqual({ start: "2026-10-01", days: 152 });
  });
  it("l'intervallo scelto restringe l'asse e ritaglia le barre", () => {
    const axis = buildAxis(LIST, { from: "2026-12-01", to: "2026-12-31" })!;
    expect(axis.days).toBe(31);
    expect(barPlacement(LIST[2], axis)).toEqual({ offset: 17, span: 14 });
    expect(barPlacement(LIST[0], axis)).toBeNull();
  });
  it("nessuna attività, nessun asse", () => expect(buildAxis([], { from: "", to: "" })).toBeNull());
});
