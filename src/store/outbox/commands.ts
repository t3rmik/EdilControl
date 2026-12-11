/**
 * Registro dei comandi che passano dalla coda offline: nome del comando → funzione che lo invia.
 *
 * La coda conosce solo il nome e il payload (già costruito quando l'operazione è stata registrata sul
 * dispositivo); qui si decide quale RPC chiamare e come leggere la conferma. Per togliere o sostituire un
 * comando (ad esempio `register_stock_movement` nel pacchetto 7) basta cambiare la sua riga qui e il comando di
 * dominio in `remote-commands.ts`: la coda non cambia.
 *
 * Ogni funzione deve essere idempotente sul server con la chiave contenuta nel payload: un reinvio dopo una
 * risposta persa restituisce «duplicato» senza registrare di nuovo.
 */
import type { RemoteWriter } from "@/store/remote-commands";

export interface QueuedSendResult {
  /** Il server ha riconosciuto un reinvio: nulla di nuovo registrato. */
  duplicate: boolean;
  /** Risposta del server (per il valore restituito al modulo). */
  data: unknown;
}

export type QueuedSend = (writer: RemoteWriter, payload: Record<string, unknown>) => Promise<QueuedSendResult>;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

export const QUEUED_COMMANDS = {
  register_stock_operation: async (w, p) => {
    const data = await w.rpc("register_stock_operation", { p_operation: p });
    return { duplicate: obj(data).duplicate === true, data };
  },
  assign_and_consume: async (w, p) => {
    const data = await w.rpc("assign_and_consume", { p });
    return { duplicate: obj(data).duplicate === true, data };
  },
  register_stock_count: async (w, p) => {
    const data = await w.rpc("register_stock_count", { p_count: p });
    return { duplicate: obj(data).duplicate === true, data };
  },
  register_stock_movement: async (w, p) => {
    const data = await w.rpc("register_stock_movement", { p_movement: p });
    return { duplicate: false, data };
  },
  save_daily_report: async (w, p) => {
    // `created: false` è anche la modifica di una bozza esistente: non è un «duplicato» da segnalare.
    const data = await w.rpc("save_daily_report", { p });
    return { duplicate: false, data };
  },
  submit_daily_report: async (w, p) => {
    const data = await w.rpc("submit_daily_report_once", { p_report: p.report_id, p_operation_key: p.operation_key });
    return { duplicate: obj(data).duplicate === true, data };
  },
} satisfies Record<string, QueuedSend>;

export type QueuedCommandName = keyof typeof QUEUED_COMMANDS;

export function isQueuedCommand(name: string): name is QueuedCommandName {
  return Object.prototype.hasOwnProperty.call(QUEUED_COMMANDS, name);
}
