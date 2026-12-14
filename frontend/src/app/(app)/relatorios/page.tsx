"use client";
// Relatórios (spec §4.5): Dia/Semana/Mês, navegação de períodos, total, contagem,
// ticket médio e gráfico de barras em CSS (sem biblioteca).
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "@/lib/api/client";
import { addDays, addMonths, formatBRL, formatCalendarDate, localDateISO, pluralVendas } from "@/lib/format";
import type { Period, Report, ReportBucket } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { StaleNotice } from "@/components/StaleNotice";
import { Notice } from "@/components/ui";

const PERIODS: { id: Period; label: string }[] = [
  { id: "day", label: "Dia" },
  { id: "week", label: "Semana" },
  { id: "month", label: "Mês" },
];

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

function weekdayOf(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function shift(period: Period, date: string, dir: -1 | 1): string {
  if (period === "day") return addDays(date, dir);
  if (period === "week") return addDays(date, 7 * dir);
  return addMonths(date, dir);
}

function periodTitle(period: Period, date: string, r: Report | null): string {
  if (period === "day") return `${WEEKDAYS[weekdayOf(date)]}, ${formatCalendarDate(date)}`;
  if (period === "month") {
    const [y, m] = date.split("-").map(Number);
    return `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} de ${y}`;
  }
  if (r) return `${formatCalendarDate(r.start_local)} a ${formatCalendarDate(addDays(r.end_local, -1))}`;
  return `Semana de ${formatCalendarDate(date)}`;
}

function bucketLabel(period: Period, b: ReportBucket): { short: string; long: string } {
  if (period === "day") return { short: b.label, long: `${b.label}h` };
  if (period === "week") return { short: WEEKDAYS[weekdayOf(b.label)], long: formatCalendarDate(b.label) };
  return { short: String(Number(b.label.slice(8, 10))), long: formatCalendarDate(b.label) };
}

/** O período da data âncora contém hoje? */
function containsToday(period: Period, date: string, r: Report | null): boolean {
  const today = localDateISO();
  if (period === "day") return date >= today;
  if (period === "month") return date.slice(0, 7) >= today.slice(0, 7);
  if (r) return r.end_local > today;
  return date >= today;
}

export default function RelatoriosPage() {
  const { outbox } = useSession();
  const [period, setPeriod] = useState<Period>("day");
  const [date, setDate] = useState(() => localDateISO());

  const q = useCachedQuery<Report>(
    `report:${period}:${date}`,
    () => api.json<Report>(`/reports?period=${period}&date=${date}`),
    [period, date],
  );
  const r = q.data && q.data.period === period && q.data.date === date ? q.data : null;
  const isCurrent = containsToday(period, date, r);
  const max = r ? Math.max(0, ...r.series.map((b) => b.total_cents)) : 0;

  return (
    <div className="space-y-4 pb-4">
      <h1 className="text-2xl font-extrabold">Relatórios</h1>

      <div role="tablist" aria-label="Período" className="grid grid-cols-3 gap-1 rounded-xl bg-gray-100 p-1">
        {PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={period === p.id}
            onClick={() => setPeriod(p.id)}
            className={`min-h-11 rounded-lg font-semibold ${
              period === p.id ? "bg-coco-700 text-white" : "text-gray-900 hover:bg-white"
            }`}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setDate((d) => shift(period, d, -1))}
          aria-label="Período anterior"
          className="flex h-11 w-11 items-center justify-center rounded-xl border-2 border-gray-400"
        >
          <ChevronLeft aria-hidden className="h-6 w-6" />
        </button>
        <div className="text-center">
          <p className="text-lg font-bold" aria-live="polite" data-testid="period-title">
            {periodTitle(period, date, r)}
          </p>
          {!isCurrent && (
            <button
              type="button"
              onClick={() => setDate(localDateISO())}
              className="min-h-11 px-2 font-semibold text-coco-800 underline"
            >
              Voltar para o atual
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setDate((d) => shift(period, d, 1))}
          disabled={isCurrent}
          aria-label="Próximo período"
          className="flex h-11 w-11 items-center justify-center rounded-xl border-2 border-gray-400 disabled:opacity-40"
        >
          <ChevronRight aria-hidden className="h-6 w-6" />
        </button>
      </div>

      <StaleNotice cachedAt={q.cachedAt} error={q.error} hasData={!!r} />
      {q.loading && !r && <p role="status">Carregando…</p>}

      {r && (
        <>
          <dl className="grid grid-cols-2 gap-3" data-testid="report-metrics">
            <div className="col-span-2 rounded-2xl bg-coco-50 p-4">
              <dt className="text-base font-semibold text-gray-800">Faturamento informado</dt>
              <dd className="tabular text-4xl font-extrabold" data-testid="report-total">
                {formatBRL(r.total_cents)}
              </dd>
            </div>
            <div className="rounded-2xl border border-gray-300 p-3">
              <dt className="text-base font-semibold text-gray-800">Vendas</dt>
              <dd className="tabular text-2xl font-bold" data-testid="report-count">
                {r.sales_count}
              </dd>
            </div>
            <div className="rounded-2xl border border-gray-300 p-3">
              <dt className="text-base font-semibold text-gray-800">Ticket médio</dt>
              <dd className="tabular text-2xl font-bold" data-testid="report-average">
                {formatBRL(r.average_ticket_cents)}
              </dd>
            </div>
          </dl>

          {r.sales_count === 0 ? (
            <p className="text-base text-gray-700">Nenhuma venda neste período.</p>
          ) : (
            <section aria-labelledby="grafico-title">
              <h2 id="grafico-title" className="mb-2 text-lg font-bold">
                {period === "day" ? "Por hora" : "Por dia"}
              </h2>
              <ol className="flex h-44 items-end gap-[2px] border-b-2 border-gray-400" data-testid="report-chart">
                {r.series.map((b) => {
                  const { long } = bucketLabel(period, b);
                  const h = max > 0 ? Math.round((b.total_cents / max) * 100) : 0;
                  return (
                    <li key={b.start} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                      <span className="sr-only">
                        {long}: {formatBRL(b.total_cents)}, {pluralVendas(b.sales_count)}
                      </span>
                      <div
                        aria-hidden
                        title={`${long}: ${formatBRL(b.total_cents)}`}
                        className={`w-full rounded-t ${b.total_cents > 0 ? "bg-coco-700" : ""}`}
                        style={{ height: `${b.total_cents > 0 ? Math.max(h, 2) : 0}%` }}
                      />
                    </li>
                  );
                })}
              </ol>
              <div aria-hidden className="mt-1 flex gap-[2px] text-xs text-gray-700">
                {r.series.map((b, i) => {
                  const { short } = bucketLabel(period, b);
                  const show = period === "week" || (period === "day" ? i % 3 === 0 : i % 5 === 0);
                  return (
                    <span key={b.start} className="min-w-0 flex-1 overflow-visible text-center whitespace-nowrap">
                      {show ? short : ""}
                    </span>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {outbox.length > 0 && (
        <Notice tone="warn">
          {outbox.length === 1 ? "1 gravação pendente não está incluída" : `${outbox.length} gravações pendentes não estão incluídas`} nestes
          números.
        </Notice>
      )}
      <p className="text-sm text-gray-700">
        Valores informados por voz e corrigidos por você. Não são lucro nem pagamentos conferidos. Vendas canceladas e
        revisões pendentes não entram.
      </p>
    </div>
  );
}
