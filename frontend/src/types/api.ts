// Tipos do contrato docs/api.md (v1).

export type Billing = {
  blocked: boolean;
  reason: "manual" | "overdue" | null;
  exempt: boolean;
  due_date: string | null;
  days_until_due: number | null;
  monthly_fee_cents: number;
  pix_key: string;
  whatsapp: string;
};

/** `role` e `billing` faltam em perfis offline salvos antes da v2 (= cliente liberado). */
export type User = {
  id: string;
  email: string;
  name: string;
  role?: "admin" | "client";
  billing?: Billing | null;
};

export type Sale = {
  id: string;
  amount_cents: number;
  source: string;
  /** Lançamento manual (D-18): operation_id do aparelho; null na voz. */
  external_id?: string | null;
  status: "completed" | "canceled";
  sold_at: string;
  transcription: string | null;
  created_at: string;
  updated_at: string;
  canceled_at: string | null;
  debtor?: { id: string; name: string } | null;
};

export type VoiceStatus = "accepted" | "needs_review" | "discarded";

export type VoiceOperation = {
  operation_id: string;
  status: VoiceStatus;
  transcription: string | null;
  reason: string | null;
  sold_at: string;
  created_at: string;
  updated_at: string;
  sale: Sale | null;
};

export type SalesPage = { items: Sale[]; next_cursor: string | null };

export type Period = "day" | "week" | "month";

export type PeriodTotals = {
  start: string;
  end: string;
  total_cents: number;
  sales_count: number;
  average_ticket_cents: number;
  /** Ausentes em snapshots salvos antes das despesas. */
  expenses_cents?: number;
  net_cents?: number;
};

export type Summary = {
  generated_at: string;
  timezone: string;
  today: string;
  day: PeriodTotals;
  week: PeriodTotals;
  month: PeriodTotals;
  recent_sales: Sale[];
  pending_reviews_count: number;
  receivable_cents?: number;
};

export type Debtor = { id: string; name: string; balance_cents: number; last_sale_at: string | null };
export type FiadoList = { total_cents: number; debtors: Debtor[] };
export type FiadoEntry = { type: "sale" | "receipt"; id: string; amount_cents: number; at: string; status: string };
export type Receipt = {
  id: string;
  operation_id: string;
  debtor_id: string;
  amount_cents: number;
  received_at: string;
  canceled_at: string | null;
};

export type ReportBucket = {
  start: string;
  label: string;
  total_cents: number;
  sales_count: number;
};

export type Report = {
  period: Period;
  date: string;
  timezone: string;
  start: string;
  end: string;
  start_local: string;
  end_local: string;
  total_cents: number;
  sales_count: number;
  average_ticket_cents: number;
  series: ReportBucket[];
  receivable_cents?: number;
  expenses_cents?: number;
  net_cents?: number;
  expenses_by_category?: CategoryTotal[];
  coconuts?: Coconuts | null;
};

export type ExpenseCategory =
  | "coco"
  | "garrafas"
  | "sacolas"
  | "limpeza"
  | "cafe_da_manha"
  | "refeicao"
  | "cigarro"
  | "outros"
  // nome digitado pelo vendedor (não há cadastro de categoria)
  | (string & {});

export type ExpenseInput = {
  category: ExpenseCategory;
  amount_cents: number;
  quantity: number | null;
  note: string;
  spent_on: string;
};

export type Expense = Omit<ExpenseInput, "note"> & {
  id: string;
  operation_id: string;
  note: string | null;
  canceled_at: string | null;
  created_at: string;
};

export type CategoryTotal = { category: ExpenseCategory; total_cents: number; quantity: number | null };

export type CoconutCount = { date: string; remaining: number };

export type Coconuts = {
  bought: number;
  cost_cents: number;
  basis: "count" | "purchase";
  used: number;
  remaining: number | null;
  sales_cents: number;
  average_cents: number;
  from: string;
  to: string;
  mismatch: boolean;
};

export type ExpensesList = {
  period: Period;
  date: string;
  start_local: string;
  end_local: string;
  total_cents: number;
  by_category: CategoryTotal[];
  items: Expense[];
  last_count: CoconutCount | null;
};

export const REVIEW_REASONS: Record<string, string> = {
  no_speech: "Nenhuma fala detectada",
  amount_missing: "Valor não informado",
  ambiguous_total_or_unit: "Não ficou claro se é o total ou o preço de cada",
  alternative_values: "Mais de um valor possível",
  multiple_values: "Vários valores na mesma gravação",
  approximate_value: "Valor aproximado",
  unsupported_payment_flow: "Troco ou pagamento parcial não é suportado",
  unsupported_command: "Comando não suportado",
  negation: "A frase tem uma negação",
  invalid_amount: "Valor inválido",
  amount_out_of_range: "Valor fora do limite",
};

export function reviewReasonText(reason: string | null): string {
  return (reason && REVIEW_REASONS[reason]) || "Não entendi o valor";
}
