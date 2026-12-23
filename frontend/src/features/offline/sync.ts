// Motor de sincronização da outbox (spec §10.2, docs/api.md §3, D-17, TASK-048).
// - Serial, com lock entre abas (navigator.locks com prazo; sem lock → segue sem ele).
// - Somente itens do ownerId atual; outra conta nunca envia pendências alheias.
// - Remove o Blob só após 200/201 com estado terminal e operation_id igual.
// - Backoff exponencial limitado; respeita Retry-After; falha definitiva → blocked.
//
// Nada pode pendurar a fila (TASK-048):
// - Cada envio tem prazo próprio (POST /voice 120 s; consultas 15 s; IndexedDB 10 s).
//   Timeout = resultado DESCONHECIDO → retry_wait com o MESMO UUID (o servidor é
//   idempotente: reenvio devolve a operação existente, 1 venda).
// - Regra da fila: `network_error` (nenhuma resposta: rede fora) e sobrecarga do
//   servidor (429/503 server_busy, transcription_unavailable) PARAM o lote para não
//   martelar; o próximo gatilho (online, voltar à tela, intervalo) retoma. Problema
//   de UM item (timeout, transcription_timeout, resposta inesperada, erro definitivo)
//   não para o lote: o item vai para retry_wait/blocked e o motor segue para o próximo.
//   Dois timeouts seguidos na mesma execução param o lote (rede provavelmente morta).
//   Como o item com problema fica em backoff, os demais passam à frente.
// - Cada execução tem uma época (epoch). Execução sem progresso por RUN_STALL_MS, ou
//   "velha" quando o app volta à tela/rede/“Tentar novamente”, é ABANDONADA: o fetch é
//   abortado, o lock é liberado e tudo o que ela concluir depois é ignorado.
// - Item em 'uploading' sem execução viva (app reaberto, execução abandonada) volta
//   para a fila ('recovered') e é reenviado com o mesmo UUID.
// - Descarte sempre termina: item já tentado consulta o servidor com prazo; só a
//   operação com o mesmo UUID concilia sozinha. 404, resposta inesperada ou falha na
//   consulta = desconhecido → `needsConfirmation`; a UI pede confirmação (force).
import { ApiError, isAbortError, VOICE_UPLOAD_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, type ApiClient } from "@/lib/api/client";
import type { Expense, Receipt, Sale, VoiceOperation } from "@/types/api";
import { debtorKey } from "@/features/fiado/api";
import { logStep, type DiagEntry } from "./diag";
import {
  getOutboxItem,
  listOutbox,
  notifyOutboxChange,
  removeOutboxItem,
  removeOutboxItemIfUnsent,
  updateOutboxItem,
  isManual,
  isReceipt,
  isExpense,
  type ExpenseItem,
  type ManualItem,
  type ReceiptItem,
  type OutboxItem,
} from "./outbox";

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;
export const RETRY_AFTER_MAX_MS = 10 * 60_000;
const TERMINAL = new Set(["accepted", "needs_review", "discarded"]);
/** Erros de UM item: não param o lote. */
const ITEM_SCOPED = new Set(["timeout", "transcription_timeout", "upstream_timeout", "unexpected_response"]);

export type SyncTimeouts = {
  /** Prazo do POST /voice (D-17). */
  uploadMs: number;
  /** Prazo das consultas (GET /voice/:id no descarte). */
  requestMs: number;
  /** Execução sem progresso por mais que isso é abandonada. */
  runStallMs: number;
  /** Espera máxima pelo lock entre abas. */
  lockMs: number;
  /** Ao voltar à tela/rede, execução sem progresso há mais que isso é reiniciada. */
  staleOnResumeMs: number;
  /** "Tentar novamente": idem, limiar menor. */
  staleOnRetryMs: number;
};

