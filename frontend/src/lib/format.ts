// Formatação BRL, datas no fuso do negócio e entrada de valor sem float.

export const BUSINESS_TZ = "America/Sao_Paulo";
export const MAX_SALE_CENTS = 1_000_000; // R$ 10.000,00 (spec §6.1; backend valida de novo)

/** Formata centavos inteiros como "R$ 1.234,56" sem passar por float. */
export function formatBRL(cents: number): string {
  if (!Number.isSafeInteger(cents)) return "R$ —";
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const reais = Math.floor(abs / 100);
  const centavos = abs % 100;
  const reaisStr = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}R$ ${reaisStr},${String(centavos).padStart(2, "0")}`;
}

/**
 * Converte texto digitado ("15", "15,5", "R$ 1.234,56", "7.50") em centavos.
 * Retorna null se inválido, <= 0 ou acima do limite. Não usa float.
 */
export function parseBRLInput(input: string, max = MAX_SALE_CENTS): number | null {
  const s = input.trim().replace(/^r\$\s*/i, "").replace(/\s+/g, "");
  if (!s) return null;
  if (!/^[\d.,]+$/.test(s)) return null;

  let intPart: string;
  let fracPart = "";
  const lastComma = s.lastIndexOf(",");
  if (lastComma >= 0) {
    // vírgula é o separador decimal; pontos antes dela são milhar
    intPart = s.slice(0, lastComma);
    fracPart = s.slice(lastComma + 1);
    if (fracPart.includes(".") || fracPart.includes(",")) return null;
    if (intPart.includes(",")) return null;
    if (intPart.includes(".") && !/^\d{1,3}(\.\d{3})+$/.test(intPart)) return null;
    intPart = intPart.replace(/\./g, "");
  } else {
    const dots = s.split(".").length - 1;
    if (dots === 0) {
      intPart = s;
    } else if (dots === 1 && /^\d+\.\d{1,2}$/.test(s)) {
      // "7.50" → decimal (teclados com ponto)
      [intPart, fracPart] = s.split(".");
    } else if (/^\d{1,3}(\.\d{3})+$/.test(s)) {
      intPart = s.replace(/\./g, "");
    } else {
      return null;
    }
  }
  if (intPart === "") intPart = "0";
  if (!/^\d+$/.test(intPart) || (fracPart && !/^\d{1,2}$/.test(fracPart))) return null;
  if (intPart.length > 9) return null;

  const cents = Number(intPart) * 100 + Number(fracPart.padEnd(2, "0") || "0");
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > max) return null;
  return cents;
}

/** Valor em centavos para preencher um campo de edição ("15,00"). */
export function centsToInput(cents: number): string {
  return formatBRL(cents).replace(/^R\$\s/, "");
}

const timeFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: BUSINESS_TZ,
  hour: "2-digit",
  minute: "2-digit",
});
const dateFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: BUSINESS_TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
const longDateFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: BUSINESS_TZ,
  weekday: "long",
  day: "numeric",
  month: "long",
});

export function formatTime(iso: string): string {
  return timeFmt.format(new Date(iso));
}
export function formatDate(iso: string): string {
  return dateFmt.format(new Date(iso));
}
export function formatDateTime(iso: string): string {
  return `${formatDate(iso)} ${formatTime(iso)}`;
}
export function formatLongDate(iso: string): string {
  return longDateFmt.format(new Date(iso));
}

/** Data local (YYYY-MM-DD) no fuso do negócio para o instante dado. */
export function localDateISO(d: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BUSINESS_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Soma dias a uma data de calendário YYYY-MM-DD (aritmética em UTC, sem fuso). */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return t.toISOString().slice(0, 10);
}

export function addMonths(date: string, months: number): string {
  const [y, m] = date.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + months, 1));
  return t.toISOString().slice(0, 10);
}

/** Formata uma data de calendário (YYYY-MM-DD) como "14/12/2026". */
export function formatCalendarDate(date: string): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Instante atual em ISO 8601 com o offset local do aparelho ("2026-12-14T16:10:00.000-03:00"). */
export function isoWithOffset(d: Date = new Date()): string {
  const pad = (n: number, l = 2) => String(Math.abs(n)).padStart(l, "0");
  const offMin = -d.getTimezoneOffset();
  const sign = offMin >= 0 ? "+" : "-";
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.trunc(offMin / 60))}:${pad(offMin % 60)}`
  );
}

export function pluralVendas(n: number): string {
  return n === 1 ? "1 venda" : `${n} vendas`;
}

/** Divisão de centavos com arredondamento half-up (mesma regra do ticket médio, D-05). */
export function divideCentsHalfUp(totalCents: number, divisor: number): number {
  if (!Number.isSafeInteger(totalCents) || !Number.isSafeInteger(divisor) || divisor <= 0) return 0;
  return Math.floor((2 * totalCents + divisor) / (2 * divisor));
}

/** Dias de calendário entre duas datas YYYY-MM-DD (to exclusivo). */
export function daysBetween(from: string, toExclusive: string): number {
  const [y1, m1, d1] = from.split("-").map(Number);
  const [y2, m2, d2] = toExclusive.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}
