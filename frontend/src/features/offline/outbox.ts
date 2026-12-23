// Outbox de áudios e lançamentos manuais (spec §10.2, D-18). O item é gravado ANTES de qualquer envio;
// só é removido após resposta terminal persistida com operation_id igual.
import { idbDelete, idbDeleteIf, idbGet, idbGetAll, idbGetAllByOwner, idbPut, idbUpdate, StorageError } from "@/lib/idb";
import { logStep } from "./diag";
import type { ExpenseInput } from "@/types/api";

export type OutboxState = "queued" | "uploading" | "retry_wait" | "blocked";

type OutboxBase = {
  operationId: string;
  ownerId: string;
  soldAt: string;
  state: OutboxState;
  attempts: number;
  nextAttemptAt?: number;
  lastErrorCode?: string;
  createdAt: string;
};

/** Gravação de voz. Itens antigos (antes da D-18) não têm `kind`: são voz. */
export type VoiceItem = OutboxBase & { kind?: "voice"; audio: Blob; mimeType: string };

/** Lançamento manual (D-18): valor digitado, sem áudio. Enviado por POST /sales. */
export type ManualItem = OutboxBase & { kind: "manual"; amountCents: number; debtorName?: string };

/** Recebimento de fiado; `soldAt` é o momento em que o dinheiro foi recebido. */
export type ReceiptItem = OutboxBase & { kind: "receipt"; amountCents: number; debtorName: string };

/** Despesa; `soldAt` é o momento do lançamento e `expense.spent_on` o dia pago. */
export type ExpenseItem = OutboxBase & { kind: "expense"; amountCents: number; expense: ExpenseInput };

/** Item da outbox: a MESMA fila serve voz, lançamento manual, fiado e despesa. */
export type OutboxItem = VoiceItem | ManualItem | ReceiptItem | ExpenseItem;
/** @deprecated nome antigo; use OutboxItem. */
export type VoiceOutboxItem = OutboxItem;

export function isManual(item: OutboxItem): item is ManualItem {
  return item.kind === "manual";
}

export function isReceipt(item: OutboxItem): item is ReceiptItem {
  return item.kind === "receipt";
}

export function isExpense(item: OutboxItem): item is ExpenseItem {
  return item.kind === "expense";
}

/** Itens com valor digitado (tudo que não é gravação de voz). */
export function isAmountItem(item: OutboxItem): item is ManualItem | ReceiptItem | ExpenseItem {
  return !!item.kind && item.kind !== "voice";
}

const listeners = new Set<() => void>();

