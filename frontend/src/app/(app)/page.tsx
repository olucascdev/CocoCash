"use client";
// Início (spec §4.2): faturamento de hoje, microfone, pendências, semana/mês e últimas vendas.
import { useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api/client";
import { formatBRL, formatTime, pluralVendas } from "@/lib/format";
import type { Sale, Summary } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { PendingList } from "@/features/offline/PendingList";
import { VoiceRecorder } from "@/features/recorder/VoiceRecorder";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { StaleNotice } from "@/components/StaleNotice";

export default function HomePage() {
  const { outbox } = useSession();
  const summary = useCachedQuery<Summary>("summary", () => api.json<Summary>("/reports/summary"), []);
  const [editing, setEditing] = useState<Sale | null>(null);
  const s = summary.data;

  return (
    <div className="space-y-5 pb-4">
      <section aria-labelledby="hoje-title">
        <h1 id="hoje-title" className="text-lg font-semibold text-gray-800">
          Vendas de hoje
        </h1>
        <p className="tabular text-5xl font-extrabold tracking-tight" data-testid="today-total">
          {s ? formatBRL(s.day.total_cents) : summary.loading ? "…" : "R$ —"}
        </p>
        <p className="text-lg text-gray-800" data-testid="today-count">
          {s ? pluralVendas(s.day.sales_count) : " "}
        </p>
        {outbox.length > 0 && (
          <p className="mt-1 font-semibold text-amber-900" data-testid="pending-count">
            {outbox.length === 1 ? "1 gravação pendente" : `${outbox.length} gravações pendentes`} (ainda não somadas)
          </p>
        )}
        {s && s.pending_reviews_count > 0 && (
          <Link href="/historico#revisoes" className="mt-1 inline-flex min-h-11 items-center font-semibold text-amber-900 underline">
            {s.pending_reviews_count === 1 ? "1 gravação precisa de revisão" : `${s.pending_reviews_count} gravações precisam de revisão`}
          </Link>
        )}
        <StaleNotice cachedAt={summary.cachedAt} error={summary.error} hasData={!!s} />
      </section>

      <VoiceRecorder />

      <PendingList compact />

      <section aria-label="Resumo da semana e do mês" className="grid grid-cols-2 gap-3">
        <div className="rounded-2xl border border-gray-300 p-3">
          <h2 className="text-base font-semibold text-gray-800">Semana</h2>
          <p className="tabular text-xl font-bold" data-testid="week-total">
            {s ? formatBRL(s.week.total_cents) : "—"}
          </p>
          <p className="text-base text-gray-700">{s ? pluralVendas(s.week.sales_count) : ""}</p>
        </div>
        <div className="rounded-2xl border border-gray-300 p-3">
          <h2 className="text-base font-semibold text-gray-800">Mês</h2>
          <p className="tabular text-xl font-bold" data-testid="month-total">
            {s ? formatBRL(s.month.total_cents) : "—"}
          </p>
          <p className="text-base text-gray-700">{s ? pluralVendas(s.month.sales_count) : ""}</p>
        </div>
      </section>

      <section aria-labelledby="ultimas-title">
        <h2 id="ultimas-title" className="mb-2 text-lg font-bold">
          Últimas vendas
        </h2>
        {s && s.recent_sales.length === 0 && <p className="text-base text-gray-700">Nenhuma venda ainda.</p>}
        <ul className="divide-y divide-gray-200" data-testid="recent-sales">
          {s?.recent_sales.map((sale) => (
            <li key={sale.id} className="flex items-center justify-between gap-2 py-1">
              <span className={`tabular text-lg font-bold ${sale.status === "canceled" ? "text-gray-500 line-through" : ""}`}>
                {formatBRL(sale.amount_cents)}
              </span>
              <span className="tabular text-base text-gray-800">
                {formatTime(sale.sold_at)}
                {sale.status === "canceled" && <span className="ml-2 font-semibold">Cancelada</span>}
              </span>
              <button
                type="button"
                onClick={() => setEditing(sale)}
                className="min-h-11 rounded-xl px-3 font-semibold text-coco-800 underline-offset-2 hover:underline"
                aria-label={`Editar venda de ${formatBRL(sale.amount_cents)} às ${formatTime(sale.sold_at)}`}
              >
                Editar
              </button>
            </li>
          ))}
        </ul>
      </section>

      <SaleEditDialog sale={editing} onClose={() => setEditing(null)} />
    </div>
  );
}
