import type { ExpenseCategory } from "@/types/api";

export const CATEGORIES: { id: ExpenseCategory; label: string }[] = [
  { id: "coco", label: "Coco" },
  { id: "garrafas", label: "Garrafas" },
  { id: "sacolas", label: "Sacolas" },
  { id: "limpeza", label: "Limpeza" },
  { id: "cafe_da_manha", label: "Café da manhã" },
  { id: "refeicao", label: "Refeição" },
  { id: "cigarro", label: "Cigarro" },
  { id: "outros", label: "Outros" },
];

export const categoryLabel = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? "Outros";

/** "200 cocos" para a categoria coco; "3 un." para as demais. */
export function quantityText(category: string, quantity: number): string {
  if (category !== "coco") return `${quantity} un.`;
  return quantity === 1 ? "1 coco" : `${quantity} cocos`;
}
