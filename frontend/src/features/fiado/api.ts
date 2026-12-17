// Fiado (docs/tasks-v2.md).
import { api } from "@/lib/api/client";
import type { Debtor, FiadoEntry, FiadoList } from "@/types/api";

export const getFiado = () => api.json<FiadoList>("/fiado");
export const getDebtor = (id: string) =>
  api.json<{ debtor: Debtor; entries: FiadoEntry[] }>(`/fiado/${encodeURIComponent(id)}`);
export const createDebtor = (name: string) =>
  api.json<{ debtor: Debtor; created: boolean }>("/fiado/debtors", { method: "POST", json: { name } });
export const cancelReceipt = (id: string) =>
  api.json<unknown>(`/fiado/receipts/${encodeURIComponent(id)}/cancel`, { method: "POST" });

/** Mesma chave do servidor: minúsculas e espaços colapsados. */
export const debtorKey = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
