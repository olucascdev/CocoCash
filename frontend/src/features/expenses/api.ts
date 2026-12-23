// Despesas e contagem de cocos (docs/api.md §5.2).
import { api } from "@/lib/api/client";
import type { Expense, ExpenseInput, ExpensesList } from "@/types/api";

export const getExpenses = (period: string, date: string) =>
  api.json<ExpensesList>(`/expenses?period=${period}&date=${date}`);
export const updateExpense = (id: string, input: ExpenseInput) =>
  api.json<{ expense: Expense }>(`/expenses/${encodeURIComponent(id)}`, { method: "PATCH", json: input });
export const cancelExpense = (id: string) =>
  api.json<{ expense: Expense }>(`/expenses/${encodeURIComponent(id)}/cancel`, { method: "POST" });
export const setCoconutCount = (date: string, remaining: number) =>
  api.json<unknown>("/coconuts/count", { method: "PUT", json: { date, remaining } });
