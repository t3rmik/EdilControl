/**
 * Prova dei rollback di emergenza (docs/rollback) in PGlite, con schemi auth e
 * storage simulati come in db:verify.
 *
 * Per ogni migrazione provata:
 *   1. migrazioni precedenti + seed → istantanea del catalogo S0;
 *   2. migrazione → istantanea S1;
 *   3. rollback → istantanea S2, che deve coincidere con S0;
 *   4. di nuovo la migrazione → istantanea S3, che deve coincidere con S1;
 *   5. dati che la versione precedente non sa rappresentare → il rollback si
 *      rifiuta e il catalogo resta S1 (nessuna modifica a metà).
 *
 * L'istantanea confronta, nello schema public: funzioni (definizione, SECURITY
 * DEFINER, search_path, privilegi), policy, vincoli, trigger, colonne (tipo,
 * default, null, privilegi di colonna), tabelle (RLS, privilegi) e indici.
 *
 * Uso:  npx tsx scripts/verify-rollback.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { SUPABASE_DEFAULT_GRANTS, createSupabaseLikeDb, migrationFiles, readMigration } from "./lib/pglite-supabase";

type Case = {
  /** Prefisso del file della migrazione provata. */
  migration: string;
  rollback: string;
  /** Migrazioni successive da applicare prima del passo 5 (nessuna se vuoto). */
  /** SQL (superuser) che crea dati non rappresentabili nella versione precedente. */
  data: string;
};

const ORG = "de000000-0012-4000-8000-000000000001";
const SITE_VILLA = "de000000-0003-4000-8000-000000000001";
const EMP_GIUSEPPE = "de000000-0002-4000-8000-000000000003";

const CASES: Case[] = [
  {
    migration: "20261210000017",
    rollback: "docs/rollback/0017_consumi_affidati.sql",
    // Una riga «affidato» in una bozza: basta a rendere il rollback non rappresentabile.
    data: `
      insert into public.daily_reports (id, organization_id, site_id, date, author_id, weather)
      values ('f0000000-0017-4000-8000-000000000001', '${ORG}', '${SITE_VILLA}', current_date, 'de000000-0001-4000-8000-000000000002', 'sereno');
      insert into public.daily_report_materials (report_id, organization_id, product_id, quantity, source, warehouse_id, employee_id)
      select 'f0000000-0017-4000-8000-000000000001', '${ORG}', p.id, 1, 'affidato', public._site_warehouse('${ORG}', '${SITE_VILLA}'), '${EMP_GIUSEPPE}'
        from public.products p where p.organization_id = '${ORG}' and p.sku = 'CEM-001';`,
  },
  {
    migration: "20261210000018",
    rollback: "docs/rollback/0018_lavori_operai.sql",
    // Un lavoro registrato: la cronologia non si cancella, il rollback deve rifiutarsi.
    data: `
      insert into public.work_entries (organization_id, number, site_id, activity_id, employee_id, author_id, description, hours,
                                       progress_before, progress_after, operation_key, content_hash)
      values ('${ORG}', 'LAV-PROVA-001', '${SITE_VILLA}', 'de000000-0007-4000-8000-000000000003', '${EMP_GIUSEPPE}',
              'de000000-0001-4000-8000-000000000004', 'Lavoro di prova', 4, 80, 85, 'lav:prova-rollback', 'x');`,
  },
  {
    migration: "20261210000019",
    rollback: "docs/rollback/0019_rinomina_disattiva.sql",
    // Un magazzino rinominato: lo storico dei nomi non si cancella, il rollback deve rifiutarsi.
    data: `update public.warehouses set address = 'Via rollback 1' where organization_id = '${ORG}' and kind = 'deposito';`,
  },
];

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
}

