"use client";
// Fiado: total a receber, uma linha por pessoa, compras com datas e "Recebi".
import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { enqueueReceipt, isReceipt } from "@/features/offline/outbox";
import { cancelReceipt, debtorKey, getDebtor, getFiado } from "@/features/fiado/api";
import { newOperationId } from "@/features/recorder/useRecorder";
import { AmountField } from "@/features/sales/AmountField";
import { actionErrorMessage } from "@/features/sales/messages";
import { PendingList } from "@/features/offline/PendingList";
import { StaleNotice } from "@/components/StaleNotice";
import { Dialog } from "@/components/Dialog";
import { Button, Notice } from "@/components/ui";
import { centsToInput, formatBRL, formatDateTime, isoWithOffset, parseBRLInput } from "@/lib/format";
import type { Debtor, FiadoList } from "@/types/api";

export default function FiadoPage() {
  const { outbox, blocked } = useSession();
  const q = useCachedQuery<FiadoList>("fiado", getFiado, []);
  const [open, setOpen] = useState<string | null>(null);
  const [receiving, setReceiving] = useState<{ debtor: Debtor; max: number } | null>(null);
  const debtors = (q.data?.debtors ?? []).filter((d) => d.balance_cents > 0);
  const pendingFor = (name: string) =>
    outbox.reduce((sum, i) => (isReceipt(i) && debtorKey(i.debtorName) === debtorKey(name) ? sum + i.amountCents : sum), 0);

  return (
    <div className="space-y-4 pb-4">
      <div className="rounded-card border border-line bg-bg-2 p-4">
        <p className="text-sm font-medium text-muted">A receber</p>
        <p className="tabular mt-1 font-display text-[2rem] leading-[2.375rem] font-bold tracking-tight" data-testid="fiado-total">
          {q.data ? formatBRL(q.data.total_cents) : q.loading ? "…" : "R$ —"}
        </p>
      </div>
      <StaleNotice cachedAt={q.cachedAt} error={q.error} hasData={!!q.data} />
      <PendingList />
      {q.data && debtors.length === 0 && <p className="text-sm text-muted">Ninguém devendo.</p>}
      <ul className="space-y-3" data-testid="debtors">
        {debtors.map((d) => {
          const waiting = pendingFor(d.name);
          const left = d.balance_cents - waiting;
          const expanded = open === d.id;
          return (
            <li key={d.id} className="rounded-card border border-line bg-bg-2 p-3" data-testid="debtor">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  aria-expanded={expanded}
                  onClick={() => setOpen(expanded ? null : d.id)}
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-2 text-left"
                >
                  {expanded ? <ChevronUp aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}
                  <span className="min-w-0">
                    <span className="block truncate font-semibold">{d.name}</span>
                    <span className="tabular block text-lg font-bold">{formatBRL(d.balance_cents)}</span>
                    {waiting > 0 && (
                      <span className="block text-sm text-warn">{formatBRL(waiting)} recebido, aguardando envio</span>
                    )}
                  </span>
                </button>
                <Button disabled={blocked || left <= 0} onClick={() => setReceiving({ debtor: d, max: left })}>
                  Recebi
                </Button>
              </div>
              {expanded && <Entries id={d.id} />}
            </li>
          );
        })}
      </ul>
      <Dialog open={!!receiving} onClose={() => setReceiving(null)} title={`Recebi de ${receiving?.debtor.name ?? ""}`}>
        {receiving && <ReceiveForm {...receiving} onDone={() => setReceiving(null)} />}
      </Dialog>
    </div>
  );
}

function ReceiveForm({ debtor, max, onDone }: { debtor: Debtor; max: number; onDone: () => void }) {
  const { ownerId, engine, blocked } = useSession();
  const [value, setValue] = useState(centsToInput(max));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const cents = parseBRLInput(value, max);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!cents || !ownerId || busy) return;
    setBusy(true);
    try {
      // Grava na fila antes de enviar, como as vendas.
      const item = await enqueueReceipt({
        operationId: newOperationId(),
        ownerId,
        soldAt: isoWithOffset(),
        amountCents: cents,
        debtorName: debtor.name,
      });
      engine.announceQueued(item);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Não foi possível registrar.");
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <AmountField
        label="Valor recebido"
        value={value}
        onChange={setValue}
        invalid={value && !cents ? `Digite até ${formatBRL(max)}.` : null}
      />
      <Button type="submit" size="lg" busy={busy} disabled={!cents || blocked}>
        {cents === max ? "Recebi tudo" : "Recebi parte"}
      </Button>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}

function Entries({ id }: { id: string }) {
  const { status, blocked, bumpData } = useSession();
  const q = useCachedQuery(`fiado:${id}`, () => getDebtor(id), [id]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function cancel(receiptId: string) {
    setError(null);
    try {
      await cancelReceipt(receiptId);
      setConfirming(null);
      bumpData();
    } catch (e) {
      setError(actionErrorMessage(e));
    }
  }

  if (!q.data) return <p className="pl-6 text-sm text-muted">{q.loading ? "Carregando…" : "Sem conexão."}</p>;
  return (
    <div className="pl-6">
      <ul className="space-y-1" data-testid="debtor-entries">
        {q.data.entries.map((e) => (
          <li key={`${e.type}-${e.id}`} className="flex min-h-12 flex-wrap items-center justify-between gap-2 text-sm">
            <span className={e.status === "canceled" ? "text-muted line-through" : ""}>
              {e.type === "sale" ? "Compra" : "Recebido"} · {formatDateTime(e.at)}
            </span>
            <span className="tabular flex items-center gap-2 font-semibold">
              {e.type === "receipt" ? "−" : ""}
              {formatBRL(e.amount_cents)}
              {e.type === "receipt" && e.status !== "canceled" && (
                <Button
                  variant="ghost"
                  disabled={status === "offline" || blocked}
                  onClick={() => (confirming === e.id ? void cancel(e.id) : setConfirming(e.id))}
                >
                  {confirming === e.id ? "Confirmar" : "Desfazer"}
                </Button>
              )}
            </span>
          </li>
        ))}
      </ul>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