export const DEFAULT_SYNC_TIMEOUTS: SyncTimeouts = {
  uploadMs: VOICE_UPLOAD_TIMEOUT_MS,
  requestMs: DEFAULT_TIMEOUT_MS,
  runStallMs: 130_000,
  lockMs: 5_000,
  staleOnResumeMs: 15_000,
  staleOnRetryMs: 3_000,
};

export function backoffDelay(attempts: number, retryAfterSec?: number): number {
  if (retryAfterSec !== undefined && retryAfterSec >= 0) {
    return Math.min(Math.max(retryAfterSec * 1000, 1000), RETRY_AFTER_MAX_MS);
  }
  const exp = BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1);
  return Math.min(exp, BACKOFF_MAX_MS);
}

export type SyncEvent =
  | { type: "result"; item: OutboxItem; operation: VoiceOperation }
  /** Lançamento manual concluído (D-18): venda no estado atual do servidor. */
  | { type: "sale_result"; item: ManualItem; sale: Sale }
  | { type: "receipt_result"; item: ReceiptItem; receipt: Receipt }
  | { type: "expense_result"; item: ExpenseItem; expense: Expense }
  /** Item recém-salvo na fila pela UI (mostra "processando"/"aguardando"). */
  | { type: "queued"; item: OutboxItem }
  | { type: "auth_required" }
  /** 403 account_blocked: o item fica na fila e o envio para até o desbloqueio. */
  | { type: "account_blocked"; item: OutboxItem }
  | { type: "blocked"; item: OutboxItem; code: string }
  | { type: "retry_wait"; item: OutboxItem; code: string; nextAttemptAt: number }
  | { type: "idle" };

export type LockFn = (
  fn: () => Promise<void>,
  opts: { signal: AbortSignal; timeoutMs: number },
) => Promise<boolean>;

export type SyncDeps = {
  api: ApiClient;
  getOwnerId: () => string | null;
  now?: () => number;
  /** Executa `fn` com exclusividade entre abas; retorna false se não obteve o lock. */
  withLock?: LockFn;
  timeouts?: Partial<SyncTimeouts>;
  /** Registro de diagnóstico (padrão: IndexedDB). */
  diag?: (e: Omit<DiagEntry, "at" | "id">) => void;
};

export type SyncOptions = {
  /** Abandona a execução atual se ela estiver sem progresso há mais que `staleMs`. */
  restartIfStaleMs?: number;
};

export type DiscardResult =
  | { removed: true; unverified?: boolean }
  | { removed: false; operation: VoiceOperation }
  | { removed: false; sale: Sale }
  | { removed: false; receipt: Receipt }
  | { removed: false; expense: Expense }
  | { removed: false; needsConfirmation: true; code: string };

function extFor(mime: string): string {
  if (mime.includes("webm")) return "webm";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return "m4a";
  if (mime.includes("mpeg")) return "mp3";
  if (mime.includes("wav")) return "wav";
  return "bin";
}

/** Resolve quando `p` termina ou quando `signal` aborta (o que vier antes). Nunca rejeita. */
function untilAborted(p: Promise<unknown>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const onAbort = () => resolve();
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      () => resolve(),
      () => resolve(),
    ).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Lock entre abas via Web Locks, com prazo para obtê-lo e liberação garantida quando a
 * execução é abandonada. Sem Web Locks (navegadores antigos), roda sem lock: a
 * idempotência do servidor continua garantindo 1 venda por UUID.
 */
export const defaultWithLock: LockFn = async (fn, { signal, timeoutMs }) => {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (!locks?.request) {
    await untilAborted(fn(), signal);
    return true;
  }
  const wait = new AbortController();
  const timer = setTimeout(() => wait.abort(), timeoutMs);
  const onAbort = () => wait.abort();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return (await locks.request("cococash-sync", { signal: wait.signal }, async () => {
      clearTimeout(timer);
      if (signal.aborted) return false;
      await untilAborted(fn(), signal);
      return true;
    })) as boolean;
  } catch (err) {
    if (isAbortError(err)) return false; // não obteve o lock no prazo
    throw err;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
};

