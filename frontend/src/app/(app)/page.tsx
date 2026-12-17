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
import { debtorKey, getFiado } from "@/features/fiado/api";
import { StaleNotice } from "@/components/StaleNotice";
import { Card, Divider } from "@/components/ui";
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
  // Sugestões: nomes do servidor e os que ainda estão na fila.
  const names = [
    ...new Map(
      [
        ...(fiado.data?.debtors ?? []).map((d) => d.name),
        ...outbox.flatMap((i) => (i.kind === "manual" && i.debtorName ? [i.debtorName] : [])),
      ].map((n) => [debtorKey(n), n]),
    ).values(),
  ];
  const recent = (latest.data?.items ?? []).filter((x) => x.status === "completed").slice(0, RECENT_COUNT);
  const today = localDateISO();
  const when = (iso: string) => (localDateISO(new Date(iso)) === today ? formatTime(iso) : formatDateTime(iso));

  return (
    <div className="space-y-5 pb-4">
      <section aria-labelledby="hoje-title">
        <div className="flex items-center justify-between">
          <h1 id="hoje-title" className="text-sm text-muted">
            Vendas de hoje
          </h1>
          <button
            type="button"
            onClick={toggleHidden}
            aria-pressed={hidden}
            aria-label={hidden ? "Mostrar valores" : "Ocultar valores"}
            data-testid="toggle-values"
            className="-mr-2 flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
          >
            {hidden ? <EyeOff aria-hidden className="h-5 w-5" /> : <Eye aria-hidden className="h-5 w-5" />}
          </button>
        </div>
        <p className="tabular text-4xl font-bold tracking-tight" data-testid="today-total">
          {s ? <SummaryValue cents={s.day.total_cents} hidden={hidden} /> : summary.loading ? "…" : "R$ —"}
        </p>
        <p className="mt-1 text-sm text-muted" data-testid="today-count">
          {s ? vendasRealizadas(s.day.sales_count) : " "}
        </p>
        {!!s?.receivable_cents && (
          <Link href="/fiado" className="tabular flex min-h-11 w-fit items-center text-sm text-muted underline" data-testid="today-fiado">
            {hidden ? "R$ ••••" : formatBRL(s.receivable_cents)} no fiado
          </Link>
        )}
        {outbox.length > 0 && (
          <p className="mt-1 text-sm font-semibold text-warn" data-testid="pending-count">
            {outbox.length === 1 ? "1 envio pendente" : `${outbox.length} envios pendentes`} (ainda não somados)
          </p>
        )}
        {s && s.pending_reviews_count > 0 && (
          <Link href="/historico#revisoes" className="mt-1 inline-flex min-h-11 items-center text-sm font-semibold text-warn underline">
            {s.pending_reviews_count === 1 ? "1 gravação precisa de revisão" : `${s.pending_reviews_count} gravações precisam de revisão`}
          </Link>
        )}
        <StaleNotice cachedAt={summary.cachedAt} error={summary.error} hasData={!!s} />
      </section>

      <section aria-label="Resumo da semana e do mês" className="grid grid-cols-2 gap-2">
        <Card>
          <h2 className="text-sm text-muted">Semana</h2>
          <p className="tabular mt-0.5 font-bold" data-testid="week-total">
            <SummaryValue cents={s ? s.week.total_cents : null} hidden={hidden} />
          </p>
        </Card>
        <Card>
          <h2 className="text-sm text-muted">Mês</h2>
          <p className="tabular mt-0.5 font-bold" data-testid="month-total">
            <SummaryValue cents={s ? s.month.total_cents : null} hidden={hidden} />
          </p>
        </Card>
      </section>

      <div>
        <button
          type="button"
          onClick={() => setManualOpen(true)}
          data-testid="manual-open"
          disabled={blocked}
          className="flex min-h-28 w-full flex-col items-center justify-center gap-2 rounded-2xl bg-lime-soft text-2xl font-bold text-on-lime shadow-lg hover:bg-lime disabled:opacity-40"
        >
          <Keyboard aria-hidden className="h-10 w-10" /> Digitar valor
        </button>

        <VoiceRecorder />
      </div>

      <PendingList compact />

      <Divider />

      <section aria-labelledby="ultimas-title">
        <h2 id="ultimas-title" className="mb-2 font-bold">
          Últimas vendas
        </h2>
        {latest.data && recent.length === 0 && (
          <p className="text-sm text-muted" data-testid="recent-empty">
            Nenhuma venda ainda.
          </p>
        )}
        <ul className="space-y-1" data-testid="recent-sales">
          {recent.map((sale) => (
            <li key={sale.id} className="flex items-center gap-3">
              <CheckCircle2 aria-hidden className="h-5 w-5 shrink-0 text-lime" />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="tabular font-semibold">{formatBRL(sale.amount_cents)}</p>
                <p className="tabular text-sm text-muted">
                  {when(sale.sold_at)}
                  {sale.debtor ? ` · Fiado · ${sale.debtor.name}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(sale)}
                className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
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
          className="mt-3 flex min-h-11 w-full items-center justify-center gap-2 rounded-card border border-line bg-surface-2 px-4 py-2 font-semibold text-ink hover:border-lime"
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
        names={names}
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
