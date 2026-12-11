"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowLeft, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NotFoundState } from "@/components/shared/misc";
import { useDb } from "@/store/hooks";
import { employeeName, userName } from "@/lib/domain/core";
import { UNIT, operationLabel } from "@/config/labels";
import { formatDateTime, formatGeneratedAt } from "@/lib/utils/format";
import { warehouseNameAt } from "@/lib/domain/inventory";
import type { ID } from "@/types/domain";

/**
 * Momento di generazione del foglio: quando la pagina si apre e di nuovo a ogni stampa (`beforeprint`), non la
 * data dell'operazione. Sul server (e al primo passaggio di idratazione) è `null`: niente orari di compilazione.
 */
let generatedAt: Date | null = null;
function subscribeGeneratedAt(onChange: () => void) {
  const refresh = () => {
    generatedAt = new Date();
    onChange();
  };
  refresh();
  window.addEventListener("beforeprint", refresh);
  return () => {
    window.removeEventListener("beforeprint", refresh);
    generatedAt = null;
  };
}
const useGeneratedAt = () => useSyncExternalStore(subscribeGeneratedAt, () => generatedAt, () => null);

/**
 * Foglio di affidamento stampabile (A4, «Salva come PDF» dal browser): numero, data, da → a, targa, responsabile,
 * righe e spazio per le firme. Documento interno, non è un DDT. Le parti dell'app sono nascoste in stampa.
 */
export function OperationPrintSheet({ id }: { id: ID }) {
  const db = useDb();
  const stamp = useGeneratedAt();
  const op = db.stockOperations.find((o) => o.id === id);
  if (!op) return <NotFoundState what="operazione" gender="f" backHref="/magazzino?tab=movimenti" backLabel="Movimenti" />;

  const lines = db.movements
    .filter((m) => m.operationId === op.id)
    .sort((a, b) => a.operationKey.localeCompare(b.operationKey, undefined, { numeric: true }));
  const wh = (wid: ID | null) => (wid ? db.warehouses.find((w) => w.id === wid) : undefined);
  const from = wh(op.fromWarehouseId);
  const to = wh(op.toWarehouseId);
  // Nome in vigore alla data dell'operazione (storico delle rinomine, 0019), non quello di oggi.
  const nameAt = (wid: ID | null) => (wid ? warehouseNameAt(db, wid, op.occurredAt) : undefined);
  const temp = op.kind === "rientro" ? from : to;
  const site = op.siteId ? db.sites.find((s) => s.id === op.siteId) : null;
  const responsible = op.employeeId ?? temp?.responsibleEmployeeId ?? null;
  const org = db.organization?.name ?? "";
  const title = op.kind === "rientro" ? "Foglio di rientro materiale" : "Foglio di affidamento materiale";

  return (
    <div className="print-sheet mx-auto max-w-[210mm] text-[13px] leading-snug text-black">
      <style>{`@page { size: A4; margin: 14mm; } @media print { .print-sheet { max-width: none; } html, body { background: #fff !important; } }`}</style>
      <div className="mb-4 flex flex-wrap gap-2 print:hidden">
        <Button asChild variant="outline"><Link href={temp ? `/magazzino/furgoni/${temp.id}` : "/magazzino?tab=movimenti"}><ArrowLeft /> Indietro</Link></Button>
        <Button onClick={() => window.print()}><Printer /> Stampa / Salva come PDF</Button>
      </div>

      {/* In stampa il foglio occupa l'altezza utile di una pagina A4 (297 − 2×14 mm, con margine): la riga
          «Generato il» sta in basso a destra senza spingere su una seconda pagina. */}
      <article className="flex flex-col rounded-md border bg-white p-5 print:min-h-[262mm] print:rounded-none print:border-0 print:p-0">
        <header className="flex flex-wrap items-start justify-between gap-3 border-b border-black/60 pb-3">
          <div>
            {org && <p className="text-xs uppercase tracking-wide">{org}</p>}
            <h1 className="text-lg font-bold">{title}</h1>
            <p>{operationLabel(op)}</p>
          </div>
          <div className="text-right">
            <p className="font-mono text-base font-bold">{op.number}</p>
            <p>{formatDateTime(op.occurredAt)}</p>
          </div>
        </header>

        <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 py-3 sm:grid-cols-2 print:grid-cols-2">
          <div><dt className="text-xs uppercase">Da</dt><dd className="font-semibold">{nameAt(op.fromWarehouseId) ?? "—"}</dd></div>
          <div><dt className="text-xs uppercase">A</dt><dd className="font-semibold">{nameAt(op.toWarehouseId) ?? "—"}</dd></div>
          <div><dt className="text-xs uppercase">Targa</dt><dd className="font-mono font-semibold">{op.plateSnapshot ?? temp?.plate ?? "—"}</dd></div>
          <div><dt className="text-xs uppercase">Responsabile</dt><dd className="font-semibold">{employeeName(db, responsible)}</dd></div>
          {site && <div><dt className="text-xs uppercase">Cantiere</dt><dd className="font-semibold">{site.name}</dd></div>}
          <div><dt className="text-xs uppercase">Registrato da</dt><dd>{userName(db, op.userId)}</dd></div>
          {op.note && <div className="sm:col-span-2 print:col-span-2"><dt className="text-xs uppercase">Note</dt><dd>{op.note}</dd></div>}
        </dl>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-y border-black/60 text-left">
              <th scope="col" className="w-8 py-1.5 pr-2">#</th>
              <th scope="col" className="py-1.5 pr-2">Codice</th>
              <th scope="col" className="py-1.5 pr-2">Descrizione</th>
              <th scope="col" className="py-1.5 text-right">Quantità</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((m, i) => {
              const p = db.products.find((x) => x.id === m.productId);
              return (
                <tr key={m.id} className="border-b border-black/20 break-inside-avoid">
                  <td className="py-1.5 pr-2 align-top tabular">{i + 1}</td>
                  <td className="py-1.5 pr-2 align-top font-mono text-xs break-all">{p?.sku ?? ""}</td>
                  <td className="py-1.5 pr-2 align-top break-words">{p?.name ?? "Articolo"}</td>
                  <td className="py-1.5 text-right align-top tabular whitespace-nowrap">
                    {m.quantity.toLocaleString("it-IT")} {p ? UNIT[p.unit].short : ""}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="mt-1 text-xs">{lines.length} {lines.length === 1 ? "riga" : "righe"}</p>

        <section className="mt-10 grid grid-cols-1 gap-8 sm:grid-cols-2 print:grid-cols-2 break-inside-avoid" aria-label="Firme">
          <div>
            <p className="text-xs uppercase">{op.kind === "rientro" ? "Riconsegnato da" : "Consegnato da"}</p>
            <div className="mt-10 border-b border-black" />
            <p className="mt-1 text-xs">{op.kind === "rientro" ? employeeName(db, responsible) : userName(db, op.userId)}</p>
          </div>
          <div>
            <p className="text-xs uppercase">{op.kind === "rientro" ? "Ricevuto in magazzino da" : "Ricevuto da"}</p>
            <div className="mt-10 border-b border-black" />
            <p className="mt-1 text-xs">{op.kind === "rientro" ? "" : employeeName(db, responsible)}</p>
          </div>
        </section>

        <footer className="mt-auto flex flex-wrap items-end justify-between gap-x-4 gap-y-1 pt-8 text-[10px]">
          <p>Documento interno, non è un DDT.</p>
          <p className="ml-auto text-right tabular" data-testid="generated-at">{stamp ? formatGeneratedAt(stamp) : ""}</p>
        </footer>
      </article>
    </div>
  );
}
