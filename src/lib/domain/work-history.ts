/**
 * Storico di un lavoro (work_entry_events, 0018) per il titolare: campi cambiati prima → dopo, in italiano.
 * Funzione pura: legge `before`/`after` degli eventi del server; in demo gli eventi non li hanno (nessuna riga).
 */
const FIELD_LABEL: Record<string, string> = {
  hours: "Ore",
  progress: "Avanzamento",
  description: "Descrizione",
  notes: "Note",
  warehouse_id: "Magazzino",
  materials: "Materiali",
  photo_ids: "Foto",
  status: "Stato",
  report_id: "Rapportino",
};

const STATUS_LABEL: Record<string, string> = { da_verificare: "da verificare", verificato: "confermato", da_correggere: "da correggere" };

function show(field: string, v: unknown, nameOf: (field: string, id: string) => string): string {
  if (v === null || v === undefined || v === "") return "—";
  if (field === "progress") return `${String(v)}%`;
  if (field === "status") return STATUS_LABEL[String(v)] ?? String(v);
  if (field === "materials" || field === "photo_ids") return Array.isArray(v) ? `${v.length}` : "—";
  if (field === "warehouse_id" || field === "report_id") return nameOf(field, String(v));
  return String(v);
}

export interface WorkChange {
  field: string;
  label: string;
  before: string;
  after: string;
}

export function workChanges(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
  nameOf: (field: string, id: string) => string = (_, id) => id,
): WorkChange[] {
  if (!after) return [];
  // Il primo invio ha solo «after» (tutto il contenuto): non è una modifica.
  if (!before) return [];
  return Object.keys(after)
    .filter((k) => FIELD_LABEL[k] && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({ field: k, label: FIELD_LABEL[k], before: show(k, before[k], nameOf), after: show(k, after[k], nameOf) }));
}
