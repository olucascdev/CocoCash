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

/** Categoria fora da lista é o nome que o vendedor digitou. */
export const categoryLabel = (id: string) => CATEGORIES.find((c) => c.id === id)?.label ?? id;

export const isListed = (id: string) => CATEGORIES.some((c) => c.id === id);

/** Texto digitado em "Outros": vazio fica "outros"; nome que já está na lista vira o id dela. */
export function customCategory(text: string): ExpenseCategory {
  const name = text.trim().replace(/\s+/g, " ");
  if (!name) return "outros";
  const key = name.toLocaleLowerCase("pt-BR");
  return CATEGORIES.find((c) => c.id === key || c.label.toLocaleLowerCase("pt-BR") === key)?.id ?? name;
}

/** "200 cocos" para a categoria coco; "3 un." para as demais. */
export function quantityText(category: string, quantity: number): string {
  if (category !== "coco") return `${quantity} un.`;
  return quantity === 1 ? "1 coco" : `${quantity} cocos`;
}

/** Preço de cada um, quando o total divide certinho pela quantidade; senão null. */
export function unitCents(totalCents: number, quantity: number | null): number | null {
  const n = quantity ?? 1;
  return totalCents % n === 0 ? totalCents / n : null;
}
