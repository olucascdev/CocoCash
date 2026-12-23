// Média de venda por coco (docs/api.md §5.2). O cálculo é do servidor.
import { Notice } from "@/components/ui";
import { formatBRL, formatCalendarDate } from "@/lib/format";
import type { Coconuts } from "@/types/api";
import { quantityText } from "./categories";

export function CoconutSummary({ data }: { data: Coconuts }) {
  const cocos = (n: number) => quantityText("coco", n);
  const range =
    data.from === data.to ? formatCalendarDate(data.from) : `${formatCalendarDate(data.from)} a ${formatCalendarDate(data.to)}`;
  return (
    <section aria-label="Média por coco" className="rounded-card border border-line bg-bg-2 p-4" data-testid="coconuts">
      <p className="text-sm font-medium text-muted">Média por coco</p>
      <p className="tabular mt-1 font-display text-2xl font-bold" data-testid="coconut-average">
        {data.used > 0 ? formatBRL(data.average_cents) : "—"}
      </p>
      <p className="tabular text-sm text-muted">
        {formatBRL(data.sales_cents)} em vendas ÷ {cocos(data.used)} {data.basis === "count" ? "que saíram" : "comprados"} ({range})
      </p>
      {data.bought > 0 && (
        <p className="tabular mt-2 text-sm">
          Comprados no período: {cocos(data.bought)} por {formatBRL(data.cost_cents)}
        </p>
      )}
      {data.remaining !== null && <p className="tabular text-sm">Sobraram: {cocos(data.remaining)}</p>}
      {data.mismatch ? (
        <Notice tone="warn" className="mt-2 text-sm">
          Sobraram mais cocos do que o app tinha anotado. Faltou lançar alguma compra?
        </Notice>
      ) : (
        data.basis === "purchase" && (
          <p className="mt-2 text-sm text-muted">Informe quantos cocos sobraram para a média ficar mais certa.</p>
        )
      )}
    </section>
  );
}
