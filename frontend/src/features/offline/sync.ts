// Motor de sincronização da outbox (spec §10.2, docs/api.md §3).
// - Serial, com lock entre abas (navigator.locks quando disponível).
// - Somente itens do ownerId atual; outra conta nunca envia pendências alheias.
// - Remove o Blob só após 200/201 com estado terminal e operation_id igual.
// - Backoff exponencial limitado; respeita Retry-After; falha definitiva → blocked.
import { ApiError, type ApiClient } from "@/lib/api/client";
import type { VoiceOperation } from "@/types/api";
import {
  getOutboxItem,
  listOutbox,
  removeOutboxItem,
  updateOutboxItem,
  type VoiceOutboxItem,
} from "./outbox";

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const RETRY_AFTER_MAX_MS = 10 * 60_000;
const TERMINAL = new Set(["accepted", "needs_review", "discarded"]);

export function backoffDelay(attempts: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined && retryAfterSec >= 0) {
    return Math.min(Math.max(retryAfterSec * 1000, 1000), RETRY_AFTER_MAX_MS);
  }
  const exp = BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1);
  return Math.min(exp, BACKOFF_MAX_MS);
}

export type SyncEvent =
  | { type: "result"; item: VoiceOutboxItem; operation: VoiceOperation }
  | { type: "auth_required" }
  | { type: "blocked"; item: VoiceOutboxItem; code: string }
  | { type: "retry_wait"; item: VoiceOutboxItem; code: string; nextAttemptAt: number }
  | { type: "idle" };

export type SyncDeps = {
  api: ApiClient;
  getOwnerId: () => string | null;
  now?: () => number;
  /** Executa `fn` com exclusividade entre abas; retorna false se outro detém o lock. */
  withLock?: (fn: () => Promise<void>) => Promise<boolean>;
};

function extFor(mime: string): string {
  if (mime.includes("webm")) return "webm";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a";
  if (mime.includes("mpeg")) return "mp3";
  if (mime.includes("wav")) return "wav";
  return "bin";
}

export function defaultWithLock(fn: () => Promise<void>): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) return fn().then(() => true);
  return locks.request("cococash-sync", { ifAvailable: true }, async (lock) => {
    if (!lock) return false;
    await fn();
    return true;
  }) as unknown as Promise<boolean>;
}

function isTerminalFor(item: VoiceOutboxItem, body: unknown): body is VoiceOperation {
  const op = body as VoiceOperation | null;
  return !!op && op.operation_id === item.operationId && TERMINAL.has(op.status);
}

