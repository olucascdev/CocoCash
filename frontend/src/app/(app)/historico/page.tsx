"use client";
// Histórico (spec §4.4): vendas por data (mais recentes primeiro), filtros, paginação,
// pendências (outbox + revisões do servidor) em seção separada, editar/cancelar.
import { useMemo, useState } from "react";
import { addDays, formatBRL, formatCalendarDate, formatLongDate, formatTime, localDateISO } from "@/lib/format";
import { reviewReasonText, type Sale, type SalesPage, type VoiceOperation } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { PendingList } from "@/features/offline/PendingList";
import { listReviews, listSales } from "@/features/sales/api";
import { actionErrorMessage } from "@/features/sales/messages";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { ReviewDialog } from "@/features/sales/ReviewDialog";
import { StaleNotice } from "@/components/StaleNotice";
import { Button, Notice } from "@/components/ui";

type Preset = "today" | "7d" | "30d" | "custom";
type StatusFilter = "" | "completed" | "canceled";

function rangeFor(preset: Preset, custom: { from: string; to: string }) {
  const today = localDateISO();
  switch (preset) {
    case "today":
      return { from: today, to: today };
    case "7d":
      return { from: addDays(today, -6), to: today };
    case "30d":
      return { from: addDays(today, -29), to: today };
    case "custom":
      return custom;
  }
}

