// Busca e recentes da escolha do cliente no fiado (funções puras).
import type { Debtor } from "@/types/api";
import { debtorKey } from "./api";

/** `balance_cents` nulo: o nome só existe na fila do aparelho. */
export type Customer = { name: string; balance_cents: number | null; last_sale_at: string | null };

export const RECENT_CUSTOMERS = 3;

/** Cadastro do servidor mais os nomes que ainda estão na fila, sem repetir. */
export function buildCustomers(debtors: Debtor[], queuedNames: string[]): Customer[] {
  const byKey = new Map<string, Customer>();
  for (const name of queuedNames) byKey.set(debtorKey(name), { name, balance_cents: null, last_sale_at: null });
  for (const d of debtors) byKey.set(debtorKey(d.name), d);
  return [...byKey.values()];
}

/** Chave de busca: a do servidor, sem acentos. */
export const searchKey = (text: string) =>
  debtorKey(text).normalize("NFD").replace(/\p{Diacritic}/gu, "");

export const sortByName = (list: Customer[]) => [...list].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));

export function recentCustomers(list: Customer[]): Customer[] {
  return list
    .filter((c) => c.last_sale_at)
    .sort((a, b) => Date.parse(b.last_sale_at!) - Date.parse(a.last_sale_at!))
    .slice(0, RECENT_CUSTOMERS);
}

export function searchCustomers(list: Customer[], text: string): Customer[] {
  const q = searchKey(text);
  return sortByName(list.filter((c) => searchKey(c.name).includes(q)));
}

/** Nome novo a oferecer para cadastro; null se vazio ou se já existe a mesma chave. */
export function newCustomerName(list: Customer[], text: string): string | null {
  const name = text.trim().replace(/\s+/g, " ");
  if (!name || list.some((c) => debtorKey(c.name) === debtorKey(name))) return null;
  return name;
}
