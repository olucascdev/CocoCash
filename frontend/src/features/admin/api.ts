// Rotas /admin (docs/tasks-v2.md). Nada daqui é guardado no aparelho.
import { api, ApiError } from "@/lib/api/client";

export type Client = {
  id: string;
  login: string;
  name: string;
  phone: string | null;
  city: string | null;
  monthly_fee_cents: number;
  due_date: string | null;
  billing_exempt: boolean;
  blocked: boolean;
  reason: "manual" | "overdue" | null;
  last_seen_at: string | null;
  created_at: string;
};

export type Payment = {
  id: string;
  amount_cents: number;
  months: number;
  paid_at: string;
  covers_until: string | null;
  canceled_at: string | null;
  note: string | null;
  created_at: string;
};

export type Overview = {
  clients_total: number;
  clients_active: number;
  clients_blocked: number;
  recurring_cents: number;
  due_this_month_cents: number;
  received_this_month_cents: number;
  overdue: Client[];
  due_soon: Client[];
};

export type PaymentInput = { months: number; amount_cents: number; paid_at: string; note?: string };

export type ClientInput = {
  login: string;
  name: string;
  phone?: string;
  city?: string;
  monthly_fee_cents: number;
  billing_exempt: boolean;
  due_date?: string;
  payment?: PaymentInput;
};

const enc = encodeURIComponent;
const post = <T>(path: string, json?: unknown) => api.json<T>(path, { method: "POST", json });

export const getOverview = () => api.json<Overview>("/admin/overview");
export const listClients = () => api.json<{ items: Client[] }>("/admin/clients");
export const getClient = (id: string) => api.json<{ client: Client; payments: Payment[] }>(`/admin/clients/${enc(id)}`);
export const createClient = (input: ClientInput) => post<{ client: Client; password: string }>("/admin/clients", input);
export const updateClient = (id: string, patch: Partial<Omit<ClientInput, "payment">>) =>
  api.json<{ client: Client }>(`/admin/clients/${enc(id)}`, { method: "PATCH", json: patch });
export const setBlocked = (id: string, blocked: boolean) =>
  post<{ client: Client }>(`/admin/clients/${enc(id)}/${blocked ? "block" : "unblock"}`);
export const newPassword = (id: string) => post<{ password: string }>(`/admin/clients/${enc(id)}/password`);
export const addPayment = (clientId: string, input: PaymentInput & { id: string }) =>
  post<{ payment: Payment; client: Client }>(`/admin/clients/${enc(clientId)}/payments`, input);
export const cancelPayment = (id: string) => post<{ payment: Payment; client: Client }>(`/admin/payments/${enc(id)}/cancel`);

export function duePreview(q: { months: number; paid_at: string; client_id?: string; due_date?: string }) {
  const p = new URLSearchParams({ months: String(q.months), paid_at: q.paid_at });
  if (q.client_id) p.set("client_id", q.client_id);
  if (q.due_date) p.set("due_date", q.due_date);
  return api.json<{ due_date: string }>(`/admin/due-preview?${p}`);
}

export function adminError(e: unknown): string {
  if (!(e instanceof ApiError)) return "Não foi possível concluir agora.";
  if (e.isNetwork) return "Sem resposta do servidor. Confira a internet.";
  if (e.code === "login_taken") return "Esse e-mail ou telefone já tem conta.";
  if (e.code === "due_date_required") return "Informe o vencimento ou um pagamento (ou marque como isento).";
  if (e.code === "forbidden") return "Sem permissão.";
  return e.message || "Não foi possível concluir agora.";
}

export function clientStatus(c: Client): { text: string; tone: string } {
  if (c.blocked) return { text: c.reason === "overdue" ? "Vencido" : "Bloqueado", tone: "text-danger" };
  if (c.billing_exempt) return { text: "Isento", tone: "text-muted" };
  return { text: "Em dia", tone: "text-lime" };
}
