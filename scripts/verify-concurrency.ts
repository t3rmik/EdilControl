/**
 * Concorrenza su PostgreSQL 16 REALE (non PGlite: PGlite ha una sola connessione).
 *
 * Crea un cluster temporaneo (initdb) con le stesse migrazioni, gli stub di
 * auth/storage di db:verify e il seed dimostrativo, poi apre più sessioni psql
 * in parallelo. Se i binari di PostgreSQL 16 mancano, si ferma con un avviso
 * (codice 2): la verifica NON risulta eseguita.
 *
 * Scenari (pacchetto 7a, migrazione 0017):
 *   1. due invii di rapportino sullo stesso articolo e magazzino temporaneo, con
 *      totale oltre la giacenza: il secondo attende il lock e riceve EC_GIACENZA;
 *      la giacenza non scende mai sotto zero;
 *   2. reinvio concorrente dello stesso rapportino con quantità ridotta: un solo reso;
 *   3. regolarizzazioni concorrenti: stessa chiave con destinazione diversa → EC_CHIAVE;
 *      chiavi diverse sulla stessa riga → un solo reso;
 *   4. register_stock_operation con la stessa chiave e contenuti diversi → EC_CHIAVE;
 *   5. assign_and_consume con la stessa chiave: un'operazione, l'altra «duplicato»;
 *   6. carico misto da più sessioni (invii, affida e consuma, operazioni): nessun
 *      deadlock (40P01), giacenze mai negative; ordine dei lock dichiarato
 *      (`lav:` prima di `mov:`) controllato sul catalogo.
 *
 * Scenari (pacchetto 7b, migrazione 0018):
 *   7. doppio collegamento concorrente dello stesso lavoro a due rapportini: uno riesce,
 *      l'altro attende `lav:` e riceve EC_STATO; il suo rapportino non viene creato;
 *   8. retry concorrente dello stesso salvataggio atomico: un effetto, l'altro «duplicato»;
 *   9. retry concorrente della stessa chiave evento (conferma) e della stessa registrazione:
 *      un solo evento, un solo lavoro;
 *  10. ordine dei lock dal vivo: con `lav:` tenuto da un salvataggio, un invio (`mov:`) non
 *      attende, una registrazione di lavoro sì; carico misto lavori + invii senza deadlock.
 *
 * Uso:  npx tsx scripts/verify-concurrency.ts
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { SUPABASE_DEFAULT_GRANTS, SUPABASE_STUBS, migrationFiles, readMigration } from "./lib/pglite-supabase";

const BIN = process.env.PG16_BIN ?? "/usr/lib/postgresql/16/bin";
const PORT = 54917;
const ORG = "de000000-0012-4000-8000-000000000001";
const SITE_VILLA = "de000000-0003-4000-8000-000000000001";
const WH_CENTRAL = "de000000-0005-4000-8000-000000000001";
const WH_DEPOSITO = "de000000-0005-4000-8000-000000000002";
const EMP_GIUSEPPE = "de000000-0002-4000-8000-000000000003";
const EMP_DAVIDE = "de000000-0002-4000-8000-000000000006";
const USERS = {
  admin: { auth: "a0000000-0000-4000-8000-000000000001", profile: "de000000-0001-4000-8000-000000000001" },
  luca: { auth: "a0000000-0000-4000-8000-000000000002", profile: "de000000-0001-4000-8000-000000000002" },
  giuseppe: { auth: "a0000000-0000-4000-8000-000000000004", profile: "de000000-0001-4000-8000-000000000004" },
  // Titolare di un'organizzazione di prova senza magazzino principale (scenario 11, 0019).
  orgc: { auth: "c0000000-0000-4000-8000-0000000000aa", profile: "c0000000-0000-4000-8000-0000000000ab" },
} as const;
const ORG_C = "c0000000-0000-4000-8000-000000000001";
const ACT_GIUSEPPE = "de000000-0007-4000-8000-000000000003";
type Who = keyof typeof USERS | null;

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
}

if (!existsSync(join(BIN, "initdb"))) {
  console.warn(`PostgreSQL 16 non trovato in ${BIN}: verifica di concorrenza NON eseguita.`);
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), "edil-pg16-"));
const asRoot = process.getuid?.() === 0;
const runPg = (cmd: string, args: string[]) => {
  const r = asRoot ? spawnSync("runuser", ["-u", "postgres", "--", join(BIN, cmd), ...args], { encoding: "utf8" })
    : spawnSync(join(BIN, cmd), args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr || r.stdout}`);
  return r.stdout;
};

type Run = { code: number; out: string; err: string; ms: number };
/** Una sessione psql: esegue lo script e termina. `who` imposta utente e ruolo API come in db:verify. */
function psql(sql: string, who: Who = null, delayMs = 0): Promise<Run> {
  const prefix = who
    ? `do $$ begin perform set_config('request.jwt.claim.sub', '${USERS[who].auth}', false); end $$;\nset role authenticated;\n`
    : "";
  return new Promise((resolve) => {
    setTimeout(() => {
      const t0 = Date.now();
      const p = spawn("psql", ["-X", "-q", "-t", "-A", "-v", "ON_ERROR_STOP=1", "-h", dir, "-p", String(PORT), "-U", "postgres", "-d", "edil"], {
        env: { ...process.env, PGOPTIONS: "-c client_min_messages=warning" },
      });
      let out = "";
      let err = "";
      p.stdout.on("data", (d) => (out += d));
      p.stderr.on("data", (d) => (err += d));
      p.on("close", (code) => resolve({ code: code ?? -1, out: out.trim(), err: err.trim(), ms: Date.now() - t0 }));
      p.stdin.end(prefix + sql);
    }, delayMs);
  });
}
const ok = async (sql: string, who: Who = null) => {
  const r = await psql(sql, who);
  if (r.code !== 0) throw new Error(`${sql.slice(0, 120)}… → ${r.err}`);
  return r.out;
};
const ecode = (r: Run) => (r.code === 0 ? "ok" : (/(EC_[A-Z]+|deadlock detected)/.exec(r.err)?.[1] ?? r.err));
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const stockSql = (wh: string, sku = "CEM-001") =>
  `select (coalesce(sum(case when m.to_warehouse_id = '${wh}' then m.quantity end), 0) - coalesce(sum(case when m.from_warehouse_id = '${wh}' then m.quantity end), 0))::text
     from stock_movements m join products p on p.id = m.product_id where p.organization_id = '${ORG}' and p.sku = '${sku}';`;
