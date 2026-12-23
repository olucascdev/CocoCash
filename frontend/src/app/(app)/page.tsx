"use client";
// Início (spec §4.2): faturamento de hoje, semana/mês, microfone, pendências e últimas vendas.
import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Eye, EyeOff, History, Keyboard, Pencil } from "lucide-react";
import { api } from "@/lib/api/client";
import { formatBRL, formatDateTime, formatTime, isoWithOffset, localDateISO } from "@/lib/format";
import type { Sale, SalesPage, Summary } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { PendingList } from "@/features/offline/PendingList";
import { enqueueManual } from "@/features/offline/outbox";
import { newOperationId } from "@/features/recorder/useRecorder";
import { VoiceRecorder } from "@/features/recorder/VoiceRecorder";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { ManualEntry } from "@/features/sales/ManualEntry";
import { listSales } from "@/features/sales/api";
import { getFiado } from "@/features/fiado/api";
import { buildCustomers } from "@/features/fiado/customers";
import { StaleNotice } from "@/components/StaleNotice";
import { useHideValues } from "@/features/prefs/hideValues";

/** Valor de resumo que pode ser ocultado (o leitor de tela ouve "valor oculto"). */
function SummaryValue({ cents, hidden }: { cents: number | null; hidden: boolean }) {
  if (cents === null) return <>—</>;
  if (hidden)
    return (
      <>
        <span aria-hidden>R$ ••••</span>
        <span className="sr-only">valor oculto</span>
      </>
    );
  return <>{formatBRL(cents)}</>;
}

const RECENT_COUNT = 3;

function vendasRealizadas(n: number) {
  return n === 1 ? "1 venda realizada" : `${n} vendas realizadas`;
}

