import { describe, expect, it, vi } from "vitest";
import { AppStore, QUEUED_MESSAGE, type RemoteRepository } from "@/store/app-store";
import { createDemoDatabase } from "@/lib/seed/demo-seed";
import { defaultWarehouse, stockFromIndex, stockIndexOf } from "@/lib/domain/inventory";
import { registerConsumption } from "@/features/inventory/service";
import { saveReportDraft, submitReport } from "@/features/reports/service";
import { Outbox } from "@/store/outbox/outbox";
import type { DemoDatabase } from "@/types/domain";
import type { ReportInput } from "@/lib/validation/schemas";
import { FakeServer, freshIndexedDb } from "./helpers/outbox-fakes";
import { entrustToSite } from "./helpers/entrust";

const NOW = new Date("2026-12-10T08:00:00Z");
const base = createDemoDatabase(NOW);
const admin = base.users.find((u) => u.role === "admin")!;
const centralWh = defaultWarehouse(base)!;
const baseIndex = stockIndexOf({ movements: base.movements, stockLevels: base.stockLevels });
const product = base.products.find((p) => p.active && p.unit === "sacchi" && stockFromIndex(baseIndex, p.id, centralWh.id) >= 4)!;
const site = base.sites.find((s) => !s.deletedAt && s.status === "attivo")!;
// 0017: si consuma solo dal materiale affidato. Il seed del test affida 4 unità al magazzino del cantiere.
const seed = (() => {
  const box = { db: base };
  let n = 0;
  const run: Parameters<typeof entrustToSite>[0]["run"] = (action, input, userId) => {
    const res = action(box.db, input, { user: box.db.users.find((u) => u.id === (userId ?? admin.id))!, now: NOW, newId: () => `seed-${++n}` });
    if (res.ok) box.db = res.db;
    return res;
  };
  entrustToSite({ get db() { return box.db; }, run }, site.id, product.id, 4);
  return box.db;
})();
const mainWh = seed.warehouses.find((w) => w.kind === "cantiere" && w.siteId === site.id && w.active)!;
const stock = stockFromIndex(stockIndexOf({ movements: seed.movements, stockLevels: seed.stockLevels }), product.id, mainWh.id);
const user = seed.employees.find((e) => e.status === "attivo" && e.siteId === site.id)!;
let k = 0;
const opKey = () => `10000000-0000-4000-8000-${String(++k).padStart(12, "0")}`;

function setup() {
  const server = new FakeServer();
  const idb = freshIndexedDb();
  const refresh = vi.fn(async (): Promise<DemoDatabase> => seed);
  const repo: RemoteRepository = {
    load: vi.fn(async () => ({ status: "ok" as const, db: seed })),
    refresh,
    clear: vi.fn(async () => undefined),
    writer: () => server,
  };
  let outbox: Outbox | null = null;
  const store = new AppStore({
    mode: "supabase",
    createRemote: () => repo,
    storage: () => null,
    autoRefresh: false,
    createOutbox: (deps) => (outbox = new Outbox({ ...deps, storage: idb.storage(), locks: null, persist: null, autoRetry: false })),
  });
  return { server, store, refresh, outbox: () => outbox! };
}

const consumption = (quantity: number) => ({
  values: { siteId: site.id, warehouseId: mainWh.id, productId: product.id, quantity, note: "", employeeId: user.id },
  operationKey: opKey(),
});

describe("dispatchRemote con la coda offline", () => {
  it("senza campo: «in coda», mai «Registrato», nessun dato mostrato come registrato", async () => {
    const { server, store } = setup();
    await store.init(admin);
    server.mode = "offline";
    const before = store.getState().db;
    const res = await store.dispatchRemote(registerConsumption, consumption(1));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.queued).toBe(true);
    expect(res.message).toBe(QUEUED_MESSAGE);
    expect(store.getState().db).toBe(before);
    expect(store.getOutboxState()).toMatchObject({ pending: 1, rejected: 0 });
    expect(server.movementCount()).toBe(0);
  });

  it("online: confermato dal server, tolto dalla coda e dati riletti", async () => {
    const { server, store, refresh } = setup();
    await store.init(admin);
    const res = await store.dispatchRemote(registerConsumption, consumption(1));
    expect(res.ok && !res.queued).toBe(true);
    expect(server.movementCount()).toBe(1);
    expect(store.getOutboxState().entries).toHaveLength(0);
    expect(refresh).toHaveBeenCalled();
  });

  it("due consumi senza campo si validano sulla stessa giacenza (le voci in coda contano)", async () => {
    const { server, store } = setup();
    await store.init(admin);
    server.mode = "offline";
    const first = await store.dispatchRemote(registerConsumption, consumption(stock - 1));
    expect(first.ok).toBe(true);
    const second = await store.dispatchRemote(registerConsumption, consumption(2));
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error).toMatch(/disponibil|giacenza|insufficiente|ce ne sono/i);
    expect(store.getOutboxState().pending).toBe(1);
  });

  it("rifiutato dal server: errore per il modulo e voce tra le rifiutate (non si perde chiudendo il modulo)", async () => {
    const { server, store } = setup();
    await store.init(admin);
    server.stock.set(product.id, 0);
    const res = await store.dispatchRemote(registerConsumption, consumption(1));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/Giacenza insufficiente/);
    expect(store.getOutboxState()).toMatchObject({ rejected: 1, pending: 0 });
  });

  it("«salva e invia» del rapportino senza campo: entrambi in coda, poi partono in ordine", async () => {
    const { server, store, outbox } = setup();
    await store.init(admin);
    const employee = seed.employees.find((e) => e.status === "attivo")!;
    const reportId = "20000000-0000-4000-8000-000000000001";
    const values: ReportInput = {
      siteId: site.id,
      date: "2026-12-10",
      weather: "sereno",
      temperature: null,
      workers: [{ employeeId: employee.id, hours: 8 }],
      works: [{ id: "20000000-0000-4000-8000-000000000002", description: "Getto solaio", activityId: null, quantity: null, unit: "" }],
      materials: [],
      problems: "",
      delays: "",
      incident: { occurred: false, description: "" },
      notes: "",
      photoIds: [],
    };
    server.mode = "offline";
    const saved = await store.dispatchRemote(saveReportDraft, { newId: reportId, values, photos: [] }, undefined, { operationKey: opKey() });
    expect(saved.ok && saved.queued).toBe(true);
    const sent = await store.dispatchRemote(submitReport, { id: reportId }, undefined, { operationKey: opKey() });
    expect(sent.ok && sent.queued).toBe(true);
    expect(store.getOutboxState().pending).toBe(2);
    server.calls.length = 0;
    server.mode = "online";
    await outbox().retryNow();
    expect(server.calls.map((c) => c.name)).toEqual(["save_daily_report_with_work", "submit_daily_report_once"]);
    expect(store.getOutboxState().entries).toHaveLength(0);
  });
});
