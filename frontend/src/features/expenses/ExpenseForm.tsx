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
import { centsToInput, formatBRL, MAX_SALE_CENTS, isoWithOffset, localDateISO, parseBRLInput } from "@/lib/format";
import type { Expense, ExpenseInput } from "@/types/api";
import { cancelExpense, updateExpense } from "./api";
import { CATEGORIES, customCategory, isListed, unitCents } from "./categories";

export const fieldClass =
  "mt-1 min-h-12 w-full rounded-control border border-line bg-bg px-3 text-base text-ink focus:border-lime focus:outline-none";

export function ExpenseForm({ expense, onDone }: { expense: Expense | null; onDone: () => void }) {
  const { ownerId, engine, blocked, status, bumpData } = useSession();
  const announce = useAnnounce();
  const [choice, setChoice] = useState<string>(expense ? (isListed(expense.category) ? expense.category : "outros") : "");
  const [custom, setCustom] = useState(expense && !isListed(expense.category) ? expense.category : "");
  // O campo é o preço de CADA UM; o que se guarda é o total (preço × quantidade).
  const [value, setValue] = useState(() => {
    const unit = expense ? unitCents(expense.amount_cents, expense.quantity) : null;
    return unit ? centsToInput(unit) : "";
  });
  const [quantity, setQuantity] = useState(expense?.quantity ? String(expense.quantity) : "");
  const [spentOn, setSpentOn] = useState(expense?.spent_on ?? localDateISO());
  const [note, setNote] = useState(expense?.note ?? "");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const category = choice === "outros" ? customCategory(custom) : choice;
  const price = parseBRLInput(value);
  const units = /^\d{1,6}$/.test(quantity) && Number(quantity) > 0 ? Number(quantity) : null;
  const quantityOk = quantity === "" ? category !== "coco" : units !== null;
  // Despesa antiga cujo total não divide pela quantidade: sem mexer em nada, o total fica.
  const kept = expense && value === "" && units === expense.quantity ? expense.amount_cents : null;
  const total = price && quantityOk ? price * (units ?? 1) : kept;
  const tooHigh = !!total && total > MAX_SALE_CENTS;
  const cents = tooHigh ? null : total;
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
      <label className="block text-sm text-muted">
        Categoria
        <select value={choice} onChange={(e) => setChoice(e.target.value)} className={fieldClass}>
          <option value="" disabled>
            Escolha a categoria
          </option>
          {CATEGORIES.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id === "outros" ? "Outros (digitar)" : c.label}
            </option>
          ))}
        </select>
      </label>
      {choice === "outros" && (
        <label className="block text-sm text-muted">
          Qual despesa? (opcional)
          <input autoComplete="off" maxLength={40} value={custom} onChange={(e) => setCustom(e.target.value)} className={fieldClass} />
        </label>
      )}
      <label className="block text-sm text-muted">
        {category === "coco" ? "Quantos cocos?" : "Quantidade"}
        <input
          inputMode="numeric"
          autoComplete="off"
          placeholder={category === "coco" ? "" : "1"}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value.trim())}
          className={fieldClass}
        />
      </label>
      <AmountField
        label={category === "coco" ? "Preço de cada coco" : "Preço de cada um"}
        value={value}
        onChange={setValue}
        invalid={value && !price ? "Digite um valor válido." : null}
      />
      <p className="tabular text-lg font-bold" data-testid="expense-total" aria-live="polite">
        Total: {total ? formatBRL(total) : "—"}
      </p>
      {tooHigh && <Notice tone="warn">O total passa de {formatBRL(MAX_SALE_CENTS)}.</Notice>}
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
