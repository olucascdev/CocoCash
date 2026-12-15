// Outbox de áudios e lançamentos manuais (spec §10.2, D-18). O item é gravado ANTES de qualquer envio;
// só é removido após resposta terminal persistida com operation_id igual.
import { idbDelete, idbDeleteIf, idbGet, idbGetAll, idbGetAllByOwner, idbPut, idbUpdate, StorageError } from "@/lib/idb";
import { logStep } from "./diag";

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
export type ManualItem = OutboxBase & { kind: "manual"; amountCents: number };

/** Item da outbox: a MESMA fila serve voz e lançamento manual. */
export type OutboxItem = VoiceItem | ManualItem;
/** @deprecated nome antigo; use OutboxItem. */
export type VoiceOutboxItem = OutboxItem;

export function isManual(item: OutboxItem): item is ManualItem {
  return item.kind === "manual";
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
 * Persiste um lançamento manual (D-18) ANTES de qualquer envio, como a voz. O valor
 * já foi validado na tela; aqui só garante inteiro positivo. Lança StorageError.
 */
export async function enqueueManual(input: {
  operationId: string;
  ownerId: string;
  soldAt: string;
  amountCents: number;
}): Promise<ManualItem> {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) {
    throw new StorageError("failed", "Valor inválido.");
  }
  const item: ManualItem = {
    ...input,
    kind: "manual",
    state: "queued",
    attempts: 0,
    createdAt: new Date().toISOString(),
  };
  await idbPut("outbox", item);
  const check = await idbGet<OutboxItem>("outbox", item.operationId);
  if (!check || !isManual(check) || check.amountCents !== input.amountCents) {
    throw new StorageError("failed", "Não foi possível confirmar o valor salvo no aparelho.");
  }
  notifyOutboxChange();
  void logStep({ operationId: item.operationId, step: "saved", code: "manual" });
  return item;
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
