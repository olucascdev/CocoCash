"use client";
import Link from "next/link";
import { Plus } from "lucide-react";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import { adminError, listClients } from "@/features/admin/api";
import { ClientRow } from "@/features/admin/ClientRow";
import { Notice } from "@/components/ui";

export default function ClientsPage() {
  const q = useCachedQuery(null, listClients, [], { keepOnError: true });
  const items = q.data?.items;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Clientes</h1>
        <Link
          href="/admin/clientes/novo"
          className="inline-flex min-h-11 items-center gap-2 rounded-card bg-lime px-4 font-semibold text-on-lime"
        >
          <Plus aria-hidden className="h-5 w-5" /> Novo cliente
        </Link>
      </div>
      {q.error && <Notice tone="error">{adminError(q.error)}</Notice>}
      {q.loading && !items && <p role="status">Carregando…</p>}
      {items && items.length === 0 && <p className="text-sm text-muted">Nenhum cliente ainda.</p>}
      {items && items.length > 0 && (
        <ul className="divide-y divide-line/70 rounded-card border border-line/70 bg-surface" data-testid="clients-list">
          {items.map((c) => (
            <ClientRow key={c.id} client={c} />
          ))}
        </ul>
      )}
    </div>
  );
}
