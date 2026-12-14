// Chamadas de vendas/revisões (docs/api.md §3, §4). Todas online no MVP.
import { api } from "@/lib/api/client";
import type { Sale, SalesPage, VoiceOperation } from "@/types/api";

export function listSales(params: { from?: string; to?: string; status?: string; cursor?: string | null; limit?: number }) {
  const q = new URLSearchParams();
  if (params.from) q.set("from", params.from);
  if (params.to) q.set("to", params.to);
  if (params.status) q.set("status", params.status);
  if (params.cursor) q.set("cursor", params.cursor);
  q.set("limit", String(params.limit ?? 30));
  return api.json<SalesPage>(`/sales?${q.toString()}`);
}

export async function updateSaleAmount(id: string, amountCents: number): Promise<Sale> {
  const r = await api.json<{ sale: Sale }>(`/sales/${encodeURIComponent(id)}`, {
    method: "PATCH",
    json: { amount_cents: amountCents },
  });
  return r.sale;
}

export async function cancelSale(id: string): Promise<Sale> {
  const r = await api.json<{ sale: Sale }>(`/sales/${encodeURIComponent(id)}/cancel`, { method: "POST" });
  return r.sale;
}

export function listReviews() {
  return api.json<{ items: VoiceOperation[] }>("/voice/reviews");
}

export function resolveReview(operationId: string, amountCents: number) {
  return api.json<VoiceOperation>(`/voice/${encodeURIComponent(operationId)}/resolve`, {
    method: "POST",
    json: { amount_cents: amountCents },
  });
}

export function discardReview(operationId: string) {
  return api.json<VoiceOperation>(`/voice/${encodeURIComponent(operationId)}/discard`, { method: "POST" });
}
