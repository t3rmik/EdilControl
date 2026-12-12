/**
 * Genera `src/types/database.ts` (formato compatibile con `supabase gen types`)
 * leggendo lo schema reale prodotto dalle migrazioni, eseguite in PGlite.
 *
 * Uso:  npm run db:types
 *
 * Con un progetto Supabase collegato si può usare in alternativa:
 *   npx supabase gen types typescript --project-id <id> > src/types/database.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSupabaseLikeDb, migrationFiles, readMigration } from "./lib/pglite-supabase";

const OUT = join(process.cwd(), "src", "types", "database.ts");

/** Funzioni pubbliche esposte come RPC (le altre sono interne o usate dalle policy). */
const RPC_FUNCTIONS = [
  "stock_levels",
  "register_stock_movement",
  "save_daily_report",
  "save_daily_report_with_work",
  "register_work_entry",
  "update_work_entry",
  "review_work_entry",
  "submit_daily_report_once",
  "submit_daily_report",
  "reopen_daily_report",
  "review_daily_report",
  "update_site_status",
  "update_activity_progress",
  "deliver_material_request",
  "receive_purchase_order",
  "register_stock_operation",
  "create_warehouse",
  "close_warehouse",
  "set_warehouse_responsible",
  "create_location",
  "set_product_location",
  "create_product_category",
  "rename_warehouse",
  "rename_location",
  "set_location_active",
  "rename_product_category",
  "set_product_category_active",
  "import_initial_inventory",
  "register_stock_count",
  "report_material_sources",
  "regularize_report_return",
  "assign_and_consume",
  "product_costs",
  "movement_costs",
  "employee_costs",
  "site_financials",
  "equipment_costs",
  "people_directory",
  "employee_private",
];

function tsType(udt: string): string {
  switch (udt) {
    case "uuid":
    case "text":
    case "varchar":
    case "bpchar":
    case "date":
    case "time":
    case "timestamp":
    case "timestamptz":
    case "citext":
      return "string";
    case "int2":
    case "int4":
    case "int8":
    case "float4":
    case "float8":
    case "numeric":
      return "number";
    case "bool":
      return "boolean";
    case "json":
    case "jsonb":
      return "Json";
    default:
      if (udt.startsWith("_")) return `${tsType(udt.slice(1))}[]`;
      return "unknown";
  }
}

interface ColumnRow {
  table_name: string;
  column_name: string;
  udt_name: string;
  is_nullable: "YES" | "NO";
  column_default: string | null;
  is_identity: "YES" | "NO";
}

interface FkRow {
  constraint_name: string;
  table_name: string;
  columns: string[];
  ref_table: string;
  ref_columns: string[];
}

interface FnArgRow {
  fn: string;
  arg_names: string[] | null;
  arg_types: string[];
  arg_modes: string[] | null;
  n_defaults: number;
  returns_set: boolean;
  result_type: string;
  out_columns: { name: string; type: string }[] | null;
}

