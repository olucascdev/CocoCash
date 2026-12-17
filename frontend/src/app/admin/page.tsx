"use client";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { adminError, getOverview, type Client, type Overview } from "@/features/admin/api";
import { ClientRow } from "@/features/admin/ClientRow";
import { Card, Notice } from "@/components/ui";
import { formatBRL } from "@/lib/format";

function List({ title, items }: { title: string; items: Client[] }) {
  return (
    <section aria-label={title}>
      <h2 className="mb-2 font-bold">
        {title} ({items.length})
      </h2>
      {items.length === 0 ? (
        <p className="text-sm text-muted">Ninguém.</p>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-bg-2">
          {items.map((c) => (
            <ClientRow key={c.id} client={c} />
          ))}
        </ul>
      )}
    </section>
  );
}

export default function AdminOverviewPage() {
  // cacheName null: dados do admin nunca vão para o aparelho.
  const q = useCachedQuery<Overview>(null, getOverview, [], { keepOnError: true });
  const o = q.data;
  const stats: [string, string | number][] = o
    ? [
        ["Clientes", o.clients_total],
        ["Ativos", o.clients_active],
        ["Bloqueados", o.clients_blocked],
        ["Mensalidade recorrente", formatBRL(o.recurring_cents)],
        ["A receber no mês", formatBRL(o.due_this_month_cents)],
        ["Recebido no mês", formatBRL(o.received_this_month_cents)],
      ]
    : [];
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-bold tracking-tight">Visão geral</h1>
      {q.error && <Notice tone="error">{adminError(q.error)}</Notice>}
      {q.loading && !o && <p role="status">Carregando…</p>}
      {o && (
        <>
          <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
            {stats.map(([label, value]) => (
              <Card key={label}>
                <dt className="text-sm text-muted">{label}</dt>
                <dd className="tabular mt-1 font-display text-xl font-bold">{value}</dd>
              </Card>
            ))}
          </dl>
          <div className="grid items-start gap-5 lg:grid-cols-2">
            <List title="Vencidos" items={o.overdue} />
            <List title="Vencem em 7 dias" items={o.due_soon} />
          </div>
        </>
      )}
    </div>
  );
}
