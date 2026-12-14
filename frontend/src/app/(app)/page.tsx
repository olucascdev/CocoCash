"use client";
// Início (spec §4.2): faturamento de hoje, semana/mês, microfone, pendências e últimas vendas.
import { useState } from "react";
import Link from "next/link";
import { CheckCircle2, Pencil } from "lucide-react";
import { api } from "@/lib/api/client";
import { formatBRL, formatTime } from "@/lib/format";
import type { Sale, Summary } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { PendingList } from "@/features/offline/PendingList";
import { VoiceRecorder } from "@/features/recorder/VoiceRecorder";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { StaleNotice } from "@/components/StaleNotice";
import { Card, Divider } from "@/components/ui";

function vendasRealizadas(n: number) {
  return n === 1 ? "1 venda realizada" : `${n} vendas realizadas`;
}

export default function HomePage() {
  const { outbox } = useSession();
  const summary = useCachedQuery<Summary>("summary", () => api.json<Summary>("/reports/summary"), []);
  const [editing, setEditing] = useState<Sale | null>(null);
  const s = summary.data;
  // Canceladas não podem ser editadas (409 sale_canceled): ficam só no Histórico.
  const recent = s ? s.recent_sales.filter((x) => x.status === "completed") : [];

  return (
    <div className="space-y-5 pb-4">
      <section aria-labelledby="hoje-title">
        <h1 id="hoje-title" className="text-sm text-muted">
          Vendas de hoje
        </h1>
        <p className="tabular mt-1 text-4xl font-bold tracking-tight" data-testid="today-total">
          {s ? formatBRL(s.day.total_cents) : summary.loading ? "…" : "R$ —"}
        </p>
        <p className="mt-1 text-sm text-muted" data-testid="today-count">
          {s ? vendasRealizadas(s.day.sales_count) : " "}
        </p>
        {outbox.length > 0 && (
          <p className="mt-1 text-sm font-semibold text-warn" data-testid="pending-count">
            {outbox.length === 1 ? "1 gravação pendente" : `${outbox.length} gravações pendentes`} (ainda não somadas)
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
            {s ? formatBRL(s.week.total_cents) : "—"}
          </p>
        </Card>
        <Card>
          <h2 className="text-sm text-muted">Mês</h2>
          <p className="tabular mt-0.5 font-bold" data-testid="month-total">
            {s ? formatBRL(s.month.total_cents) : "—"}
          </p>
        </Card>
      </section>

      <VoiceRecorder />

      <PendingList compact />

      <Divider />

      <section aria-labelledby="ultimas-title">
        <h2 id="ultimas-title" className="mb-2 font-bold">
          Últimas vendas
        </h2>
        {s && recent.length === 0 && <p className="text-sm text-muted">Nenhuma venda ainda.</p>}
        <ul className="space-y-1" data-testid="recent-sales">
          {recent.map((sale) => (
            <li key={sale.id} className="flex items-center gap-3">
              <CheckCircle2 aria-hidden className="h-5 w-5 shrink-0 text-lime" />
              <div className="min-w-0 flex-1 leading-tight">
                <p className="tabular font-semibold">{formatBRL(sale.amount_cents)}</p>
                <p className="tabular text-sm text-muted">{formatTime(sale.sold_at)}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditing(sale)}
                className="flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-lime"
                aria-label={`Editar venda de ${formatBRL(sale.amount_cents)} às ${formatTime(sale.sold_at)}`}
              >
                <Pencil aria-hidden className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      </section>

      <SaleEditDialog sale={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
