"use client";
// Relatórios (spec §4.5): Dia/Semana/Mês, navegação de períodos, total, contagem,
// ticket médio, média diária e gráfico de barras em CSS (sem biblioteca).
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { api } from "@/lib/api/client";
import {
  addDays,
  addMonths,
  daysBetween,
  divideCentsHalfUp,
  formatBRL,
  formatCalendarDate,
  localDateISO,
  pluralVendas,
} from "@/lib/format";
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
const WEEKDAY_INITIALS = ["D", "S", "T", "Q", "Q", "S", "S"];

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
  if (period === "week")
    return { short: WEEKDAY_INITIALS[weekdayOf(b.label)], long: `${WEEKDAYS[weekdayOf(b.label)]} ${formatCalendarDate(b.label)}` };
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

/** Dias do período já decorridos (inclui hoje); períodos passados contam todos os dias. */
function elapsedDays(r: Report): number {
  const today = localDateISO();
  if (today < r.start_local) return 0;
  const end = today < r.end_local ? addDays(today, 1) : r.end_local;
  return daysBetween(r.start_local, end);
}

/** Barra em destaque: o bucket atual (hoje/hora atual) ou, no passado, o maior. */
function highlightIndex(period: Period, r: Report, current: boolean): number {
  if (current) {
    if (period === "day") {
      const hour = new Intl.DateTimeFormat("pt-BR", {
        timeZone: "America/Sao_Paulo",
        hour: "2-digit",
        hourCycle: "h23",
      }).format(new Date());
      return r.series.findIndex((b) => b.label === hour.padStart(2, "0"));
    }
    const today = localDateISO();
    return r.series.findIndex((b) => b.label === today);
  }
  let best = -1;
  r.series.forEach((b, i) => {
    if (b.total_cents > 0 && (best < 0 || b.total_cents > r.series[best].total_cents)) best = i;
  });
  return best;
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
  const hi = r ? highlightIndex(period, r, isCurrent) : -1;
  const days = r ? elapsedDays(r) : 0;

  return (
    <div className="space-y-4 pb-4">
      <div role="tablist" aria-label="Período" className="grid grid-cols-3 gap-1 rounded-full border border-line bg-bg-2 p-1">
        {PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={period === p.id}
            onClick={() => setPeriod(p.id)}
            className={`min-h-12 rounded-full text-[15px] transition-colors ${
              period === p.id ? "bg-secondary-bg font-semibold text-ink" : "text-muted hover:text-ink"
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
          className="flex h-12 w-12 items-center justify-center rounded-full border border-line text-ink hover:border-lime"
        >
          <ChevronLeft aria-hidden className="h-5 w-5" />
        </button>
        <div className="text-center">
          <p className="text-sm font-semibold" aria-live="polite" data-testid="period-title">
            {periodTitle(period, date, r)}
          </p>
          {!isCurrent && (
            <button
              type="button"
              onClick={() => setDate(localDateISO())}
              className="min-h-12 px-2 text-sm font-semibold text-lime underline underline-offset-4"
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
          className="flex h-12 w-12 items-center justify-center rounded-full border border-line text-ink hover:border-lime disabled:opacity-40 disabled:hover:border-line"
        >
          <ChevronRight aria-hidden className="h-5 w-5" />
        </button>
      </div>

      <StaleNotice cachedAt={q.cachedAt} error={q.error} hasData={!!r} />
      {q.loading && !r && (
        <p role="status" className="text-sm text-muted">
          Carregando…
        </p>
      )}

      {r && (
        <>
          <div className="rounded-card border border-line bg-bg-2 p-4">
            <p className="text-sm font-medium text-muted">Faturamento total</p>
            <p className="tabular mt-1 font-display text-[2rem] leading-[2.375rem] font-bold tracking-tight" data-testid="report-total">
              {formatBRL(r.total_cents)}
            </p>
          </div>

          {r.sales_count === 0 ? (
            <p className="text-sm text-muted">Nenhuma venda neste período.</p>
          ) : (
            <section aria-labelledby="grafico-title" className="rounded-card border border-line bg-bg-2 p-4">
              <h2 id="grafico-title" className="sr-only">
                {period === "day" ? "Faturamento por hora" : "Faturamento por dia"}
              </h2>
              <ol className={`flex h-40 items-end ${period === "week" ? "gap-3" : "gap-[2px]"}`} data-testid="report-chart">
                {r.series.map((b, i) => {
                  const { long } = bucketLabel(period, b);
                  const h = max > 0 ? Math.round((b.total_cents / max) * 100) : 0;
                  const highlight = i === hi;
                  return (
                    <li key={b.start} className="flex h-full min-w-0 flex-1 flex-col justify-end">
                      <span className="sr-only">
                        {long}: {formatBRL(b.total_cents)}, {pluralVendas(b.sales_count)}
                        {highlight ? (isCurrent ? " (atual)" : " (maior)") : ""}
                      </span>
                      <div
                        aria-hidden
                        title={`${long}: ${formatBRL(b.total_cents)}`}
                        className={`w-full rounded-t-[3px] ${
                          b.total_cents > 0 ? (highlight ? "bg-lime" : "bg-lime-dim") : "bg-surface-2"
                        }`}
                        style={{ height: b.total_cents > 0 ? `${Math.max(h, 3)}%` : "2px" }}
                      />
                    </li>
                  );
                })}
              </ol>
              <div aria-hidden className={`mt-2 flex text-xs text-muted ${period === "week" ? "gap-3" : "gap-[2px]"}`}>
                {r.series.map((b, i) => {
                  const { short } = bucketLabel(period, b);
                  const show = period === "week" || (period === "day" ? i % 6 === 0 : i % 7 === 0);
                  return (
                    <span
                      key={b.start}
                      className={`min-w-0 flex-1 overflow-visible text-center whitespace-nowrap ${
                        i === hi && show ? "font-bold text-lime" : ""
                      }`}
                    >
                      {show ? short : ""}
                    </span>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-muted">
                {period === "day" ? "Por hora (0h–23h)." : "Por dia."} Barra clara:{" "}
                {isCurrent ? (period === "day" ? "hora atual" : "hoje") : "maior valor"}.
              </p>
            </section>
          )}

          <dl className="grid grid-cols-2 gap-3 [&>div]:rounded-card [&>div]:border [&>div]:border-line [&>div]:bg-bg-2 [&>div]:p-3" data-testid="report-metrics">
            <div>
              <dt className="text-sm text-muted">Total de vendas</dt>
              <dd className="tabular text-xl font-bold" data-testid="report-count">
                {r.sales_count}
              </dd>
            </div>
            <div>
              <dt className="text-sm text-muted">Ticket médio</dt>
              <dd className="tabular text-xl font-bold" data-testid="report-average">
                {formatBRL(r.average_ticket_cents)}
              </dd>
            </div>
            {r.receivable_cents !== undefined && (
              <div>
                <dt className="text-sm text-muted">A receber no fiado (hoje)</dt>
                <dd className="tabular text-xl font-bold" data-testid="report-receivable">
                  {formatBRL(r.receivable_cents)}
                </dd>
              </div>
            )}
            {period !== "day" && (
              <div>
                <dt className="text-sm text-muted">
                  Média diária{" "}
                  <span className="text-xs">
                    ({days === 1 ? "1 dia" : `${days} dias`}
                    {isCurrent ? " até hoje" : ""})
                  </span>
                </dt>
                <dd className="tabular text-xl font-bold" data-testid="report-daily">
                  {formatBRL(divideCentsHalfUp(r.total_cents, days))}
                </dd>
              </div>
            )}
          </dl>
        </>
      )}

      {outbox.length > 0 && (
        <Notice tone="warn" className="text-sm">
          {outbox.length === 1
            ? "1 envio pendente não está incluído"
            : `${outbox.length} envios pendentes não estão incluídos`}{" "}
          nestes números.
        </Notice>
      )}
      <p className="text-xs text-muted">
        Valores informados por voz e corrigidos por você. Não são lucro nem pagamentos conferidos. Vendas canceladas e
        revisões pendentes não entram.
      </p>
    </div>
  );
}
