"use client";
// Histórico (spec §4.4): vendas por data (mais recentes primeiro), filtros, paginação,
// pendências (outbox + revisões do servidor) em seção separada, editar/cancelar.
import { useMemo, useState } from "react";
import { addDays, formatBRL, formatCalendarDate, formatDateTime, formatTime, localDateISO } from "@/lib/format";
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
type StatusFilter = "all" | "completed" | "canceled";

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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("completed");
  const range = rangeFor(preset, custom);
  const validRange = !!range.from && !!range.to && range.from <= range.to;

  const key = `sales:${range.from}:${range.to}:${statusFilter}`;
  const first = useCachedQuery<SalesPage>(
    validRange ? key : null,
    () => listSales({ from: range.from, to: range.to, status: statusFilter === "all" ? undefined : statusFilter }),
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
  // Padrão: só concluídas. Venda cancelada aqui mesmo (Editar › cancelar) sai da lista na hora.
  const sales = useMemo(
    () =>
      [...(first.data?.items ?? []), ...(extraForKey?.items ?? [])]
        .map((s) => edited[s.id] ?? s)
        .filter((s) => statusFilter === "all" || s.status === statusFilter),
    [first.data, extraForKey, edited, statusFilter],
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
      const page = await listSales({ from: range.from, to: range.to, status: statusFilter === "all" ? undefined : statusFilter, cursor });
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
      className={`min-h-12 rounded-full border px-4 text-[15px] transition-colors ${
        preset === p ? "border-lime bg-secondary-bg font-semibold text-ink" : "border-line bg-bg-2 text-muted"
      }`}
    >
      {label}
    </button>
  );

  const reviewItems = reviews.data?.items ?? [];

  return (
    <div className="min-w-0 space-y-5 overflow-x-clip pb-4">

      {/* Pendências: não entram nos totais */}
      <section aria-labelledby="pendencias-title" className="space-y-3">
        <PendingList />
        <div id="revisoes" className="space-y-2">
          <h2 id="pendencias-title" className="font-bold">
            Precisam de revisão ({reviewItems.length})
          </h2>
          {reviewItems.length === 0 ? (
            <p className="text-base text-muted">
              {reviews.error && !reviews.data ? "Revisões indisponíveis sem conexão." : "Nenhuma gravação para revisar."}
            </p>
          ) : (
            <ul className="divide-y divide-line rounded-card border border-warn bg-bg-2" data-testid="reviews-list">
              {reviewItems.map((op) => (
                <li key={op.operation_id} className="flex items-center justify-between gap-2 p-3">
                  <div className="min-w-0 flex-1 break-words">
                    <p className="tabular font-semibold">{formatDateTime(op.sold_at)}</p>
                    <p className="text-base text-muted">
                      {op.transcription ? `“${op.transcription}”` : "(nada foi entendido)"} — {reviewReasonText(op.reason)}
                    </p>
                  </div>
                  <Button className="shrink-0" onClick={() => setReviewing(op)} disabled={status === "offline"}>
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
        <h2 id="vendas-title" className="font-bold">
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
            <label className="text-sm text-muted">
              De
              <input
                type="date"
                value={custom.from}
                max={localDateISO()}
                onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                className="mt-1 min-h-12 w-full rounded-control border border-line bg-surface px-2 text-ink"
              />
            </label>
            <label className="text-sm text-muted">
              Até
              <input
                type="date"
                value={custom.to}
                onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                className="mt-1 min-h-12 w-full rounded-control border border-line bg-surface px-2 text-ink"
              />
            </label>
          </div>
        )}
        {!validRange && <Notice tone="error">A data inicial deve ser anterior à final.</Notice>}
        <label className="block text-sm text-muted">
          Situação
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="mt-1 min-h-12 w-full rounded-control border border-line bg-surface px-2 text-ink"
          >
            <option value="completed">Concluídas</option>
            <option value="canceled">Canceladas</option>
            <option value="all">Todas</option>
          </select>
        </label>

        <StaleNotice cachedAt={first.cachedAt} error={first.error} hasData={!!first.data} />

        {first.loading && !first.data && <p role="status">Carregando…</p>}
        {first.data && sales.length === 0 && (
          <p className="text-base text-muted">
            Nenhuma venda entre {formatCalendarDate(range.from)} e {formatCalendarDate(range.to)}.
          </p>
        )}

        <div data-testid="sales-history">
          {groups.map(([day, items]) => (
            <section key={day} aria-label={formatCalendarDate(day)} className="mb-3">
              <h3 className="sticky top-0 z-10 bg-bg/95 py-2 text-sm font-semibold text-muted">{formatCalendarDate(day)}</h3>
              <ul className="divide-y divide-line rounded-card border border-line bg-bg-2 px-3">
                {items.map((sale) => (
                  <li key={sale.id} className="flex items-center gap-2 py-2" data-testid="sale-row">
                    {/* Conteúdo encolhe (min-w-0) e os rótulos quebram em outra linha; a ação fica fixa à direita. */}
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-baseline gap-x-2">
                        <span
                          className={`tabular whitespace-nowrap text-lg font-bold ${sale.status === "canceled" ? "text-muted line-through" : ""}`}
                        >
                          {formatBRL(sale.amount_cents)}
                        </span>
                        <span className="tabular whitespace-nowrap text-base text-muted">{formatTime(sale.sold_at)}</span>
                      </p>
                      {(sale.status === "canceled" || sale.source !== "voice" || sale.debtor) && (
                        <p className="mt-0.5 flex flex-wrap gap-1">
                          {sale.status === "canceled" && (
                            <span className="rounded bg-surface-2 px-1.5 text-sm font-semibold text-ink">Cancelada</span>
                          )}
                          {sale.debtor && (
                            <span className="rounded bg-surface-2 px-1.5 text-sm font-semibold break-all text-warn" data-testid="sale-fiado">
                              Fiado · {sale.debtor.name}
                            </span>
                          )}
                          {sale.source === "manual" ? (
                            <span className="rounded bg-surface-2 px-1.5 text-sm font-semibold text-ink" data-testid="sale-manual">
                              Manual
                            </span>
                          ) : (
                            sale.source !== "voice" && <span className="break-all text-sm text-muted">({sale.source})</span>
                          )}
                        </p>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => setEditing(sale)}
                      className="flex min-h-12 min-w-12 shrink-0 items-center justify-center rounded-card px-3 font-semibold text-lime underline-offset-2 hover:underline"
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