async function main() {
  const db = await createSupabaseLikeDb();
  for (const f of migrationFiles()) await db.exec(readMigration(f));

  const columns = (
    await db.query<ColumnRow>(`
      select c.table_name, c.column_name, c.udt_name, c.is_nullable, c.column_default, c.is_identity
      from information_schema.columns c
      join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and t.table_type = 'BASE TABLE'
      order by c.table_name, c.ordinal_position`)
  ).rows;

  const fks = (
    await db.query<FkRow>(`
      select con.conname as constraint_name,
             cl.relname as table_name,
             array(select a.attname from unnest(con.conkey) with ordinality k(n, o)
                   join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k.n order by k.o) as columns,
             rcl.relname as ref_table,
             array(select a.attname from unnest(con.confkey) with ordinality k(n, o)
                   join pg_attribute a on a.attrelid = con.confrelid and a.attnum = k.n order by k.o) as ref_columns
      from pg_constraint con
      join pg_class cl on cl.oid = con.conrelid
      join pg_namespace ns on ns.oid = cl.relnamespace
      join pg_class rcl on rcl.oid = con.confrelid
      join pg_namespace rns on rns.oid = rcl.relnamespace
      where con.contype = 'f' and ns.nspname = 'public' and rns.nspname = 'public'
      order by cl.relname, con.conname`)
  ).rows;

  const fns = (
    await db.query<FnArgRow>(
      `
      select p.proname as fn,
             p.proargnames as arg_names,
             array(select format_type(t, null) from unnest(coalesce(p.proallargtypes, p.proargtypes::oid[])) t) as arg_types,
             p.proargmodes::text[] as arg_modes,
             p.pronargdefaults as n_defaults,
             p.proretset as returns_set,
             format_type(p.prorettype, null) as result_type,
             null as out_columns
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = any($1)
      order by p.proname`,
      [RPC_FUNCTIONS],
    )
  ).rows;

  const tables = new Map<string, ColumnRow[]>();
  for (const c of columns) {
    const list = tables.get(c.table_name) ?? [];
    list.push(c);
    tables.set(c.table_name, list);
  }

  const pgFormatToTs = (t: string): string => {
    const base = t.replace(/\[\]$/, "");
    const map: Record<string, string> = {
      uuid: "string",
      text: "string",
      "character varying": "string",
      date: "string",
      "timestamp with time zone": "string",
      integer: "number",
      bigint: "number",
      numeric: "number",
      boolean: "boolean",
      jsonb: "Json",
      json: "Json",
      void: "undefined",
    };
    const ts = map[base] ?? "unknown";
    return t.endsWith("[]") ? `${ts}[]` : ts;
  };

  const lines: string[] = [];
  lines.push("/**");
  lines.push(" * Tipi del database Supabase, GENERATI da `npm run db:types` a partire dalle");
  lines.push(" * migrazioni in `supabase/migrations`. Non modificare a mano.");
  lines.push(" */");
  lines.push("");
  lines.push("export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];");
  lines.push("");
  lines.push("export type Database = {");
  lines.push("  public: {");
  lines.push("    Tables: {");

  for (const [table, cols] of [...tables.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const row = cols.map((c) => `          ${c.column_name}: ${tsType(c.udt_name)}${c.is_nullable === "YES" ? " | null" : ""};`);
    const insert = cols.map((c) => {
      const optional = c.is_nullable === "YES" || c.column_default !== null || c.is_identity === "YES";
      return `          ${c.column_name}${optional ? "?" : ""}: ${tsType(c.udt_name)}${c.is_nullable === "YES" ? " | null" : ""};`;
    });
    const update = cols.map(
      (c) => `          ${c.column_name}?: ${tsType(c.udt_name)}${c.is_nullable === "YES" ? " | null" : ""};`,
    );
    const rels = fks
      .filter((f) => f.table_name === table)
      .map(
        (f) =>
          `          {\n            foreignKeyName: "${f.constraint_name}";\n            columns: [${f.columns.map((c) => `"${c}"`).join(", ")}];\n            isOneToOne: false;\n            referencedRelation: "${f.ref_table}";\n            referencedColumns: [${f.ref_columns.map((c) => `"${c}"`).join(", ")}];\n          },`,
      );
    lines.push(`      ${table}: {`);
    lines.push("        Row: {", ...row, "        };");
    lines.push("        Insert: {", ...insert, "        };");
    lines.push("        Update: {", ...update, "        };");
    lines.push(rels.length ? `        Relationships: [\n${rels.join("\n")}\n        ];` : "        Relationships: [];");
    lines.push("      };");
  }
  lines.push("    };");
  lines.push("    Views: { [_ in never]: never };");
  lines.push("    Functions: {");

  for (const fn of fns) {
    const names = fn.arg_names ?? [];
    const modes = fn.arg_modes ?? names.map(() => "i");
    const inArgs: string[] = [];
    const outCols: string[] = [];
    const inputCount = modes.filter((m) => m === "i" || m === "b" || m === "v").length;
    let inputIndex = 0;
    names.forEach((name, i) => {
      const mode = modes[i] ?? "i";
      const type = pgFormatToTs(fn.arg_types[i] ?? "unknown");
      if (mode === "o" || mode === "t") {
        outCols.push(`${name}: ${type}`);
      } else {
        const hasDefault = inputIndex >= inputCount - fn.n_defaults;
        inArgs.push(`${name}${hasDefault ? "?" : ""}: ${type}`);
        inputIndex++;
      }
    });
    const returns = outCols.length
      ? `{ ${outCols.join("; ")} }${fn.returns_set ? "[]" : ""}`
      : `${pgFormatToTs(fn.result_type)}${fn.returns_set ? "[]" : ""}`;
    lines.push(`      ${fn.fn}: {`);
    lines.push(`        Args: ${inArgs.length ? `{ ${inArgs.join("; ")} }` : "Record<PropertyKey, never>"};`);
    lines.push(`        Returns: ${returns};`);
    lines.push("      };");
  }
  lines.push("    };");
  lines.push("    Enums: { [_ in never]: never };");
  lines.push("    CompositeTypes: { [_ in never]: never };");
  lines.push("  };");
  lines.push("};");
  lines.push("");
  lines.push('type PublicSchema = Database["public"];');
  lines.push('export type Tables<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Row"];');
  lines.push('export type TablesInsert<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Insert"];');
  lines.push('export type TablesUpdate<T extends keyof PublicSchema["Tables"]> = PublicSchema["Tables"][T]["Update"];');
  lines.push('export type RpcName = keyof PublicSchema["Functions"];');
  lines.push("");

  writeFileSync(OUT, lines.join("\n"), "utf8");
  console.log(`Scritto ${OUT}: ${tables.size} tabelle, ${fns.length} funzioni RPC.`);
  await db.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