function isTerminalFor(item: OutboxItem, body: unknown): body is VoiceOperation {
  const op = body as VoiceOperation | null;
  return !!op && op.operation_id === item.operationId && TERMINAL.has(op.status);
}

/** Terminal do lançamento manual: a venda devolvida tem external_id = operation_id. */
function manualSaleFor(item: OutboxItem, body: unknown): Sale | null {
  const sale = (body as { sale?: Sale & { external_id?: string | null } } | null)?.sale;
  return sale && sale.external_id === item.operationId && sale.source === "manual" ? sale : null;
}

function receiptFor(item: OutboxItem, body: unknown): Receipt | null {
  const receipt = (body as { receipt?: Receipt } | null)?.receipt;
  return receipt && receipt.operation_id === item.operationId ? receipt : null;
}

function expenseFor(item: OutboxItem, body: unknown): Expense | null {
  const expense = (body as { expense?: Expense } | null)?.expense;
  return expense && expense.operation_id === item.operationId ? expense : null;
}

/** Envio do item: voz por multipart (120 s); valores digitados por JSON (prazo das consultas). */
function sendRequest(item: OutboxItem, t: SyncTimeouts) {
  if (isReceipt(item)) {
    return {
      path: "/fiado/receipts",
      init: {
        method: "POST",
        json: {
          operation_id: item.operationId,
          debtor_name: item.debtorName,
          amount_cents: item.amountCents,
          received_at: item.soldAt,
        },
        timeoutMs: t.requestMs,
      },
    };
  }
  if (isExpense(item)) {
    return {
      path: "/expenses",
      init: { method: "POST", json: { operation_id: item.operationId, ...item.expense }, timeoutMs: t.requestMs },
    };
  }
  if (isManual(item)) {
    return {
      path: "/sales",
      init: {
        method: "POST",
        json: {
          operation_id: item.operationId,
          sold_at: item.soldAt,
          amount_cents: item.amountCents,
          ...(item.debtorName ? { debtor_name: item.debtorName } : {}),
        },
        timeoutMs: t.requestMs,
      },
    };
  }
  const form = new FormData();
  form.append("operation_id", item.operationId);
  form.append("sold_at", item.soldAt);
  form.append("audio", item.audio, `gravacao.${extFor(item.mimeType)}`);
  return { path: "/voice", init: { method: "POST", body: form, timeoutMs: t.uploadMs } };
}

type Run = {
  epoch: number;
  ctl: AbortController;
  lastProgress: number;
  promise: Promise<void>;
  inflight: { operationId: string; ctl: AbortController } | null;
  watchdog: ReturnType<typeof setTimeout> | null;
};

type UploadOutcome = "continue" | "stop" | "timeout";