export function createSyncEngine(deps: SyncDeps) {
  const now = deps.now ?? (() => Date.now());
  const withLock = deps.withLock ?? defaultWithLock;
  const listeners = new Set<(e: SyncEvent) => void>();
  let running: Promise<void> | null = null;
  let again = false;
  let authBlocked = false;

  const emit = (e: SyncEvent) => listeners.forEach((l) => l(e));

  async function upload(item: VoiceOutboxItem): Promise<"continue" | "stop"> {
    await updateOutboxItem(item.operationId, { state: "uploading", attempts: item.attempts + 1 });
    const attempts = item.attempts + 1;
    const form = new FormData();
    form.append("operation_id", item.operationId);
    form.append("sold_at", item.soldAt);
    form.append("audio", item.audio, `gravacao.${extFor(item.mimeType)}`);

    try {
      const body = await deps.api.json<unknown>("/voice", { method: "POST", body: form });
      if (isTerminalFor(item, body)) {
        await removeOutboxItem(item.operationId);
        emit({ type: "result", item, operation: body });
        return "continue";
      }
      // Resposta inesperada: resultado desconhecido → mantém e reenvia o mesmo UUID.
      const next = now() + backoffDelay(attempts);
      const updated = await updateOutboxItem(item.operationId, {
        state: "retry_wait",
        nextAttemptAt: next,
        lastErrorCode: "unexpected_response",
      });
      if (updated) emit({ type: "retry_wait", item: updated, code: "unexpected_response", nextAttemptAt: next });
      return "stop";
    } catch (err) {
      const e =
        err instanceof ApiError
          ? err
          : new ApiError({ status: 0, code: "network_error", message: "", retryable: true });
      if (e.authRequired) {
        // Sessão perdida: mantém a fila intacta e pede login da mesma conta.
        await updateOutboxItem(item.operationId, { state: "queued", attempts: item.attempts, lastErrorCode: e.code });
        authBlocked = true;
        emit({ type: "auth_required" });
        return "stop";
      }
      if (e.isNetwork || e.retryable || e.code === "csrf_failed") {
        const next = now() + backoffDelay(attempts, e.retryAfter);
        const updated = await updateOutboxItem(item.operationId, {
          state: "retry_wait",
          nextAttemptAt: next,
          lastErrorCode: e.code,
        });
        if (updated) emit({ type: "retry_wait", item: updated, code: e.code, nextAttemptAt: next });
        return "stop"; // rede/servidor com problema: não insiste nos demais agora
      }
      // Erro definitivo (validação, conflito, mídia): não repetir indefinidamente.
      const updated = await updateOutboxItem(item.operationId, {
        state: "blocked",
        nextAttemptAt: undefined,
        lastErrorCode: e.code,
      });
      if (updated) emit({ type: "blocked", item: updated, code: e.code });
      return "continue";
    }
  }

  async function runOnce(): Promise<void> {
    const ownerId = deps.getOwnerId();
    if (!ownerId || authBlocked) return;
    await withLock(async () => {
      const items = await listOutbox(ownerId);
      for (const item of items) {
        if (deps.getOwnerId() !== ownerId) return; // conta trocou no meio
        if (item.ownerId !== ownerId) continue;
        if (item.state === "blocked") continue;
        if (item.state === "retry_wait" && item.nextAttemptAt && item.nextAttemptAt > now()) continue;
        // queued, retry_wait vencido ou uploading interrompido (mesmo UUID).
        const r = await upload(item);
        if (r === "stop") return;
      }
    });
    emit({ type: "idle" });
  }

  /** Dispara uma sincronização; chamadas concorrentes são coalescidas. */
  function sync(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await runOnce();
        } while (again);
      } finally {
        running = null;
      }
    })();
    return running;
  }

  /** Próximo instante em que algum item volta a ser elegível (para agendar timer). */
  async function nextWakeAt(): Promise<number | null> {
    const ownerId = deps.getOwnerId();
    if (!ownerId) return null;
    const items = await listOutbox(ownerId);
    let min: number | null = null;
    for (const it of items) {
      if (it.state === "blocked") continue;
      const t = it.state === "retry_wait" && it.nextAttemptAt ? it.nextAttemptAt : now();
      min = min === null ? t : Math.min(min, t);
    }
    return min;
  }

  /** "Tentar novamente": zera a espera de um item (inclusive blocked) e sincroniza. */
  async function retryNow(operationId: string): Promise<void> {
    await updateOutboxItem(operationId, { state: "queued", nextAttemptAt: undefined });
    await sync();
  }

  /** Retira o bloqueio por sessão (após login da mesma conta). */
  function resumeAfterLogin() {
    authBlocked = false;
    return sync();
  }

  /**
   * Descarte explícito de uma gravação local. Se já houve tentativa de envio,
   * o resultado pode ser desconhecido: consulta o servidor antes.
   * Retorna a operação do servidor se ela já existir (nada é descartado nesse caso).
   */
  async function discardLocal(
    operationId: string,
  ): Promise<{ removed: true } | { removed: false; operation: VoiceOperation }> {
    const item = await getOutboxItem(operationId);
    if (!item) return { removed: true };
    if (item.ownerId !== deps.getOwnerId()) throw new Error("Gravação de outra conta.");
    if (item.attempts > 0 || item.state === "uploading") {
      try {
        const op = await deps.api.json<VoiceOperation>(`/voice/${encodeURIComponent(operationId)}`);
        if (op.operation_id === operationId) {
          // O servidor já tem o resultado: concilia em vez de descartar às cegas.
          await removeOutboxItem(operationId);
          emit({ type: "result", item, operation: op });
          return { removed: false, operation: op };
        }
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 404) throw err; // offline/sessão: não conclui
      }
    }
    await removeOutboxItem(operationId);
    return { removed: true };
  }

  function on(l: (e: SyncEvent) => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  }

  return { sync, retryNow, discardLocal, nextWakeAt, resumeAfterLogin, on };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
