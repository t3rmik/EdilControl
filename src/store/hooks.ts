"use client";

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { DemoDatabase, DemoUser, ID } from "@/types/domain";
import type { Action, ActionResult } from "@/lib/domain/core";
import { can, visibleSiteIds, type Permission } from "@/lib/permissions";
import { appStore, QUEUED_MESSAGE, type AppState } from "./app-store";
import type { OutboxState } from "./outbox/outbox";

/** Coda offline dell'utente: voci in attesa, rifiutate, sessione scaduta, archiviazione persistente. */
export function useOutbox(): OutboxState {
  return useSyncExternalStore(appStore.subscribeOutbox, appStore.getOutboxState, appStore.getOutboxState);
}

export function useAppState(): AppState {
  return useSyncExternalStore(appStore.subscribe, appStore.getState, appStore.getServerState);
}

/** Database corrente. Da usare solo sotto `HydrationGate` (dati già caricati). */
export function useDb(): DemoDatabase {
  const { db } = useAppState();
  if (!db) throw new Error("useDb usato prima del caricamento dei dati");
  return db;
}

export function useCurrentUser(): DemoUser {
  const { db, currentUserId } = useAppState();
  const user = db?.users.find((u) => u.id === currentUserId);
  if (!user) throw new Error("Utente corrente non disponibile");
  return user;
}

export function usePermission() {
  const user = useCurrentUser();
  return useCallback((p: Permission) => can(user.role, p), [user.role]);
}

/** Cantieri accessibili all'utente corrente (`null` = tutti). */
export function useVisibleSiteIds(): Set<ID> | null {
  const db = useDb();
  const user = useCurrentUser();
  return useMemo(() => visibleSiteIds(db, user), [db, user]);
}

interface RunOptions<T> {
  success?: string | ((value: T) => string);
  silent?: boolean;
  /** Chiave di idempotenza per i comandi in coda senza chiave nell'input (rapportino). */
  operationKey?: string;
  /** Testo da mostrare se il server risponde «già registrato» (predefinito: quello dei movimenti). */
  duplicate?: string;
}

function feedback<T>(res: ActionResult<T>, opts: RunOptions<T>) {
  if (!res.ok) {
    toast.error(res.error);
  } else if (res.queued) {
    // Mai «Registrato» per un'operazione non confermata dal server.
    toast.warning(res.message ?? QUEUED_MESSAGE);
  } else if (res.duplicate) {
    toast.info(opts.duplicate ?? "Operazione già registrata: nessun movimento duplicato.");
  } else if (opts.success && !opts.silent) {
    toast.success(typeof opts.success === "function" ? opts.success(res.value) : opts.success);
  }
}

/**
 * Esegue un'azione e mostra il feedback (toast). Restituisce il risultato
 * per permettere alla UI di reagire (chiudere un dialog, navigare...).
 *
 * - `run`: sincrona, solo stato locale (demo). In modalità Supabase risponde «Disponibile a breve».
 * - `runAsync`: per le azioni che in modalità Supabase scrivono sul server (lista bianca in
 *   `remote-commands.ts`). Il messaggio di successo compare solo dopo la conferma del server; `pending`
 *   resta vero durante l'invio (i pulsanti vanno disabilitati). In modalità locale equivale a `run`.
 */
export function useActions() {
  const run = useCallback(<I, T>(action: Action<I, T>, input: I, opts: RunOptions<T> = {}): ActionResult<T> => {
    const res = appStore.dispatch(action, input);
    feedback(res, opts);
    return res;
  }, []);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(0);
  const runAsync = useCallback(async <I, T>(action: Action<I, T>, input: I, opts: RunOptions<T> = {}): Promise<ActionResult<T>> => {
    inFlight.current += 1;
    setPending(true);
    try {
      const res = await appStore.dispatchRemote(action, input, undefined, { operationKey: opts.operationKey });
      feedback(res, opts);
      return res;
    } finally {
      inFlight.current -= 1;
      if (inFlight.current === 0) setPending(false);
    }
  }, []);
  return { run, runAsync, pending };
}