export function createSyncEngine(deps: SyncDeps) {
  const now = deps.now ?? (() => Date.now());
  const withLock = deps.withLock ?? defaultWithLock;
  const t: SyncTimeouts = { ...DEFAULT_SYNC_TIMEOUTS, ...deps.timeouts };
  const diag = deps.diag ?? ((e) => void logStep(e));
  const listeners = new Set<(e: SyncEvent) => void>();
  let current: Run | null = null;
  let epoch = 0;
  let again = false;
  let authBlocked = false;
  let accountBlocked = false;
  const discarding = new Set<string>();

  const emit = (e: SyncEvent) => listeners.forEach((l) => l(e));
  const dead = (run: Run) => run.ctl.signal.aborted;

  function armWatchdog(run: Run) {
    run.lastProgress = Date.now();
    if (run.watchdog) clearTimeout(run.watchdog);
    run.watchdog = setTimeout(() => abandon(run, "stalled"), t.runStallMs);
  }

  function abandon(run: Run, why: string) {
    if (dead(run)) return;
    if (run.watchdog) clearTimeout(run.watchdog);
    diag({ operationId: run.inflight?.operationId ?? "-", step: "abandoned", code: why, run: run.epoch });
    run.inflight?.ctl.abort();
    run.ctl.abort();
    if (current === run) current = null;
    notifyOutboxChange(); // a UI deixa de mostrar "Enviando…" para o item órfão
  }

  async function upload(run: Run, item: OutboxItem): Promise<UploadOutcome> {
    const id = item.operationId;
    const attempts = item.attempts + 1;
    // Esta transação precede o POST: o descarte decide "nunca enviado" contra ela.
    if (!(await updateOutboxItem(id, { state: "uploading", attempts }))) return "continue";
    if (dead(run)) return "stop";
    if (discarding.has(id)) return "continue"; // descarte começou: não inicia POST
    armWatchdog(run);
    const ctl = new AbortController();
    run.inflight = { operationId: id, ctl };
    const started = Date.now();
    diag({ operationId: id, step: "upload_start", attempt: attempts, run: run.epoch });

    const req = sendRequest(item, t);

    const ms = () => Date.now() - started;
    const toRetry = async (code: string, retryAfter?: number) => {
      const next = now() + backoffDelay(attempts, retryAfter);
      const updated = await updateOutboxItem(id, { state: "retry_wait", nextAttemptAt: next, lastErrorCode: code });
      if (updated) emit({ type: "retry_wait", item: updated, code, nextAttemptAt: next });
    };

    try {
      const body = await deps.api.json<unknown>(req.path, { ...req.init, signal: ctl.signal });
      if (dead(run) || discarding.has(id)) return "stop"; // resultado de execução abandonada: ignorado
      const manualSale = isManual(item) ? manualSaleFor(item, body) : null;
      const receipt = isReceipt(item) ? receiptFor(item, body) : null;
      const expense = isExpense(item) ? expenseFor(item, body) : null;
      const status = isManual(item)
        ? manualSale?.status
        : isReceipt(item)
          ? receipt && "received"
          : isExpense(item)
            ? expense && "saved"
            : (body as { status?: string } | null)?.status;
      diag({ operationId: id, step: "response", attempt: attempts, code: status ?? "?", ms: ms(), run: run.epoch });
      if (isManual(item)) {
        if (manualSale) {
          await removeOutboxItem(id);
          emit({ type: "sale_result", item, sale: manualSale });
          return "continue";
        }
      } else if (isReceipt(item)) {
        if (receipt) {
          await removeOutboxItem(id);
          emit({ type: "receipt_result", item, receipt });
          return "continue";
        }
      } else if (isExpense(item)) {
        if (expense) {
          await removeOutboxItem(id);
          emit({ type: "expense_result", item, expense });
          return "continue";
        }
      } else if (isTerminalFor(item, body)) {
        await removeOutboxItem(id);
        emit({ type: "result", item, operation: body });
        return "continue";
      }
      // Resposta inesperada: resultado desconhecido → mantém e reenvia o mesmo UUID.
      await toRetry("unexpected_response");
      return "continue";
    } catch (err) {
      if (dead(run)) return "stop";
      if (discarding.has(id) || (isAbortError(err) && ctl.signal.aborted)) return "continue"; // descartado agora
      const e =
        err instanceof ApiError
          ? err
          : new ApiError({ status: 0, code: "network_error", message: "", retryable: true });
      diag({
        operationId: id,
        step: e.isTimeout ? "timeout" : e.status === 0 ? "network_error" : "response",
        attempt: attempts,
        status: e.status || undefined,
        code: e.code,
        ms: ms(),
        run: run.epoch,
      });
      if (e.authRequired) {
        // Sessão perdida: mantém a fila intacta e pede login da mesma conta.
        await updateOutboxItem(id, { state: "queued", attempts: item.attempts, lastErrorCode: e.code });
        authBlocked = true;
        emit({ type: "auth_required" });
        return "stop";
      }
      if (e.status === 403 && e.code === "account_blocked") {
        accountBlocked = true; // antes de gravar: a mudança da fila não pode reenviar
        await updateOutboxItem(id, { state: "queued", attempts: item.attempts, nextAttemptAt: undefined, lastErrorCode: e.code });
        emit({ type: "account_blocked", item });
        return "stop";
      }
      if (e.isNetwork || e.retryable || e.code === "csrf_failed") {
        await toRetry(e.code, e.retryAfter);
        if (e.isTimeout) return "timeout";
        return ITEM_SCOPED.has(e.code) ? "continue" : "stop";
      }
      // Erro definitivo (validação, conflito, mídia): não repetir indefinidamente.
      const updated = await updateOutboxItem(id, { state: "blocked", nextAttemptAt: undefined, lastErrorCode: e.code });
      if (updated) emit({ type: "blocked", item: updated, code: e.code });
      return "continue";
    } finally {
      if (run.inflight?.operationId === id) run.inflight = null;
    }
  }

  async function waitsForSale(items: OutboxItem[], receipt: ReceiptItem) {
    for (const it of items) {
      if (it === receipt) return false;
      if (isManual(it) && it.debtorName && debtorKey(it.debtorName) === debtorKey(receipt.debtorName)) {
        if (await getOutboxItem(it.operationId)) return true;
      }
    }
    return false;
  }

  async function work(run: Run, ownerId: string): Promise<void> {
    const items = await listOutbox(ownerId);
    let timeouts = 0;
    for (const item of items) {
      if (dead(run)) return;
      if (deps.getOwnerId() !== ownerId) return; // conta trocou no meio
      if (item.ownerId !== ownerId || discarding.has(item.operationId)) continue;
      if (item.state === "blocked") continue;
      if (item.state === "uploading") {
        // Temos o lock: nenhuma execução viva está enviando este item.
        diag({ operationId: item.operationId, step: "recovered", run: run.epoch });
      } else if (item.state === "retry_wait" && item.nextAttemptAt && item.nextAttemptAt > now()) {
        continue;
      }
      // Recebimento espera a venda fiado da mesma pessoa que ainda está na fila
      // (senão o servidor recusaria: nome inexistente ou valor acima da dívida).
      if (isReceipt(item) && (await waitsForSale(items, item))) continue;
      // queued, retry_wait vencido ou uploading órfão (mesmo UUID).
      const r = await upload(run, item);
      if (r === "stop") return;
      if (r === "timeout") {
        if (++timeouts >= 2) return;
      } else timeouts = 0;
    }
  }

  async function execute(run: Run): Promise<void> {
    const ownerId = deps.getOwnerId();
    if (!ownerId || authBlocked || accountBlocked) return;
    await withLock(
      async () => {
        armWatchdog(run);
        await work(run, ownerId);
      },
      { signal: run.ctl.signal, timeoutMs: t.lockMs },
    );
    if (!dead(run)) emit({ type: "idle" });
  }

  function start(): Run {
    const run: Run = {
      epoch: ++epoch,
      ctl: new AbortController(),
      lastProgress: Date.now(),
      promise: Promise.resolve(),
      inflight: null,
      watchdog: null,
    };
    armWatchdog(run);
    run.promise = (async () => {
      try {
        do {
          again = false;
          await untilAborted(
            execute(run).catch((err) => {
              diag({ operationId: "-", step: "storage_error", code: (err as { code?: string })?.code ?? "failed", run: run.epoch });
            }),
            run.ctl.signal,
          );
        } while (again && !dead(run));
      } finally {
        if (run.watchdog) clearTimeout(run.watchdog);
        if (current === run) current = null;
      }
    })();
    return run;
  }

  /**
   * Dispara uma sincronização. Chamadas durante uma execução viva são coalescidas
   * (repete ao final). Execução sem progresso há mais que `restartIfStaleMs` (ou que
   * RUN_STALL_MS) é abandonada e substituída por uma nova. Nunca rejeita e sempre
   * termina (no pior caso, quando o watchdog abandona a execução).
   */
  function sync(opts: SyncOptions = {}): Promise<void> {
    if (current) {
      const idle = Date.now() - current.lastProgress;
      const limit = Math.min(opts.restartIfStaleMs ?? Infinity, t.runStallMs);
      if (idle < limit) {
        again = true;
        return current.promise;
      }
      abandon(current, opts.restartIfStaleMs !== undefined ? "restart" : "stalled");
    }
    current = start();
    return current.promise;
  }

  /** App voltou à tela / rede mudou: reinicia execução possivelmente pendurada. */
  function resume(): Promise<void> {
    return sync({ restartIfStaleMs: t.staleOnResumeMs });
  }

  /** Próximo instante em que algum item volta a ser elegível (para agendar timer). */
  async function nextWakeAt(): Promise<number | null> {
    const ownerId = deps.getOwnerId();
    if (!ownerId || accountBlocked) return null;
    const items = await listOutbox(ownerId);
    let min: number | null = null;
    for (const it of items) {
      if (it.state === "blocked") continue;
      // Recebimento preso atrás da venda fiado: quem acorda é a venda.
      if (isReceipt(it) && (await waitsForSale(items, it))) continue;
      const at = it.state === "retry_wait" && it.nextAttemptAt ? it.nextAttemptAt : now();
      min = min === null ? at : Math.min(min, at);
    }
    return min;
  }

  /**
   * "Tentar novamente": zera a espera do item (inclusive blocked) e dispara uma
   * execução NOVA se a atual estiver parada (não espera promessa pendurada). Resolve
   * assim que o item volta para a fila; o envio segue em segundo plano.
   */
  async function retryNow(operationId: string): Promise<void> {
    const cur = current;
    const sendingThis = cur?.inflight?.operationId === operationId;
    if (!sendingThis) {
      await updateOutboxItem(operationId, { state: "queued", nextAttemptAt: undefined });
    }
    void sync({ restartIfStaleMs: t.staleOnRetryMs });
  }

  /** Retira o bloqueio por sessão (após login da mesma conta). */
  function resumeAfterLogin() {
    authBlocked = false;
    return sync();
  }

  /** Estado de bloqueio informado pelo servidor (`me`). */
  function setAccountBlocked(v: boolean) {
    accountBlocked = v;
  }

  /** A UI acabou de salvar `item` na fila (o envio é disparado pela mudança da outbox). */
  function announceQueued(item: OutboxItem) {
    emit({ type: "queued", item });
  }

  /** operation_id que está sendo enviado agora por uma execução viva desta aba. */
  function activeOperationId(): string | null {
    return current && !dead(current) ? (current.inflight?.operationId ?? null) : null;
  }

  /**
   * Descarte explícito de uma gravação local. Sempre termina:
   * - item sendo enviado agora → o envio é abortado antes;
   * - nenhum envio começou → removido SEM consulta, mas a decisão é tomada na mesma
   *   transação da remoção (`removeOutboxItemIfUnsent`), nunca num retrato lido antes:
   *   se outra execução/aba marcou o envio no meio tempo, cai na verificação abaixo;
   * - envio já começou → consulta o servidor (prazo de 15 s). SÓ a operação com o
   *   mesmo UUID é prova: concilia (não descarta). Qualquer outra coisa é resultado
   *   DESCONHECIDO: 404 (um POST iniciado/abortado pode gravar depois da consulta),
   *   resposta inesperada, offline, prazo, sessão, 5xx → `needsConfirmation`.
   *   `force` (o vendedor confirmou o aviso) é a ÚNICA via de remover nesses casos.
   */
  async function discardLocal(operationId: string, opts: { force?: boolean } = {}): Promise<DiscardResult> {
    const item = await getOutboxItem(operationId);
    if (!item) return { removed: true };
    if (item.ownerId !== deps.getOwnerId()) throw new Error("Gravação de outra conta.");
    discarding.add(operationId);
    try {
      if (current?.inflight?.operationId === operationId) current.inflight.ctl.abort();
      const unsent = await removeOutboxItemIfUnsent(operationId);
      if (unsent !== "sent") {
        if (unsent === "removed") diag({ operationId, step: "discarded" });
        return { removed: true };
      }
      let unknown: string;
      const started = Date.now();
      try {
        if (isManual(item)) {
          const body = await deps.api.json<unknown>(`/sales/manual/${encodeURIComponent(operationId)}`, {
            timeoutMs: t.requestMs,
          });
          const sale = manualSaleFor(item, body);
          diag({
            operationId,
            step: "discard_check",
            status: 200,
            code: sale ? sale.status : "unexpected_response",
            ms: Date.now() - started,
          });
          if (sale) {
            // A venda já existe no servidor: concilia em vez de descartar às cegas.
            await removeOutboxItem(operationId);
            emit({ type: "sale_result", item, sale });
            return { removed: false, sale };
          }
          throw new ApiError({ status: 200, code: "unexpected_response", message: "", retryable: false });
        }
        if (isReceipt(item)) {
          const body = await deps.api.json<unknown>(`/fiado/receipts/${encodeURIComponent(operationId)}`, {
            timeoutMs: t.requestMs,
          });
          const receipt = receiptFor(item, body);
          diag({
            operationId,
            step: "discard_check",
            status: 200,
            code: receipt ? "received" : "unexpected_response",
            ms: Date.now() - started,
          });
          if (receipt) {
            await removeOutboxItem(operationId);
            emit({ type: "receipt_result", item, receipt });
            return { removed: false, receipt };
          }
          throw new ApiError({ status: 200, code: "unexpected_response", message: "", retryable: false });
        }
        if (isExpense(item)) {
          const body = await deps.api.json<unknown>(`/expenses/operation/${encodeURIComponent(operationId)}`, {
            timeoutMs: t.requestMs,
          });
          const expense = expenseFor(item, body);
          diag({
            operationId,
            step: "discard_check",
            status: 200,
            code: expense ? "saved" : "unexpected_response",
            ms: Date.now() - started,
          });
          if (expense) {
            await removeOutboxItem(operationId);
            emit({ type: "expense_result", item, expense });
            return { removed: false, expense };
          }
          throw new ApiError({ status: 200, code: "unexpected_response", message: "", retryable: false });
        }
        const op = await deps.api.json<VoiceOperation>(`/voice/${encodeURIComponent(operationId)}`, {
          timeoutMs: t.requestMs,
        });
        const matches = op?.operation_id === operationId;
        diag({
          operationId,
          step: "discard_check",
          status: 200,
          code: matches ? op.status : "unexpected_response",
          ms: Date.now() - started,
        });
        if (matches) {
          // O servidor já tem o resultado: concilia em vez de descartar às cegas.
          await removeOutboxItem(operationId);
          emit({ type: "result", item, operation: op });
          return { removed: false, operation: op };
        }
        unknown = "unexpected_response";
      } catch (err) {
        const e = err instanceof ApiError ? err : null;
        unknown = e?.code ?? "error";
        diag({ operationId, step: "discard_check", status: e?.status || undefined, code: unknown, ms: Date.now() - started });
      }
      if (!opts.force) return { removed: false, needsConfirmation: true, code: unknown };
      await removeOutboxItem(operationId);
      diag({ operationId, step: "discarded", code: "unverified" });
      return { removed: true, unverified: true };
    } finally {
      discarding.delete(operationId);
    }
  }

  function on(l: (e: SyncEvent) => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  }

  return { sync, resume, retryNow, discardLocal, nextWakeAt, resumeAfterLogin, setAccountBlocked, activeOperationId, announceQueued, on };
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;
