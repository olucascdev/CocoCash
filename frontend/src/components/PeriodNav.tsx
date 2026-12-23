"use client";
// Dia/Semana/Mês com navegação entre períodos (Relatórios e Despesas).
import { ChevronLeft, ChevronRight } from "lucide-react";
import { addDays, addMonths, formatCalendarDate, localDateISO } from "@/lib/format";
import type { Period } from "@/types/api";

const PERIODS: { id: Period; label: string }[] = [
  { id: "day", label: "Dia" },
  { id: "week", label: "Semana" },
  { id: "month", label: "Mês" },
];

const MONTHS = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];
export const WEEKDAYS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export function weekdayOf(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Limites locais do período devolvidos pelo servidor (`end_local` exclusivo). */
export type PeriodBounds = { start_local: string; end_local: string } | null;

function shift(period: Period, date: string, dir: -1 | 1): string {
  if (period === "day") return addDays(date, dir);
  if (period === "week") return addDays(date, 7 * dir);
  return addMonths(date, dir);
}

function periodTitle(period: Period, date: string, r: PeriodBounds): string {
  if (period === "day") return `${WEEKDAYS[weekdayOf(date)]}, ${formatCalendarDate(date)}`;
  if (period === "month") {
    const [y, m] = date.split("-").map(Number);
    return `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} de ${y}`;
  }
  if (r) return `${formatCalendarDate(r.start_local)} a ${formatCalendarDate(addDays(r.end_local, -1))}`;
  return `Semana de ${formatCalendarDate(date)}`;
}

/** O período da data âncora contém hoje? */
export function containsToday(period: Period, date: string, r: PeriodBounds): boolean {
  const today = localDateISO();
  if (period === "day") return date >= today;
  if (period === "month") return date.slice(0, 7) >= today.slice(0, 7);
  if (r) return r.end_local > today;
  return date >= today;
}

export function PeriodNav({
  period,
  date,
  bounds,
  onPeriod,
  onDate,
}: {
  period: Period;
  date: string;
  bounds: PeriodBounds;
  onPeriod: (p: Period) => void;
  onDate: (d: string) => void;
}) {
  const isCurrent = containsToday(period, date, bounds);
  return (
    <>
      <div role="tablist" aria-label="Período" className="grid grid-cols-3 gap-1 rounded-full border border-line bg-bg-2 p-1">
        {PERIODS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={period === p.id}
            onClick={() => onPeriod(p.id)}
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
          onClick={() => onDate(shift(period, date, -1))}
          aria-label="Período anterior"
          className="flex h-12 w-12 items-center justify-center rounded-full border border-line text-ink hover:border-lime"
        >
          <ChevronLeft aria-hidden className="h-5 w-5" />
        </button>
        <div className="text-center">
          <p className="text-sm font-semibold" aria-live="polite" data-testid="period-title">
            {periodTitle(period, date, bounds)}
          </p>
          {!isCurrent && (
            <button
              type="button"
              onClick={() => onDate(localDateISO())}
              className="min-h-12 px-2 text-sm font-semibold text-lime underline underline-offset-4"
            >
              Voltar para o atual
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => onDate(shift(period, date, 1))}
          disabled={isCurrent}
          aria-label="Próximo período"
          className="flex h-12 w-12 items-center justify-center rounded-full border border-line text-ink hover:border-lime disabled:opacity-40 disabled:hover:border-line"
        >
          <ChevronRight aria-hidden className="h-5 w-5" />
        </button>
      </div>
    </>
  );
}