export default function HomePage() {
  const { outbox, ownerId, engine, blocked } = useSession();
  const summary = useCachedQuery<Summary>("summary", () => api.json<Summary>("/reports/summary"), []);
  const [editing, setEditing] = useState<Sale | null>(null);
  const [hidden, toggleHidden] = useHideValues();
  const [manualOpen, setManualOpen] = useState(false);
  // Últimas 3 CONCLUÍDAS direto do servidor: canceladas não aparecem no Início
  // (e filtrar recent_sales no cliente podia sobrar menos de 3).
  const latest = useCachedQuery<SalesPage>(
    "recent-completed",
    () => listSales({ status: "completed", limit: RECENT_COUNT }),
    [],
  );
  const s = summary.data;
  const fiado = useCachedQuery("fiado", getFiado, []);
  // Cadastro do servidor e nomes que ainda estão na fila.
  const customers = buildCustomers(
    fiado.data?.debtors ?? [],
    outbox.flatMap((i) => (i.kind === "manual" && i.debtorName ? [i.debtorName] : [])),
  );
  const recent = (latest.data?.items ?? []).filter((x) => x.status === "completed").slice(0, RECENT_COUNT);
  const today = localDateISO();
  const when = (iso: string) => (localDateISO(new Date(iso)) === today ? formatTime(iso) : formatDateTime(iso));

  return (
    <div className="space-y-4 pb-4">
      <section aria-labelledby="hoje-title" className="rounded-card border border-line bg-bg-2 p-4">
        <div className="flex items-center justify-between">
          <h1 id="hoje-title" className="font-sans text-sm font-medium text-muted">
            Vendas de hoje
          </h1>
          <button
            type="button"
            onClick={toggleHidden}
            aria-pressed={hidden}
            aria-label={hidden ? "Mostrar valores" : "Ocultar valores"}
            data-testid="toggle-values"
            className="-my-2 -mr-2 flex h-12 w-12 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
          >
            {hidden ? <EyeOff aria-hidden className="h-5 w-5" /> : <Eye aria-hidden className="h-5 w-5" />}
          </button>
        </div>
        <p className="tabular mt-3 font-display text-[2rem] leading-[2.375rem] font-bold tracking-tight" data-testid="today-total">
          {s ? <SummaryValue cents={s.day.total_cents} hidden={hidden} /> : summary.loading ? "…" : "R$ —"}
        </p>
        <p className="text-[15px] text-muted" data-testid="today-count">
          {s ? vendasRealizadas(s.day.sales_count) : " "}
        </p>
        {!!s?.receivable_cents && (
          <Link href="/fiado" className="tabular flex min-h-12 w-fit items-center text-[15px] text-muted underline underline-offset-4" data-testid="today-fiado">
            {hidden ? "R$ ••••" : formatBRL(s.receivable_cents)} no fiado
          </Link>
        )}
        {!!s?.day.expenses_cents && (
          <Link href="/despesas" className="tabular flex min-h-12 w-fit items-center text-[15px] text-muted underline underline-offset-4" data-testid="today-expenses">
            {hidden
              ? "Despesas R$ ••••"
              : `Despesas ${formatBRL(s.day.expenses_cents)} · ${(s.day.net_cents ?? 0) < 0 ? "Faltou" : "Sobrou"} ${formatBRL(Math.abs(s.day.net_cents ?? 0))}`}
          </Link>
        )}
        {outbox.length > 0 && (
          <p className="mt-1 text-sm font-semibold text-warn" data-testid="pending-count">
            {outbox.length === 1 ? "1 envio pendente" : `${outbox.length} envios pendentes`} (ainda não somados)
          </p>
        )}
        {s && s.pending_reviews_count > 0 && (
          <Link href="/historico#revisoes" className="inline-flex min-h-12 items-center text-sm font-semibold text-warn underline">
            {s.pending_reviews_count === 1 ? "1 gravação precisa de revisão" : `${s.pending_reviews_count} gravações precisam de revisão`}
          </Link>
        )}
        <StaleNotice cachedAt={summary.cachedAt} error={summary.error} hasData={!!s} />

        <div aria-label="Resumo da semana e do mês" role="group" className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3">
          {(
            [
              ["Semana", "week-total", s?.week.total_cents],
              ["Mês", "month-total", s?.month.total_cents],
            ] as const
          ).map(([label, testId, cents]) => (
            <div key={testId} className="rounded-control bg-surface p-3">
              <h2 className="font-sans text-[13px] font-medium text-muted">{label}</h2>
              <p className="tabular mt-0.5 font-display text-lg font-bold" data-testid={testId}>
                <SummaryValue cents={cents ?? null} hidden={hidden} />
              </p>
            </div>
          ))}
        </div>
      </section>

      <VoiceRecorder>
        <button
          type="button"
          onClick={() => setManualOpen(true)}
          data-testid="manual-open"
          disabled={blocked}
          className="flex min-h-16 flex-1 items-center justify-center gap-2 rounded-card bg-lime px-4 text-base font-semibold text-on-lime transition hover:bg-lime-soft active:scale-[0.98] disabled:cursor-not-allowed disabled:border disabled:border-dashed disabled:border-line disabled:bg-surface disabled:text-outline disabled:active:scale-100"
        >
          <Keyboard aria-hidden className="h-5 w-5" /> Digitar valor
        </button>
      </VoiceRecorder>

      <PendingList compact />

      <section aria-labelledby="ultimas-title" className="pt-1">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="ultimas-title" className="font-sans text-[17px] font-semibold">
            Últimas vendas
          </h2>
          {recent.length > 0 && recent.every((x) => localDateISO(new Date(x.sold_at)) === today) && (
            <span className="rounded-sm bg-surface-2 px-2 py-0.5 text-xs font-medium text-muted">Hoje</span>
          )}
        </div>
        {latest.data && recent.length === 0 && (
          <p className="text-[15px] text-muted" data-testid="recent-empty">
            Nenhuma venda ainda.
          </p>
        )}
        <ul className="space-y-1" data-testid="recent-sales">
          {recent.map((sale) => (
            <li key={sale.id} className="flex items-center gap-3 rounded-control py-1">
              <CheckCircle2 aria-hidden className="h-5 w-5 shrink-0 text-lime" />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="tabular text-base font-semibold">{formatBRL(sale.amount_cents)}</p>
                <p className="tabular text-[13px] text-muted">
                  {when(sale.sold_at)}
                  {sale.source === "manual" ? " · Manual" : sale.source === "voice" ? " · Voz" : ""}
                  {sale.debtor ? ` · Fiado · ${sale.debtor.name}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(sale)}
                className="flex h-12 w-12 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
                aria-label={`Editar venda de ${formatBRL(sale.amount_cents)} às ${when(sale.sold_at)}`}
              >
                <Pencil aria-hidden className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
        <Link
          href="/historico"
          data-testid="see-history"
          className="mt-3 flex min-h-12 w-full items-center justify-center gap-2 rounded-control border border-line bg-bg-2 px-4 py-2 text-[15px] font-semibold text-ink hover:border-outline"
        >
          <History aria-hidden className="h-5 w-5" /> Ver histórico
        </Link>
      </section>

      <SaleEditDialog sale={editing} onClose={() => setEditing(null)} />
      <ManualEntry
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        // D-18: grava na MESMA outbox da voz ANTES de enviar (funciona offline); o motor
        // envia POST /sales com o UUID gerado aqui e o recibo chega pelo evento sale_result.
        customers={customers}
        onSubmit={async (amountCents, debtorName) => {
          if (!ownerId) throw new Error("Entre novamente para registrar.");
          const item = await enqueueManual({
            operationId: newOperationId(),
            ownerId,
            soldAt: isoWithOffset(),
            amountCents,
            debtorName,
          });
          engine.announceQueued(item);
        }}
      />
    </div>
  );
}