async function snapshot(db: PGlite): Promise<Record<string, string[]>> {
  const q = async (sql: string) => (await db.query<{ x: string }>(sql)).rows.map((r) => r.x);
  return {
    functions: await q(`
      select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ') definer=' || p.prosecdef
             || ' config=' || coalesce(p.proconfig::text, '') || ' acl=' || coalesce(p.proacl::text, '') || E'\\n' || pg_get_functiondef(p.oid) as x
        from pg_proc p where p.pronamespace = 'public'::regnamespace order by 1`),
    policies: await q(`
      select tablename || '.' || policyname || ' ' || permissive || ' ' || roles::text || ' ' || cmd::text
             || ' using=' || coalesce(qual, '') || ' check=' || coalesce(with_check, '') as x
        from pg_policies where schemaname = 'public' order by 1`),
    constraints: await q(`
      select c.conrelid::regclass::text || '.' || c.conname || ' ' || pg_get_constraintdef(c.oid) as x
        from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname = 'public' order by 1`),
    triggers: await q(`
      select pg_get_triggerdef(t.oid) as x from pg_trigger t join pg_class c on c.oid = t.tgrelid
       where c.relnamespace = 'public'::regnamespace and not t.tgisinternal order by 1`),
    columns: await q(`
      select c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull
             || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') || ' acl=' || coalesce(a.attacl::text, '') as x
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'p') and a.attnum > 0 and not a.attisdropped
       order by 1`),
    tables: await q(`
      select c.relname || ' kind=' || c.relkind::text || ' rls=' || c.relrowsecurity || ' acl=' || coalesce(c.relacl::text, '') as x
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'p', 'S') order by 1`),
    indexes: await q(`select indexdef as x from pg_indexes where schemaname = 'public' order by 1`),
  };
}

function diff(a: Record<string, string[]>, b: Record<string, string[]>): string {
  const out: string[] = [];
  for (const k of Object.keys(a)) {
    const sa = new Set(a[k]);
    const sb = new Set(b[k]);
    const onlyA = a[k].filter((x) => !sb.has(x));
    const onlyB = b[k].filter((x) => !sa.has(x));
    if (onlyA.length || onlyB.length) {
      out.push(`${k}: -${onlyA.length} +${onlyB.length} [${[...onlyA, ...onlyB].map((x) => x.split("\n")[0].slice(0, 90)).join(" | ")}]`);
    }
  }
  return out.join("; ");
}

async function main() {
  const files = migrationFiles();
  for (const c of CASES) {
    console.log(`\nRollback della migrazione ${c.migration} (${c.rollback})`);
    const target = files.find((f) => f.startsWith(c.migration));
    if (!target) {
      check(`migrazione ${c.migration} presente`, false);
      continue;
    }
    const db = await createSupabaseLikeDb();
    await db.exec(SUPABASE_DEFAULT_GRANTS);
    for (const f of files.filter((f) => f < target)) await db.exec(readMigration(f));
    await db.exec(readFileSync(join(process.cwd(), "supabase", "seed.sql"), "utf8"));
    const s0 = await snapshot(db);
    await db.exec(readMigration(target));
    const s1 = await snapshot(db);
    check("la migrazione cambia il catalogo", diff(s0, s1) !== "", "nessuna differenza");
    const rollback = readFileSync(join(process.cwd(), c.rollback), "utf8");
    let err: string | null = null;
    try {
      await db.exec(rollback);
    } catch (e) {
      err = (e as Error).message;
    }
    check("rollback eseguito senza errori", err === null, err ?? "");
    const s2 = await snapshot(db);
    const d02 = diff(s0, s2);
    check("dopo il rollback il catalogo è identico a prima della migrazione", d02 === "", d02);
    await db.exec(readMigration(target));
    const s3 = await snapshot(db);
    const d13 = diff(s1, s3);
    check("migrazione riapplicata dopo il rollback: catalogo identico alla prima applicazione", d13 === "", d13);
    await db.exec(c.data);
    let refused: string | null = null;
    try {
      await db.exec(rollback);
    } catch (e) {
      refused = (e as Error).message;
    }
    // Fuori da un blocco transazionale riuscito: chiude l'eventuale transazione rimasta aperta.
    await db.exec("rollback").catch(() => undefined);
    const s4 = await snapshot(db);
    const d34 = diff(s3, s4);
    check("con dati della migrazione il rollback si rifiuta", refused !== null && /rifiutato/.test(refused), refused ?? "eseguito");
    check("rollback rifiutato: nessuna modifica a metà", d34 === "", d34);
    await db.close();
  }
  console.log(`\n${passed} controlli superati, ${failed} falliti`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("Verifica interrotta:", (e as Error).message);
  process.exit(1);
});