const stock = async (wh: string) => Number(await ok(stockSql(wh)));
const negatives = async () => Number(await ok(`
  select count(*) from (select product_id, w, sum(q) from (
    select product_id, to_warehouse_id w, quantity q from stock_movements where to_warehouse_id is not null
    union all select product_id, from_warehouse_id, -quantity from stock_movements where from_warehouse_id is not null) x
    group by product_id, w having sum(q) < 0) y;`));

async function main() {
  console.log(`Cluster PostgreSQL 16 temporaneo in ${dir}`);
  if (asRoot) spawnSync("chown", ["-R", "postgres:postgres", dir]);
  runPg("initdb", ["-D", join(dir, "data"), "-U", "postgres", "--auth=trust", "-E", "UTF8", "--locale=C.UTF-8"]);
  runPg("pg_ctl", ["-D", join(dir, "data"), "-o", `-p ${PORT} -k ${dir} -c listen_addresses='' -c deadlock_timeout=200ms`, "-w", "-l", join(dir, "log.txt"), "start"]);
  const created = spawnSync("psql", ["-X", "-q", "-h", dir, "-p", String(PORT), "-U", "postgres", "-d", "postgres", "-c", "create database edil"], { encoding: "utf8" });
  if (created.status !== 0) throw new Error(created.stderr);
  console.log(`PostgreSQL ${await ok("show server_version;")}`);

  // Schema come in db:verify: stub Supabase, privilegi predefiniti, migrazioni, seed, account collegati.
  await ok(SUPABASE_STUBS);
  await ok(SUPABASE_DEFAULT_GRANTS);
  for (const f of migrationFiles()) await ok(readMigration(f));
  await ok(readFileSync(join(process.cwd(), "supabase", "seed.sql"), "utf8"));
  await ok(`insert into organizations (id, name) values ('${ORG_C}', 'Impresa C (prova)');
    insert into profiles (id, organization_id, full_name, role) values ('${USERS.orgc.profile}', '${ORG_C}', 'Titolare impresa C', 'admin');`);
  for (const u of Object.values(USERS)) {
    await ok(`insert into auth.users (id) values ('${u.auth}'); update profiles set user_id = '${u.auth}' where id = '${u.profile}';`);
  }
  check(`${migrationFiles().length} migrazioni e seed applicati su PostgreSQL 16`, true);

  // Dati di prova (inventati): squadre temporanee con giacenza, persone del seed dimostrativo.
  const squad = async (code: string, resp: string, qty: number) => {
    const id = await ok(`select public.create_warehouse(${q(JSON.stringify({ name: `Squadra ${code} (concorrenza)`, code, kind: "squadra", responsible_employee_id: resp }))}::jsonb)::text;`, "admin");
    await ok(`do $$ begin perform set_config('request.jwt.claim.sub', '', false); end $$;
      select public._post_movement('${ORG}', jsonb_build_object('product_id', p.id::text, 'quantity', ${qty}, 'type', 'affidamento',
        'from_warehouse_id', '${WH_CENTRAL}', 'to_warehouse_id', '${id}', 'employee_id', '${resp}', 'source_type', 'manuale',
        'reason', 'Affidamento di prova', 'operation_key', 'concorrenza:' || gen_random_uuid()::text))
        from products p where p.organization_id = '${ORG}' and p.sku = 'CEM-001';`);
    return id;
  };
  const productCem = await ok(`select id::text from products where organization_id = '${ORG}' and sku = 'CEM-001';`);
  const reportBody = (id: string, lines: { id: string; wh: string; q: number }[]) => JSON.stringify({
    id, site_id: SITE_VILLA, date: "2026-12-04", weather: "sereno", temperature: "4", problems: "", delays: "", notes: "Concorrenza",
    incident: { occurred: false, description: "" }, workers: [{ employee_id: EMP_GIUSEPPE, hours: "8" }],
    works: [{ id: randomUUID(), description: "Posa", activity_id: null, quantity: "1", unit: "m²" }],
    materials: lines.map((l) => ({ id: l.id, product_id: productCem, quantity: String(l.q), source: "affidato", warehouse_id: l.wh, employee_id: EMP_GIUSEPPE })),
  });
  const saveReport = (id: string, lines: { id: string; wh: string; q: number }[]) => ok(`select public.save_daily_report(${q(reportBody(id, lines))}::jsonb);`, "luca");
  const rejectReopen = async (r: string) => {
    await ok(`select public.review_daily_report('${r}', 'respingi', 'Concorrenza');`, "admin");
    await ok(`select public.reopen_daily_report('${r}');`, "luca");
  };
  const hold = (sql: string, ms = 1500) => `begin;\n${sql}\nselect pg_sleep(${ms / 1000});\ncommit;`;

  // 1. Scarichi concorrenti oltre la giacenza ------------------------------------------------
  console.log("\n1. Due invii sullo stesso articolo e magazzino temporaneo, oltre la giacenza");
  const sq1 = await squad("CONC-1", EMP_GIUSEPPE, 5);
  const ra = randomUUID();
  const rb = randomUUID();
  await saveReport(ra, [{ id: randomUUID(), wh: sq1, q: 4 }]);
  await saveReport(rb, [{ id: randomUUID(), wh: sq1, q: 4 }]);
  const [a1, b1] = await Promise.all([psql(hold(`select public.submit_daily_report('${ra}');`), "luca"), psql(`select public.submit_daily_report('${rb}');`, "luca", 300)]);
  check("il primo invio riesce, il secondo attende il lock e riceve EC_GIACENZA", ecode(a1) === "ok" && ecode(b1) === "EC_GIACENZA" && b1.ms >= 900,
    `${ecode(a1)} / ${ecode(b1)} dopo ${b1.ms} ms`);
  check("giacenza della squadra = 1, mai negativa; il secondo rapportino resta bozza",
    (await stock(sq1)) === 1 && (await negatives()) === 0 && (await ok(`select status from daily_reports where id = '${rb}';`)) === "bozza");

  // 2. Reinvio concorrente con quantità ridotta ----------------------------------------------
  console.log("\n2. Reinvio concorrente dello stesso rapportino con quantità ridotta");
  const sq2 = await squad("CONC-2", EMP_GIUSEPPE, 10);
  const rc = randomUUID();
  const lc = randomUUID();
  await saveReport(rc, [{ id: lc, wh: sq2, q: 4 }]);
  await ok(`select public.submit_daily_report('${rc}');`, "luca");
  await rejectReopen(rc);
  await saveReport(rc, [{ id: lc, wh: sq2, q: 1 }]);
  const [a2, b2] = await Promise.all([psql(hold(`select public.submit_daily_report('${rc}');`), "luca"), psql(`select public.submit_daily_report('${rc}');`, "luca", 300)]);
  const resi2 = Number(await ok(`select count(*) from stock_movements where source_id = '${rc}' and type = 'reso_cantiere';`));
  check("un invio registra il reso, l'altro attende e trova il rapportino già inviato (EC_STATO)", ecode(a2) === "ok" && ecode(b2) === "EC_STATO", `${ecode(a2)} / ${ecode(b2)}`);
  check("un solo reso, verso l'origine: giacenza della squadra 10 − 4 + 3 = 9", resi2 === 1 && (await stock(sq2)) === 9, `${resi2} resi, giacenza ${await stock(sq2)}`);

  // 3. Regolarizzazioni concorrenti ---------------------------------------------------------
  console.log("\n3. Regolarizzazioni concorrenti (origine chiusa)");
  const sq3 = await squad("CONC-3", EMP_GIUSEPPE, 2);
  const rd = randomUUID();
  const ld = randomUUID();
  await saveReport(rd, [{ id: ld, wh: sq3, q: 2 }]);
  await ok(`select public.submit_daily_report('${rd}');`, "luca");
  await ok(`select public.close_warehouse('${sq3}');`, "admin");
  await rejectReopen(rd);
  await saveReport(rd, []);
  const regSql = (key: string, to: string) =>
    `select public.regularize_report_return(${q(JSON.stringify({ operation_key: key, report_id: rd, line_id: ld, to_warehouse_id: to, quantity: 2, reason: "Squadra sciolta (prova)" }))}::jsonb);`;
  const k3 = randomUUID();
  const [a3, b3] = await Promise.all([psql(hold(regSql(k3, WH_CENTRAL)), "admin"), psql(regSql(k3, WH_DEPOSITO), "admin", 300)]);
  check("stessa chiave, destinazione diversa: la prima registra, la seconda attende e riceve EC_CHIAVE", ecode(a3) === "ok" && ecode(b3) === "EC_CHIAVE", `${ecode(a3)} / ${ecode(b3)}`);
  const again3 = await psql(regSql(k3, WH_CENTRAL), "admin");
  check("stessa chiave e stesso contenuto, dopo: duplicato", ecode(again3) === "ok" && /"duplicate": true/.test(again3.out), again3.out || again3.err);
  // Chiavi diverse sulla stessa riga: un'altra riga con origine chiusa.
  const sq4 = await squad("CONC-4", EMP_GIUSEPPE, 3);
  const re = randomUUID();
  const le = randomUUID();
  await saveReport(re, [{ id: le, wh: sq4, q: 3 }]);
  await ok(`select public.submit_daily_report('${re}');`, "luca");
  await ok(`select public.close_warehouse('${sq4}');`, "admin");
  await rejectReopen(re);
  await saveReport(re, []);
  const regE = (key: string) =>
    `select public.regularize_report_return(${q(JSON.stringify({ operation_key: key, report_id: re, line_id: le, to_warehouse_id: WH_CENTRAL, quantity: 3, reason: "Squadra sciolta (prova)" }))}::jsonb);`;
  const [a4, b4] = await Promise.all([psql(hold(regE(randomUUID())), "admin"), psql(regE(randomUUID()), "admin", 300)]);
  const resi4 = Number(await ok(`select count(*) from stock_movements where source_id = '${re}' and type = 'reso_cantiere';`));
  check("chiavi diverse sulla stessa riga: un solo reso (la seconda trova il netto già allineato: EC_STATO)",
    ecode(a4) === "ok" && ecode(b4) === "EC_STATO" && resi4 === 1, `${ecode(a4)} / ${ecode(b4)}, ${resi4} resi`);
  const sub4 = await psql(`select public.submit_daily_report('${re}');`, "luca");
  check("reinvio dopo la regolarizzazione: nessun movimento", ecode(sub4) === "ok" && sub4.out.split("\n").pop() === "0", sub4.out || sub4.err);

  // 4. Operazioni con la stessa chiave e contenuti diversi ---------------------------------------
  console.log("\n4. register_stock_operation: stessa chiave, contenuti diversi");
  const k5 = randomUUID();
  const opSql = (note: string) => `select public.register_stock_operation(${q(JSON.stringify({ kind: "carico", operation_key: k5, to_warehouse_id: WH_CENTRAL, note,
    lines: [{ product_id: productCem, quantity: 1 }] }))}::jsonb);`;
  const [a5, b5] = await Promise.all([psql(hold(opSql("Nota A")), "admin"), psql(opSql("Nota B"), "admin", 300)]);
  const ops5 = Number(await ok(`select count(*) from stock_operations where operation_key = 'op:${k5}';`));
  check("la prima registra, la seconda attende e riceve EC_CHIAVE; una sola operazione", ecode(a5) === "ok" && ecode(b5) === "EC_CHIAVE" && ops5 === 1, `${ecode(a5)} / ${ecode(b5)}, ${ops5}`);

  // 5. Affida e consuma con la stessa chiave ------------------------------------------------------
  console.log("\n5. assign_and_consume: stessa chiave da due sessioni");
  const sq6 = await squad("CONC-6", EMP_DAVIDE, 1);
  const k6 = randomUUID();
  const aacSql = `select public.assign_and_consume(${q(JSON.stringify({ operation_key: k6, from_warehouse_id: WH_CENTRAL, to_warehouse_id: sq6, site_id: SITE_VILLA,
    employee_id: EMP_DAVIDE, reason: "Materiale preso al volo (prova)", lines: [{ product_id: productCem, quantity: 2 }] }))}::jsonb);`;
  const [a6, b6] = await Promise.all([psql(hold(aacSql), "admin"), psql(aacSql, "admin", 300)]);
  const ops6 = Number(await ok(`select count(*) from stock_operations where operation_key in ('affcons:${k6}:aff', 'affcons:${k6}:con');`));
  check("una registra, l'altra attende e risulta «duplicato»; due testate in tutto",
    ecode(a6) === "ok" && ecode(b6) === "ok" && /"duplicate": false/.test(a6.out) && /"duplicate": true/.test(b6.out) && ops6 === 2, `${a6.out.slice(-60)} / ${b6.out.slice(-60)} / ${ops6}`);

  // 6. Carico misto: nessun deadlock --------------------------------------------------------------
  console.log("\n6. Carico misto da tre sessioni: nessun deadlock, giacenze mai negative");
  const sq7 = await squad("CONC-7", EMP_GIUSEPPE, 30);
  const reports: string[] = [];
  for (let i = 0; i < 6; i++) {
    const r = randomUUID();
    await saveReport(r, [{ id: randomUUID(), wh: sq7, q: 3 }]);
    reports.push(r);
  }
  const sessions: Promise<Run>[] = [
    psql(reports.slice(0, 3).map((r) => `select public.submit_daily_report('${r}');`).join("\n"), "luca"),
    psql(reports.slice(3).map((r) => `select public.submit_daily_report('${r}');`).join("\n"), "luca", 50),
    psql(Array.from({ length: 3 }, () => `select public.assign_and_consume(${q(JSON.stringify({ operation_key: randomUUID(), from_warehouse_id: WH_CENTRAL,
      to_warehouse_id: sq7, site_id: SITE_VILLA, employee_id: EMP_GIUSEPPE, reason: "Carico misto (prova)", lines: [{ product_id: productCem, quantity: 1 }] }))}::jsonb);`).join("\n"), "admin", 20),
    psql(Array.from({ length: 3 }, () => `select public.register_stock_operation(${q(JSON.stringify({ kind: "trasferimento", operation_key: randomUUID(),
      from_warehouse_id: WH_CENTRAL, to_warehouse_id: WH_DEPOSITO, lines: [{ product_id: productCem, quantity: 1 }] }))}::jsonb);`).join("\n"), "admin", 10),
  ];
  const mixed = await Promise.all(sessions);
  check("tutte le sessioni concluse senza errori né deadlock (40P01)", mixed.every((r) => r.code === 0), mixed.map(ecode).join(" / "));
  check("giacenza della squadra = 30 − 6×3 = 12; nessuna giacenza negativa", (await stock(sq7)) === 12 && (await negatives()) === 0, String(await stock(sq7)));
  // `lav:` si prende con hashtext('lav:' …) o con _lav_lock(…); `mov:` con hashtext('mov:' …).
  const order = await ok(`select count(*) from (
      select least(nullif(position('hashtext(''lav:''' in prosrc), 0), nullif(position('_lav_lock(' in prosrc), 0)) as lav,
             nullif(position('hashtext(''mov:''' in prosrc), 0) as mov
        from pg_proc where pronamespace = 'public'::regnamespace and proname <> '_lav_lock') x
    where lav is not null and mov is not null and lav > mov;`);
  check("ordine dei lock sul catalogo: nessuna funzione prende `lav:` dopo `mov:`", order === "0", order);
  // 7-10. Lavori degli operai (0018) -------------------------------------------------------------
  await ok(`update employees set site_id = '${SITE_VILLA}' where id = '${EMP_GIUSEPPE}';`);
  const work = (key = randomUUID()) => JSON.stringify({ operation_key: key, activity_id: ACT_GIUSEPPE, progress: 90, hours: 4,
    description: "Lavoro di prova (concorrenza)", notes: "", warehouse_id: null, materials: [], photo_ids: [] });
  const newWork = async () => {
    const out = await ok(`select (public.register_work_entry(${q(work())}::jsonb))->>'id';`, "giuseppe");
    await ok(`select public.review_work_entry(${q(JSON.stringify({ id: out, action: "conferma", operation_key: randomUUID() }))}::jsonb);`, "luca");
    return out;
  };
  const saveWith = (rep: string, ids: string[], key = randomUUID()) =>
    `select public.save_daily_report_with_work(${q(reportBody(rep, []))}::jsonb, array[${ids.map((x) => `'${x}'`).join(",")}]::uuid[], '${key}');`;
  const linkEvents = (e: string) => ok(`select count(*) from work_entry_events where work_entry_id = '${e}' and action = 'collegato';`);

  console.log("\n7. Doppio collegamento concorrente dello stesso lavoro a due rapportini");
  const e7 = await newWork();
  const r7a = randomUUID();
  const r7b = randomUUID();
  const [a7, b7] = await Promise.all([psql(hold(saveWith(r7a, [e7])), "luca"), psql(saveWith(r7b, [e7]), "luca", 300)]);
  const exists7 = await ok(`select count(*) from daily_reports where id = '${r7b}';`);
  check("il primo collega, il secondo attende `lav:` e riceve EC_STATO", ecode(a7) === "ok" && ecode(b7) === "EC_STATO" && b7.ms >= 900, `${ecode(a7)} / ${ecode(b7)} (${b7.ms} ms)`);
  check("il secondo rapportino non esiste (rollback completo); un solo evento «collegato»", exists7 === "0" && (await linkEvents(e7)) === "1",
    `${exists7} / ${await linkEvents(e7)}`);

  console.log("\n8. Retry concorrente dello stesso salvataggio atomico");
  const e8 = await newWork();
  const r8 = randomUUID();
  const k8 = randomUUID();
  const call8 = saveWith(r8, [e8], k8); // stesso contenuto (gli id delle righe sono generati una volta)
  const [a8, b8] = await Promise.all([psql(hold(call8), "luca"), psql(call8, "luca", 300)]);
  const req8 = await ok(`select count(*) from report_save_requests where operation_key = 'rsave:${k8}';`);
  check("uno salva, l'altro attende e risulta «duplicato»; una richiesta e un evento «collegato»",
    ecode(a8) === "ok" && ecode(b8) === "ok" && /"duplicate": false/.test(a8.out) && /"duplicate": true/.test(b8.out) && req8 === "1" && (await linkEvents(e8)) === "1",
    `${ecode(a8)} / ${ecode(b8)} / ${req8}`);

  console.log("\n9. Retry concorrente della stessa chiave evento e della stessa registrazione");
  const reg9 = await ok(`select (public.register_work_entry(${q(work())}::jsonb))->>'id';`, "giuseppe");
  const rev9 = `select public.review_work_entry(${q(JSON.stringify({ id: reg9, action: "conferma", operation_key: randomUUID() }))}::jsonb);`;
  const [a9, b9] = await Promise.all([psql(hold(rev9), "luca"), psql(rev9, "luca", 300)]);
  const ev9 = await ok(`select count(*) from work_entry_events where work_entry_id = '${reg9}' and action = 'confermato';`);
  check("conferma con la stessa chiave: una registra, l'altra «duplicato»; un solo evento", ecode(a9) === "ok" && ecode(b9) === "ok" && /"duplicate": true/.test(b9.out) && ev9 === "1",
    `${ecode(a9)} / ${ecode(b9)} / ${ev9}`);
  const key9 = randomUUID();
  const [c9, d9] = await Promise.all([psql(hold(`select public.register_work_entry(${q(work(key9))}::jsonb);`), "giuseppe"),
    psql(`select public.register_work_entry(${q(work(key9))}::jsonb);`, "giuseppe", 300)]);
  const n9 = await ok(`select count(*) from work_entries where operation_key = 'lav:${key9}';`);
  check("registrazione con la stessa chiave: un solo lavoro, l'altra «duplicato»", ecode(c9) === "ok" && /"duplicate": true/.test(d9.out) && n9 === "1", `${ecode(c9)} / ${ecode(d9)} / ${n9}`);

  console.log("\n10. Ordine dei lock dal vivo: `lav:` e `mov:` indipendenti, nessun deadlock");
  const sq10 = await squad("CONC-10", EMP_GIUSEPPE, 10);
  const r10 = randomUUID();
  await saveReport(r10, [{ id: randomUUID(), wh: sq10, q: 2 }]);
  const e10 = await newWork();
  const [a10, b10, c10] = await Promise.all([
    psql(hold(saveWith(randomUUID(), [e10]), 2000), "luca"),
    psql(`select public.submit_daily_report('${r10}');`, "luca", 300),
    psql(`select public.register_work_entry(${q(work())}::jsonb);`, "giuseppe", 300),
  ]);
  check("con `lav:` tenuto, l'invio (`mov:`) non attende; la registrazione del lavoro sì", ecode(a10) === "ok" && ecode(b10) === "ok" && b10.ms < 1200 && ecode(c10) === "ok" && c10.ms >= 1400,
    `invio ${b10.ms} ms, registrazione ${c10.ms} ms`);
  const mixedReports: string[] = [];
  for (let i = 0; i < 4; i++) {
    const r = randomUUID();
    await saveReport(r, [{ id: randomUUID(), wh: sq10, q: 1 }]);
    mixedReports.push(r);
  }
  const works10 = [await newWork(), await newWork(), await newWork()];
  const mixed10 = await Promise.all([
    psql(mixedReports.map((r) => `select public.submit_daily_report('${r}');`).join("\n"), "luca"),
    psql(works10.map((w) => saveWith(randomUUID(), [w])).join("\n"), "luca", 20),
    psql(Array.from({ length: 3 }, () => `select public.register_work_entry(${q(work())}::jsonb);`).join("\n"), "giuseppe", 10),
  ]);
  check("carico misto (invii, salvataggi con lavori, registrazioni): nessun errore né deadlock", mixed10.every((r) => r.code === 0), mixed10.map(ecode).join(" / "));
  check("nessuna giacenza negativa", (await negatives()) === 0);

  // 11. Chiusure concorrenti degli ultimi due magazzini fissi (0019) ---------------------------------
  console.log("\n11. Due chiusure concorrenti degli ultimi due magazzini fissi (organizzazione senza principale)");
  const c1 = await ok(`select public.create_warehouse('{"kind":"deposito","name":"C Deposito 1","code":"C-1"}'::jsonb);`, "orgc");
  const c2 = await ok(`select public.create_warehouse('{"kind":"deposito","name":"C Deposito 2","code":"C-2"}'::jsonb);`, "orgc");
  const [a11, b11] = await Promise.all([
    psql(`begin; select public.close_warehouse('${c1}'); select pg_sleep(1.5); commit;`, "orgc"),
    psql(`select public.close_warehouse('${c2}');`, "orgc", 300),
  ]);
  const active11 = Number(await ok(`select count(*) from warehouses where organization_id = '${ORG_C}' and active;`));
  check("una chiusura riesce, l'altra attende il lock e riceve EC_STATO; resta un magazzino fisso attivo",
    ecode(a11) === "ok" && ecode(b11) === "EC_STATO" && b11.ms >= 1000 && active11 === 1, `${ecode(a11)} / ${ecode(b11)} (${b11.ms} ms), attivi ${active11}`);
}

main()
  .catch((e) => {
    console.error("Verifica interrotta:", (e as Error).message);
    failed++;
  })
  .finally(() => {
    try {
      runPg("pg_ctl", ["-D", join(dir, "data"), "-m", "fast", "-w", "stop"]);
    } catch {
      /* già fermo */
    }
    rmSync(dir, { recursive: true, force: true });
    console.log(`\n${passed} controlli superati, ${failed} falliti (PostgreSQL 16 reale)`);
    process.exit(failed > 0 ? 1 : 0);
  });
