import { parseBRLInput } from "@/lib/format";
import type { Client, ClientInput } from "./api";

export const MAX_ADMIN_CENTS = 100_000_000;

/** Mensalidade: vazio ou zero valem 0 (contas antigas e isentas). null = inválida. */
export function parseFee(value: string): number | null {
  const s = value.trim();
  if (!s || /^0+([.,]0{0,2})?$/.test(s)) return 0;
  return parseBRLInput(s, MAX_ADMIN_CENTS);
}

/** Só o que mudou. Vencimento apagado vai como "" (o servidor remove ou recusa). */
export function clientPatch(client: Client, next: ClientInput): Partial<ClientInput> {
  const before: Record<string, unknown> = {
    ...client,
    phone: client.phone ?? "",
    city: client.city ?? "",
    due_date: client.due_date ?? "",
  };
  return Object.fromEntries(Object.entries({ ...next, due_date: next.due_date ?? "" }).filter(([k, v]) => before[k] !== v));
}
