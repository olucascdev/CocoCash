"use client";
// Despesas do dia a dia: total por período, lançamento, sobra de cocos e média por coco.
import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { useAnnounce } from "@/components/Announcer";
import { Dialog } from "@/components/Dialog";
import { PeriodNav } from "@/components/PeriodNav";
import { StaleNotice } from "@/components/StaleNotice";
import { Button, Notice } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import { getExpenses, setCoconutCount } from "@/features/expenses/api";
import { categoryLabel, quantityText } from "@/features/expenses/categories";
import { CoconutSummary } from "@/features/expenses/CoconutSummary";
import { ExpenseForm, fieldClass } from "@/features/expenses/ExpenseForm";
import { PendingList } from "@/features/offline/PendingList";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { actionErrorMessage } from "@/features/sales/messages";
import { api } from "@/lib/api/client";
import { formatBRL, formatCalendarDate, localDateISO } from "@/lib/format";
import type { Expense, ExpensesList, Period, Report } from "@/types/api";

export default function DespesasPage() {
  const { blocked, status } = useSession();
  const [period, setPeriod] = useState<Period>("day");
  const [date, setDate] = useState(() => localDateISO());
  const [form, setForm] = useState<{ expense: Expense | null } | null>(null);
  const [counting, setCounting] = useState(false);

  const q = useCachedQuery<ExpensesList>(`expenses:${period}:${date}`, () => getExpenses(period, date), [period, date]);
  const data = q.data && q.data.period === period && q.data.date === date ? q.data : null;
  // A média por coco vem do relatório do mesmo período (e do mesmo snapshot offline).
  const rq = useCachedQuery<Report>(
    `report:${period}:${date}`,
    () => api.json<Report>(`/reports?period=${period}&date=${date}`),
    [period, date],
  );
  const report = rq.data && rq.data.period === period && rq.data.date === date ? rq.data : null;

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
      <Button variant="secondary" className="w-full" disabled={blocked || status === "offline"} onClick={() => setCounting(true)}>
        Cocos que sobraram
      </Button>
      {data?.last_count && (
        <p className="tabular text-sm text-muted" data-testid="last-count">
          Última contagem: {quantityText("coco", data.last_count.remaining)} em {formatCalendarDate(data.last_count.date)}
        </p>
      )}

      <StaleNotice cachedAt={q.cachedAt} error={q.error} hasData={!!data} />
      <PendingList />

      {report?.coconuts && <CoconutSummary data={report.coconuts} />}

      {data && data.items.length === 0 && <p className="text-sm text-muted">Nenhuma despesa neste período.</p>}
      <ul className="divide-y divide-line" data-testid="expenses">
        {data?.items.map((e) => {
          const canceled = !!e.canceled_at;
          return (
            <li key={e.id} className="flex min-h-14 items-center gap-3 py-2">
              <div className={`min-w-0 flex-1 leading-tight ${canceled ? "text-muted line-through" : ""}`}>
                <p className="tabular text-base font-semibold">
                  {categoryLabel(e.category)} · {formatBRL(e.amount_cents)}
                </p>
                <p className="tabular text-[13px] break-words text-muted">
                  {formatCalendarDate(e.spent_on)}
                  {e.quantity ? ` · ${quantityText(e.category, e.quantity)}` : ""}
                  {e.note ? ` · ${e.note}` : ""}
                  {canceled ? " · Cancelada" : ""}
                </p>
              </div>
              {!canceled && (
                <button
                  type="button"
                  onClick={() => setForm({ expense: e })}
                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
                  aria-label={`Editar ${categoryLabel(e.category)} de ${formatBRL(e.amount_cents)}`}
                >
                  <Pencil aria-hidden className="h-4 w-4" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <Dialog open={!!form} onClose={() => setForm(null)} title={form?.expense ? "Editar despesa" : "Nova despesa"}>
        {form && <ExpenseForm expense={form.expense} onDone={() => setForm(null)} />}
      </Dialog>
      <Dialog open={counting} onClose={() => setCounting(false)} title="Cocos que sobraram">
        {counting && <CountForm onDone={() => setCounting(false)} />}
      </Dialog>
    </div>
  );
}

function CountForm({ onDone }: { onDone: () => void }) {
  const { bumpData } = useSession();
  const announce = useAnnounce();
  const [value, setValue] = useState("");
  const [date, setDate] = useState(() => localDateISO());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const valid = /^\d{1,6}$/.test(value) && !!date;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await setCoconutCount(date, Number(value));
      announce("Contagem salva");
      bumpData();
      onDone();
    } catch (err) {
      setError(actionErrorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <label className="block text-sm text-muted">
        Quantos cocos ainda tem?
        <input
          autoFocus
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value.trim())}
          className={fieldClass}
        />
      </label>
      <label className="block text-sm text-muted">
        No fim do dia
        <input type="date" value={date} max={localDateISO()} onChange={(e) => setDate(e.target.value)} className={fieldClass} />
      </label>
      <Button type="submit" size="lg" busy={busy} disabled={!valid}>
        Salvar
      </Button>
      {error && (
        <Notice tone="error">
          <span role="alert">{error}</span>
        </Notice>
      )}
    </form>
  );
}