export function onOutboxChange(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function notifyOutboxChange() {
  listeners.forEach((l) => l());
  try {
    // avisa outras abas
    if (typeof BroadcastChannel !== "undefined") {
      const ch = new BroadcastChannel("cococash-outbox");
      ch.postMessage("changed");
      ch.close();
    }
  } catch {
    /* ignore */
  }
}

/**
 * Persiste uma nova gravação. Lança StorageError se não for possível salvar
 * (ex.: quota). Valida a gravação relendo do banco antes de confirmar.
 */
export async function enqueueRecording(input: {
  operationId: string;
  ownerId: string;
  soldAt: string;
  audio: Blob;
  mimeType: string;
}): Promise<VoiceItem> {
  if (!input.audio || input.audio.size === 0) {
    throw new StorageError("failed", "A gravação ficou vazia. Grave novamente.");
  }
  const item: VoiceItem = {
    ...input,
    kind: "voice",
    state: "queued",
    attempts: 0,
    createdAt: new Date().toISOString(),
  };
  await idbPut("outbox", item);
  const check = await idbGet<VoiceItem>("outbox", item.operationId);
  if (!check || !check.audio || check.audio.size !== input.audio.size) {
    throw new StorageError("failed", "Não foi possível confirmar o áudio salvo no aparelho.");
  }
  notifyOutboxChange();
  void logStep({ operationId: item.operationId, step: "saved" });
  return item;
}

/**
 * Persiste um valor digitado (venda manual, D-18, ou recebimento de fiado) ANTES de
 * qualquer envio, como a voz. Lança StorageError.
 */
async function enqueueAmount<T extends ManualItem | ReceiptItem | ExpenseItem>(item: T): Promise<T> {
  if (!Number.isSafeInteger(item.amountCents) || item.amountCents <= 0) {
    throw new StorageError("failed", "Valor inválido.");
  }
  await idbPut("outbox", item);
  const check = await idbGet<T>("outbox", item.operationId);
  if (!check || check.kind !== item.kind || check.amountCents !== item.amountCents) {
    throw new StorageError("failed", "Não foi possível confirmar o valor salvo no aparelho.");
  }
  notifyOutboxChange();
  void logStep({ operationId: item.operationId, step: "saved", code: item.kind });
  return item;
}

type AmountInput = { operationId: string; ownerId: string; soldAt: string; amountCents: number };

const queued = () => ({ state: "queued" as const, attempts: 0, createdAt: new Date().toISOString() });

/** Venda digitada; com `debtorName` é fiado. */
export async function enqueueManual({ debtorName, ...input }: AmountInput & { debtorName?: string }): Promise<ManualItem> {
  return enqueueAmount<ManualItem>({ ...input, ...(debtorName ? { debtorName } : {}), kind: "manual", ...queued() });
}

export async function enqueueReceipt(input: AmountInput & { debtorName: string }): Promise<ReceiptItem> {
  return enqueueAmount<ReceiptItem>({ ...input, kind: "receipt", ...queued() });
}

export async function enqueueExpense({
  expense,
  ...input
}: Omit<AmountInput, "amountCents"> & { expense: ExpenseInput }): Promise<ExpenseItem> {
  return enqueueAmount<ExpenseItem>({ ...input, amountCents: expense.amount_cents, expense, kind: "expense", ...queued() });
}

export async function listOutbox(ownerId: string): Promise<OutboxItem[]> {
  const items = await idbGetAllByOwner<OutboxItem>("outbox", ownerId);
  return items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function getOutboxItem(operationId: string): Promise<OutboxItem | undefined> {
  return idbGet<OutboxItem>("outbox", operationId);
}

export async function updateOutboxItem(
  operationId: string,
  patch: Partial<Pick<OutboxBase, "state" | "attempts" | "nextAttemptAt" | "lastErrorCode">>,
): Promise<OutboxItem | undefined> {
  // Atômico: se o item foi removido (descarte/resultado), não é recriado.
  const next = await idbUpdate<OutboxItem>("outbox", operationId, (cur) => ({ ...cur, ...patch }));
  if (next) notifyOutboxChange();
  return next;
}

/** Remove o item (após resposta terminal ou descarte explícito do vendedor). */
export async function removeOutboxItem(operationId: string): Promise<void> {
  await idbDelete("outbox", operationId);
  notifyOutboxChange();
}

/**
 * Remove o item SOMENTE se nenhum envio começou (attempts 0 e não 'uploading'),
 * decidido na mesma transação da remoção. O motor marca 'uploading'/attempts+1 numa
 * transação ANTES de cada POST; como o IndexedDB serializa as transações (inclusive
 * entre abas), ou esta remoção vem antes (e o envio não encontra o item, sem POST),
 * ou o envio vem antes (e aqui o resultado é 'sent': precisa verificar no servidor).
 */
export async function removeOutboxItemIfUnsent(operationId: string): Promise<"removed" | "missing" | "sent"> {
  const r = await idbDeleteIf<OutboxItem>(
    "outbox",
    operationId,
    (cur) => cur.attempts === 0 && cur.state !== "uploading",
  );
  if (r === "deleted") notifyOutboxChange();
  return r === "deleted" ? "removed" : r === "missing" ? "missing" : "sent";
}

/** Quantidade de gravações pendentes de uma conta (alerta de logout). */
export async function countOutboxForOwner(ownerId: string): Promise<number> {
  return (await idbGetAllByOwner<OutboxItem>("outbox", ownerId)).length;
}

/** Quantidade de gravações de OUTRAS contas neste aparelho (nunca são enviadas pela atual). */
export async function countOutboxOtherOwners(ownerId: string): Promise<number> {
  const all = await idbGetAll<OutboxItem>("outbox");
  return all.filter((i) => i.ownerId !== ownerId).length;
}
