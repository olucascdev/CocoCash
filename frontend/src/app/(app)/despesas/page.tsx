"use client";
// Despesas do dia a dia: total por período e lançamento.
import { useState } from "react";
import { ArrowDownCircle, Pencil, Plus } from "lucide-react";
import { Dialog } from "@/components/Dialog";
import { PeriodNav } from "@/components/PeriodNav";
import { StaleNotice } from "@/components/StaleNotice";
import { Button } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import { getExpenses } from "@/features/expenses/api";
import { categoryLabel, quantityText, unitCents } from "@/features/expenses/categories";
import { ExpenseForm } from "@/features/expenses/ExpenseForm";
import { PendingList } from "@/features/offline/PendingList";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { formatBRL, formatCalendarDate, localDateISO } from "@/lib/format";
import type { Expense, ExpensesList, Period } from "@/types/api";

export default function DespesasPage() {
  const { blocked } = useSession();
  const [period, setPeriod] = useState<Period>("day");
  const [date, setDate] = useState(() => localDateISO());
  const [form, setForm] = useState<{ expense: Expense | null } | null>(null);

  const q = useCachedQuery<ExpensesList>(`expenses:${period}:${date}`, () => getExpenses(period, date), [period, date]);
  const data = q.data && q.data.period === period && q.data.date === date ? q.data : null;
  // Cancelada sai da tela (o registro continua no servidor, fora das somas).
  const items = data?.items.filter((e) => !e.canceled_at);

  return (
    <div className="space-y-4 pb-4">
      <PeriodNav period={period} date={date} bounds={data} onPeriod={setPeriod} onDate={setDate} />

      <div className="rounded-card border border-line bg-bg-2 p-4">
        <p className="text-sm font-medium text-muted">Total de despesas</p>
        <p className="tabular mt-1 font-display text-[2rem] leading-[2.375rem] font-bold tracking-tight" data-testid="expenses-total">
          {data ? formatBRL(data.total_cents) : q.loading ? "…" : "R$ —"}
        </p>
      </div>

      <Button size="lg" disabled={blocked} onClick={() => setForm({ expense: null })}>
        <Plus aria-hidden className="h-5 w-5" /> Lançar despesa
      </Button>
      <StaleNotice cachedAt={q.cachedAt} error={q.error} hasData={!!data} />
      <PendingList />

      {items && items.length === 0 && <p className="text-sm text-muted">Nenhuma despesa neste período.</p>}
      <ul className="divide-y divide-line" data-testid="expenses">
        {items?.map((e) => (
          <li key={e.id} className="flex min-h-14 items-center gap-3 py-2">
            {/* dinheiro que saiu */}
            <ArrowDownCircle aria-hidden className="h-6 w-6 shrink-0 text-danger" />
            <div className="min-w-0 flex-1 leading-tight">
              <p className="tabular text-base font-semibold">
                {categoryLabel(e.category)} · {formatBRL(e.amount_cents)}
              </p>
              <p className="tabular text-[13px] break-words text-muted">
                {formatCalendarDate(e.spent_on)}
                {e.quantity ? ` · ${quantityText(e.category, e.quantity)}` : ""}
                {e.quantity && unitCents(e.amount_cents, e.quantity)
                  ? ` × ${formatBRL(unitCents(e.amount_cents, e.quantity)!)}`
                  : ""}
                {e.note ? ` · ${e.note}` : ""}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setForm({ expense: e })}
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
              aria-label={`Editar ${categoryLabel(e.category)} de ${formatBRL(e.amount_cents)}`}
            >
              <Pencil aria-hidden className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>

      <Dialog open={!!form} onClose={() => setForm(null)} title={form?.expense ? "Editar despesa" : "Nova despesa"}>
        {form && <ExpenseForm expense={form.expense} onDone={() => setForm(null)} />}
      </Dialog>
    </div>
  );
}