export default function HistoricoPage() {
  const { status } = useSession();
  const [preset, setPreset] = useState<Preset>("7d");
  const [custom, setCustom] = useState(() => ({ from: addDays(localDateISO(), -6), to: localDateISO() }));
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("");
  const range = rangeFor(preset, custom);
  const validRange = !!range.from && !!range.to && range.from <= range.to;

  const key = `sales:${range.from}:${range.to}:${statusFilter}`;
  const first = useCachedQuery<SalesPage>(
    validRange ? key : null,
    () => listSales({ from: range.from, to: range.to, status: statusFilter || undefined }),
    [key, validRange],
  );
  const reviews = useCachedQuery<{ items: VoiceOperation[] }>("reviews", listReviews, []);

  // Páginas adicionais (carregamento incremental) ligadas à chave do filtro.
  const [extra, setExtra] = useState<{ key: string; items: Sale[]; cursor: string | null } | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [edited, setEdited] = useState<Record<string, Sale>>({});
  const [editing, setEditing] = useState<Sale | null>(null);
  const [reviewing, setReviewing] = useState<VoiceOperation | null>(null);

  const extraForKey = extra?.key === key ? extra : null;
  const cursor = extraForKey ? extraForKey.cursor : first.data?.next_cursor ?? null;
  const sales = useMemo(
    () => [...(first.data?.items ?? []), ...(extraForKey?.items ?? [])].map((s) => edited[s.id] ?? s),
    [first.data, extraForKey, edited],
  );

  const groups = useMemo(() => {
    const m = new Map<string, Sale[]>();
    for (const s of sales) {
      const d = localDateISO(new Date(s.sold_at));
      if (!m.has(d)) m.set(d, []);
      m.get(d)!.push(s);
    }
    return [...m.entries()];
  }, [sales]);

  async function loadMore() {
    if (!cursor) return;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const page = await listSales({ from: range.from, to: range.to, status: statusFilter || undefined, cursor });
      setExtra({ key, items: [...(extraForKey?.items ?? []), ...page.items], cursor: page.next_cursor });
    } catch (e) {
      setMoreError(actionErrorMessage(e));
    } finally {
      setMoreBusy(false);
    }
  }

  const presetBtn = (p: Preset, label: string) => (
    <button
      type="button"
      onClick={() => setPreset(p)}
      aria-pressed={preset === p}
      className={`min-h-11 rounded-xl border-2 px-3 font-semibold ${
        preset === p ? "border-coco-700 bg-coco-700 text-white" : "border-gray-400 bg-white text-gray-900"
      }`}
    >
      {label}
    </button>
  );

  const reviewItems = reviews.data?.items ?? [];

  return (
    <div className="space-y-5 pb-4">
      <h1 className="text-2xl font-extrabold">Histórico</h1>

      {/* Pendências: não entram nos totais */}
      <section aria-labelledby="pendencias-title" className="space-y-3">
        <PendingList />
        <div id="revisoes" className="space-y-2">
          <h2 id="pendencias-title" className="text-lg font-bold">
            Precisam de revisão ({reviewItems.length})
          </h2>
          {reviewItems.length === 0 ? (
            <p className="text-base text-gray-700">
              {reviews.error && !reviews.data ? "Revisões indisponíveis sem conexão." : "Nenhuma gravação para revisar."}
            </p>
          ) : (
            <ul className="divide-y divide-gray-200 rounded-xl border border-amber-700" data-testid="reviews-list">
              {reviewItems.map((op) => (
                <li key={op.operation_id} className="flex items-center justify-between gap-2 p-3">
                  <div>
                    <p className="tabular font-semibold">{formatLongDate(op.sold_at)}, {formatTime(op.sold_at)}</p>
                    <p className="text-base text-gray-800">
                      {op.transcription ? `“${op.transcription}”` : "(nada foi entendido)"} — {reviewReasonText(op.reason)}
                    </p>
                  </div>
                  <Button onClick={() => setReviewing(op)} disabled={status === "offline"}>
                    Revisar
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Filtros */}
      <section aria-labelledby="vendas-title" className="space-y-3">
        <h2 id="vendas-title" className="text-lg font-bold">
          Vendas
        </h2>
        <div role="group" aria-label="Período" className="flex flex-wrap gap-2">
          {presetBtn("today", "Hoje")}
          {presetBtn("7d", "7 dias")}
          {presetBtn("30d", "30 dias")}
          {presetBtn("custom", "Escolher datas")}
        </div>
        {preset === "custom" && (
          <div className="grid grid-cols-2 gap-2">
            <label className="text-base font-semibold">
              De
              <input
                type="date"
                value={custom.from}
                max={localDateISO()}
                onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                className="mt-1 min-h-11 w-full rounded-xl border-2 border-gray-500 px-2"
              />
            </label>
            <label className="text-base font-semibold">
              Até
              <input
                type="date"
                value={custom.to}
                onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                className="mt-1 min-h-11 w-full rounded-xl border-2 border-gray-500 px-2"
              />
            </label>
          </div>
        )}
        {!validRange && <Notice tone="error">A data inicial deve ser anterior à final.</Notice>}
        <label className="block text-base font-semibold">
          Situação
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="mt-1 min-h-11 w-full rounded-xl border-2 border-gray-500 bg-white px-2"
          >
            <option value="">Todas</option>
            <option value="completed">Confirmadas</option>
            <option value="canceled">Canceladas</option>
          </select>
        </label>

        <StaleNotice cachedAt={first.cachedAt} error={first.error} hasData={!!first.data} />

        {first.loading && !first.data && <p role="status">Carregando…</p>}
        {first.data && sales.length === 0 && (
          <p className="text-base text-gray-700">
            Nenhuma venda entre {formatCalendarDate(range.from)} e {formatCalendarDate(range.to)}.
          </p>
        )}

        <div data-testid="sales-history">
          {groups.map(([day, items]) => (
            <section key={day} aria-label={formatCalendarDate(day)} className="mb-3">
              <h3 className="sticky top-0 bg-white py-1 text-base font-bold text-gray-800">{formatCalendarDate(day)}</h3>
              <ul className="divide-y divide-gray-200">
                {items.map((sale) => (
                  <li key={sale.id} className="flex items-center justify-between gap-2 py-1">
                    <div>
                      <span
                        className={`tabular text-lg font-bold ${sale.status === "canceled" ? "text-gray-500 line-through" : ""}`}
                      >
                        {formatBRL(sale.amount_cents)}
                      </span>
                      <span className="ml-2 tabular text-base text-gray-800">{formatTime(sale.sold_at)}</span>
                      {sale.status === "canceled" && (
                        <span className="ml-2 rounded bg-gray-200 px-1.5 text-sm font-semibold text-gray-900">Cancelada</span>
                      )}
                      {sale.source !== "voice" && <span className="ml-2 text-sm text-gray-700">({sale.source})</span>}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditing(sale)}
                      className="min-h-11 rounded-xl px-3 font-semibold text-coco-800 underline-offset-2 hover:underline"
                      aria-label={`${sale.status === "canceled" ? "Ver" : "Editar"} venda de ${formatBRL(sale.amount_cents)} às ${formatTime(sale.sold_at)}`}
                    >
                      {sale.status === "canceled" ? "Ver" : "Editar"}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        {cursor && !first.cachedAt && (
          <Button variant="secondary" className="w-full" onClick={loadMore} busy={moreBusy}>
            Carregar mais
          </Button>
        )}
        {moreError && <Notice tone="error">{moreError}</Notice>}
      </section>

      <SaleEditDialog
        sale={editing}
        onClose={() => setEditing(null)}
        onChanged={(s) => setEdited((m) => ({ ...m, [s.id]: s }))}
      />
      <ReviewDialog op={reviewing} onClose={() => setReviewing(null)} />
    </div>
  );
}
