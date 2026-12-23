"use client";
// Formulário de despesa. Nova: grava na fila antes de enviar. Edição e cancelamento: só online.
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { useSession } from "@/features/auth/SessionProvider";
import { enqueueExpense } from "@/features/offline/outbox";
import { newOperationId } from "@/features/recorder/useRecorder";
import { AmountField } from "@/features/sales/AmountField";
import { actionErrorMessage } from "@/features/sales/messages";
import { centsToInput, formatBRL, isoWithOffset, localDateISO, parseBRLInput } from "@/lib/format";
import type { Expense, ExpenseCategory, ExpenseInput } from "@/types/api";
import { cancelExpense, updateExpense } from "./api";
import { CATEGORIES } from "./categories";

export const fieldClass =
  "mt-1 min-h-12 w-full rounded-control border border-line bg-bg px-3 text-base text-ink focus:border-lime focus:outline-none";

export function ExpenseForm({ expense, onDone }: { expense: Expense | null; onDone: () => void }) {
  const { ownerId, engine, blocked, status, bumpData } = useSession();
  const announce = useAnnounce();
  const [category, setCategory] = useState<ExpenseCategory | null>(expense?.category ?? null);
  const [value, setValue] = useState(expense ? centsToInput(expense.amount_cents) : "");
  const [quantity, setQuantity] = useState(expense?.quantity ? String(expense.quantity) : "");
  const [spentOn, setSpentOn] = useState(expense?.spent_on ?? localDateISO());
  const [note, setNote] = useState(expense?.note ?? "");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const cents = parseBRLInput(value);
  const units = /^\d{1,6}$/.test(quantity) && Number(quantity) > 0 ? Number(quantity) : null;
  const quantityOk = quantity === "" ? category !== "coco" : units !== null;
  const offline = !!expense && status === "offline";
  const ready = !!category && !!cents && quantityOk && !!spentOn && !blocked && !offline;

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError(null);
    try {
      announce(await action());
      onDone();
    } catch (err) {
      setError(expense ? actionErrorMessage(err) : err instanceof Error ? err.message : "Não foi possível salvar.");
      setBusy(false);
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready || busy || !ownerId) return;
    const input: ExpenseInput = {
      category,
      amount_cents: cents,
      quantity: units,
      note: note.trim(),
      spent_on: spentOn,
    };
    void run(async () => {
      if (expense) {
        await updateExpense(expense.id, input);
        bumpData();
        return "Despesa corrigida";
      }
      const item = await enqueueExpense({ operationId: newOperationId(), ownerId, soldAt: isoWithOffset(), expense: input });
      engine.announceQueued(item);
      return "Despesa salva";
    });
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div role="group" aria-label="Categoria" className="grid grid-cols-2 gap-2">
        {CATEGORIES.map((c) => (
          <button
            key={c.id}
            type="button"
            aria-pressed={category === c.id}
            onClick={() => setCategory(c.id)}
            className={`min-h-12 rounded-control border px-2 text-[15px] ${
              category === c.id ? "border-lime bg-secondary-bg font-semibold text-ink" : "border-line text-muted"
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <AmountField label="Valor pago" value={value} onChange={setValue} invalid={value && !cents ? "Digite um valor válido." : null} />
      <label className="block text-sm text-muted">
        {category === "coco" ? "Quantos cocos?" : "Quantidade (opcional)"}
        <input
          inputMode="numeric"
          autoComplete="off"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value.trim())}
          className={fieldClass}
        />
      </label>
      {cents && units ? (
        <p className="tabular text-sm text-muted">{formatBRL(Math.round(cents / units))} cada</p>
      ) : null}
      <label className="block text-sm text-muted">
        Dia do pagamento
        <input type="date" value={spentOn} max={localDateISO()} onChange={(e) => setSpentOn(e.target.value)} className={fieldClass} />
      </label>
      <label className="block text-sm text-muted">
        Observação (opcional)
        <input autoComplete="off" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} className={fieldClass} />
      </label>
      {offline && <Notice tone="warn">Sem internet. Editar e cancelar só funcionam conectado.</Notice>}
      {blocked && <Notice tone="warn">Conta bloqueada. Lançamentos voltam após a liberação.</Notice>}
      <Button type="submit" size="lg" busy={busy} disabled={!ready}>
        Salvar
      </Button>
      {expense && (
        <Button
          variant={confirmCancel ? "danger" : "secondary"}
          className="w-full"
          disabled={busy || blocked || offline}
          onClick={() =>
            confirmCancel
              ? void run(async () => {
                  await cancelExpense(expense.id);
                  bumpData();
                  return "Despesa cancelada";
                })
              : setConfirmCancel(true)
          }
        >
          {confirmCancel ? "Sim, cancelar despesa" : "Cancelar esta despesa"}
        </Button>
      )}
      {error && (
        <Notice tone="error">
          <span role="alert">{error}</span>
        </Notice>
      )}
    </form>
  );
}
