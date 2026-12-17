import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api/client";
import { isTabOwner, setTabOwner } from "@/features/auth/tabSession";
import { _resetDBForTests, StorageError } from "@/lib/idb";
import {
  enqueueManual, enqueueReceipt,
  enqueueRecording,
  getOutboxItem,
  listOutbox,
  updateOutboxItem,
  type ManualItem,
  type VoiceItem,
} from "./outbox";
import { backoffDelay, createSyncEngine, type LockFn, type SyncEvent, type SyncTimeouts } from "./sync";

const OWNER_A = "user-a";
const OWNER_B = "user-b";

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  _resetDBForTests();
});

type Handler = (req: { method: string; path: string; form?: FormData }) => Response | Promise<Response>;

function jsonRes(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
}

/** Servidor simulado com idempotência por operation_id (como o backend real). */
function fakeServer() {
  const ops = new Map<string, { owner: string; status: string }>();
  const manual = new Map<string, Record<string, unknown>>();
  let sales = 0;
  let authed = true;
  let refreshOk = true;
  const log: string[] = [];
  let override: Handler | null = null;

  const fetch = async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.replace("/api/v1", "");
    log.push(`${method} ${path}`);
    const form = init?.body instanceof FormData ? init.body : undefined;
    if (override) {
      const r = await override({ method, path, form });
      if (r) return r;
    }
    if (path === "/auth/refresh") {
      if (refreshOk) {
        authed = true;
        return jsonRes(200, { user: { id: OWNER_A } });
      }
      return jsonRes(401, { error: { code: "refresh_invalid", message: "", retryable: false } });
    }
    if (!authed) return jsonRes(401, { error: { code: "unauthenticated", message: "", retryable: false } });
    if (method === "POST" && path === "/voice") {
      const id = String(form?.get("operation_id"));
      const existing = ops.get(id);
      if (existing) return jsonRes(200, op(id, existing.status));
      ops.set(id, { owner: OWNER_A, status: "accepted" });
      sales++;
      return jsonRes(201, op(id, "accepted"));
    }
    if (method === "POST" && path === "/sales") {
      const b = JSON.parse(String(init?.body)) as { operation_id: string; sold_at: string; amount_cents: number };
      const existing = manual.get(b.operation_id);
      if (existing) return jsonRes(200, { sale: existing });
      const sale = {
        id: `sale-${b.operation_id}`,
        amount_cents: b.amount_cents,
        source: "manual",
        external_id: b.operation_id,
        status: "completed",
        sold_at: b.sold_at,
        transcription: null,
      };
      manual.set(b.operation_id, sale);
      sales++;
      return jsonRes(201, { sale });
    }
    const mm = path.match(/^\/sales\/manual\/(.+)$/);
    if (method === "GET" && mm) {
      const existing = manual.get(mm[1]);
      return existing ? jsonRes(200, { sale: existing }) : jsonRes(404, { error: { code: "not_found", message: "", retryable: false } });
    }
    const m = path.match(/^\/voice\/(.+)$/);
    if (method === "GET" && m) {
      const existing = ops.get(m[1]);
      return existing ? jsonRes(200, op(m[1], existing.status)) : jsonRes(404, { error: { code: "not_found", message: "", retryable: false } });
    }
    return jsonRes(404, { error: { code: "not_found", message: "", retryable: false } });
  };

  function op(id: string, status: string) {
    return {
      operation_id: id,
      status,
      transcription: "quinze reais",
      reason: null,
      sold_at: "2026-12-14T19:10:00.000Z",
      created_at: "2026-12-14T19:10:01.000Z",
      updated_at: "2026-12-14T19:10:01.000Z",
      sale: status === "accepted" ? { id: `sale-${id}`, amount_cents: 1500, status: "completed" } : null,
    };
  }

  return {
    fetch: fetch as typeof globalThis.fetch,
    log,
    ops,
    manual,
    get sales() {
      return sales;
    },
    expireAccess() {
      authed = false;
    },
    failRefresh() {
      refreshOk = false;
    },
    setOverride(h: Handler | null) {
      override = h;
    },
  };
}

function setup(owner: { id: string | null } = { id: OWNER_A }, timeouts: Partial<SyncTimeouts> = {}, withLock?: LockFn) {
  const server = fakeServer();
  let clock = 1_000_000;
  const api = createApiClient({ fetch: server.fetch, getCookie: () => "csrf" });
  const diag: string[] = [];
  const engine = createSyncEngine({
    api,
    getOwnerId: () => owner.id,
    now: () => clock,
    timeouts,
    diag: (e) => diag.push(`${e.step}${e.code ? `:${e.code}` : ""}`),
    withLock:
      withLock ??
      (async (fn) => {
        await fn();
        return true;
      }),
  });
  const events: SyncEvent[] = [];
  engine.on((e) => events.push(e));
  return {
    server,
    engine,
    events,
    diag,
    owner,
    advance(ms: number) {
      clock += ms;
    },
  };
}

let seq = 0;
async function record(ownerId = OWNER_A) {
  const operationId = `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
  await enqueueRecording({
    operationId,
    ownerId,
    soldAt: "2026-12-14T16:10:00.000-03:00",
    audio: new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" }),
    mimeType: "audio/webm;codecs=opus",
  });
  return operationId;
}

describe("outbox", () => {
  it("persiste antes de enviar com estado queued e Blob íntegro", async () => {
    const id = await record();
    const item = await getOutboxItem(id);
    expect(item?.state).toBe("queued");
    expect(item?.attempts).toBe(0);
    expect((item as VoiceItem | undefined)?.audio.size).toBe(4);
    expect(item?.ownerId).toBe(OWNER_A);
  });

  it("áudio vazio é erro explícito (nunca 'salvo')", async () => {
    await expect(
      enqueueRecording({ operationId: "x", ownerId: OWNER_A, soldAt: "", audio: new Blob([]), mimeType: "audio/webm" }),
    ).rejects.toBeInstanceOf(StorageError);
    expect(await getOutboxItem("x")).toBeUndefined();
  });

  it("quota excedida vira StorageError('quota')", async () => {
    const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function () {
      throw new DOMException("cheio", "QuotaExceededError");
    };
    try {
      const err = await record().catch((e) => e);
      expect(err).toBeInstanceOf(StorageError);
      expect(err.code).toBe("quota");
    } finally {
      IDBObjectStore.prototype.put = orig;
    }
  });
});

describe("sync", () => {
  it("envia multipart (operation_id, sold_at, audio) e remove só após resposta terminal", async () => {
    const t = setup();
    let seenForm: FormData | undefined;
    t.server.setOverride(({ form }) => {
      seenForm = form;
      return null as unknown as Response;
    });
    const id = await record();
    await t.engine.sync();
    expect(seenForm?.get("operation_id")).toBe(id);
    expect(seenForm?.get("sold_at")).toBe("2026-12-14T16:10:00.000-03:00");
    expect(seenForm?.get("audio")).toBeInstanceOf(Blob);
    expect(await getOutboxItem(id)).toBeUndefined();
    const result = t.events.find((e) => e.type === "result");
    expect(result && result.type === "result" && result.operation.status).toBe("accepted");
    expect(t.server.sales).toBe(1);
  });

  it("401 → refresh → reenvio", async () => {
    const t = setup();
    t.server.expireAccess();
    const id = await record();
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /voice", "POST /auth/refresh", "POST /voice"]);
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("refresh_superseded (409) no envio: repete uma vez e envia, sem pedir login", async () => {
    const t = setup();
    let expired = true;
    t.server.setOverride(({ method, path }) => {
      if (path === "/auth/refresh") {
        expired = false; // outra aba renovou
        return jsonRes(409, { error: { code: "refresh_superseded", message: "", retryable: true } });
      }
      if (expired && method === "POST" && path === "/voice")
        return jsonRes(401, { error: { code: "unauthenticated", message: "", retryable: false } });
      return null as unknown as Response;
    });
    const id = await record();
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /voice", "POST /auth/refresh", "POST /voice"]);
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.events.some((e) => e.type === "auth_required")).toBe(false);
  });

  it("refresh falho mantém a fila e pede login (sem novas tentativas)", async () => {
    const t = setup();
    t.server.expireAccess();
    t.server.failRefresh();
    const id1 = await record();
    const id2 = await record();
    await t.engine.sync();
    expect((await getOutboxItem(id1))?.state).toBe("queued");
    expect((await getOutboxItem(id2))?.state).toBe("queued");
    expect(t.events.some((e) => e.type === "auth_required")).toBe(true);
    const before = t.server.log.length;
    await t.engine.sync(); // bloqueado até novo login
    expect(t.server.log.length).toBe(before);
  });

  it("503 com Retry-After → retry_wait respeitando o prazo", async () => {
    const t = setup();
    let busy = true;
    t.server.setOverride(({ path }) =>
      busy && path === "/voice"
        ? jsonRes(503, { error: { code: "server_busy", message: "", retryable: true } }, { "Retry-After": "30" })
        : (null as unknown as Response),
    );
    const id = await record();
    await t.engine.sync();
    const item = await getOutboxItem(id);
    expect(item?.state).toBe("retry_wait");
    expect(item?.lastErrorCode).toBe("server_busy");
    expect(item?.nextAttemptAt).toBe(1_000_000 + 30_000);

    busy = false;
    const n = t.server.log.length;
    await t.engine.sync(); // antes do prazo: nada é enviado
    expect(t.server.log.length).toBe(n);
    t.advance(30_000);
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("Whisper indisponível (503 transcription_unavailable) preserva o áudio", async () => {
    const t = setup();
    t.server.setOverride(({ path }) =>
      path === "/voice"
        ? jsonRes(503, { error: { code: "transcription_unavailable", message: "", retryable: true } }, { "Retry-After": "5" })
        : (null as unknown as Response),
    );
    const id = await record();
    await t.engine.sync();
    const item = await getOutboxItem(id);
    expect((item as VoiceItem | undefined)?.audio.size).toBe(4);
    expect(item?.state).toBe("retry_wait");
    expect(t.server.sales).toBe(0);
  });

  it("resposta perdida: servidor gravou, cliente reenvia o MESMO UUID e não duplica", async () => {
    const t = setup();
    let lose = true;
    const realFetch = t.server.fetch;
    const api = createApiClient({
      fetch: (async (url: string, init?: RequestInit) => {
        const res = await realFetch(url, init);
        if (lose && url.endsWith("/voice")) {
          lose = false;
          throw new TypeError("network lost after server commit");
        }
        return res;
      }) as typeof fetch,
      getCookie: () => null,
    });
    const engine = createSyncEngine({ api, getOwnerId: () => OWNER_A, now: () => 0, withLock: async (f) => (await f(), true) });
    const id = await record();
    await engine.sync();
    const item = await getOutboxItem(id);
    expect(item?.state).toBe("retry_wait");
    expect(item?.operationId).toBe(id);
    expect(t.server.sales).toBe(1);

    await updateOutboxItem(id, { nextAttemptAt: 0 });
    await engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.server.sales).toBe(1);
    const sentIds = new Set([...t.server.ops.keys()]);
    expect(sentIds).toEqual(new Set([id]));
  });

  it("recupera item preso em 'uploading' após interrupção, mantendo o UUID", async () => {
    const t = setup();
    const id = await record();
    await updateOutboxItem(id, { state: "uploading", attempts: 1 });
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect([...t.server.ops.keys()]).toEqual([id]);
  });

  it("só envia itens do dono atual; pendências de outra conta ficam intactas", async () => {
    const owner = { id: OWNER_B as string | null };
    const t = setup(owner);
    const idA = await record(OWNER_A);
    const idB = await record(OWNER_B);
    await t.engine.sync();
    expect(await getOutboxItem(idB)).toBeUndefined();
    expect((await getOutboxItem(idA))?.state).toBe("queued");
    expect(t.server.ops.has(idA)).toBe(false);
    await expect(t.engine.discardLocal(idA)).rejects.toThrow();
  });

  it("sem conta (deslogado) não envia nada", async () => {
    const t = setup({ id: null });
    await record();
    await t.engine.sync();
    expect(t.server.log).toEqual([]);
  });

  it("erro definitivo (422) → blocked, não repete, descarte explícito consulta o servidor", async () => {
    const t = setup();
    t.server.setOverride(({ method, path }) =>
      method === "POST" && path === "/voice"
        ? jsonRes(422, { error: { code: "audio_invalid", message: "", retryable: false } })
        : (null as unknown as Response),
    );
    const id = await record();
    const other = await record();
    await t.engine.sync();
    expect((await getOutboxItem(id))?.state).toBe("blocked");
    expect((await getOutboxItem(other))?.state).toBe("blocked"); // erro definitivo não trava a fila
    const n = t.server.log.length;
    await t.engine.sync();
    expect(t.server.log.length).toBe(n);

    // 404 não prova ausência (POST pode gravar depois): pede confirmação
    const r = await t.engine.discardLocal(id);
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(t.server.log.at(-1)).toBe(`GET /voice/${id}`);
    expect(await getOutboxItem(id)).toBeDefined();
    expect(await t.engine.discardLocal(id, { force: true })).toEqual({ removed: true, unverified: true });
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("descarte com resultado desconhecido concilia se o servidor já tem a operação", async () => {
    const t = setup();
    const id = await record();
    t.server.ops.set(id, { owner: OWNER_A, status: "accepted" });
    await updateOutboxItem(id, { state: "retry_wait", attempts: 1 });
    const r = await t.engine.discardLocal(id);
    expect(r.removed).toBe(false);
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("descarte offline com resultado desconhecido pede confirmação e, confirmado, remove", async () => {
    const t = setup();
    const id = await record();
    await updateOutboxItem(id, { state: "retry_wait", attempts: 1 });
    t.server.setOverride(() => {
      throw new TypeError("offline");
    });
    const r = await t.engine.discardLocal(id);
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "network_error" });
    expect(await getOutboxItem(id)).toBeDefined();
    const forced = await t.engine.discardLocal(id, { force: true });
    expect(forced).toEqual({ removed: true, unverified: true });
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.diag).toContain("discarded:unverified");
  });

  it("operation_id diferente na resposta não remove o item", async () => {
    const t = setup();
    t.server.setOverride(({ path }) =>
      path === "/voice"
        ? jsonRes(201, { operation_id: "outro", status: "accepted", sale: null })
        : (null as unknown as Response),
    );
    const id = await record();
    await t.engine.sync();
    expect((await getOutboxItem(id))?.state).toBe("retry_wait");
  });

  it("envio serial em ordem de criação; rede caída interrompe o lote", async () => {
    const t = setup();
    const a = await record();
    const b = await record();
    t.server.setOverride(() => {
      throw new TypeError("offline");
    });
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /voice"]);
    expect((await getOutboxItem(a))?.state).toBe("retry_wait");
    expect((await getOutboxItem(b))?.state).toBe("queued");
    t.server.setOverride(null);
    t.advance(60_000);
    await t.engine.sync();
    expect(await listOutbox(OWNER_A)).toEqual([]);
  });

  it("backoff exponencial limitado", () => {
    expect(backoffDelay(1)).toBe(5_000);
    expect(backoffDelay(2)).toBe(10_000);
    expect(backoffDelay(4)).toBe(40_000);
    expect(backoffDelay(20)).toBe(5 * 60_000);
    expect(backoffDelay(3, 2)).toBe(2_000);
    expect(backoffDelay(1, 100_000)).toBe(10 * 60_000);
  });
});

/** Promessa que nunca resolve: fetch pendurado (troca de rede, PWA congelado). */
const hang = () => new Promise<Response>(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SHORT = { uploadMs: 60, requestMs: 60, runStallMs: 400, lockMs: 100, staleOnResumeMs: 30, staleOnRetryMs: 30 };

describe("TASK-048: fila nunca pendura", () => {
  it("fetch pendurado → timeout → item em retry_wait (mesmo UUID) e o próximo é enviado", async () => {
    const t = setup(undefined, SHORT);
    const a = await record();
    const b = await record();
    let first = true;
    t.server.setOverride(({ method, path }) => {
      if (method === "POST" && path === "/voice" && first) {
        first = false;
        return hang();
      }
      return null as unknown as Response;
    });
    await t.engine.sync();
    const itemA = await getOutboxItem(a);
    expect(itemA?.state).toBe("retry_wait");
    expect(itemA?.lastErrorCode).toBe("timeout");
    expect(itemA?.attempts).toBe(1);
    expect(await getOutboxItem(b)).toBeUndefined(); // B não ficou preso atrás de A
    expect(t.diag).toContain("timeout:timeout");

    // reenvio de A após o backoff: mesmo UUID, sem duplicar
    t.advance(60_000);
    await t.engine.sync();
    expect(await listOutbox(OWNER_A)).toEqual([]);
    expect(t.server.sales).toBe(2);
    expect([...t.server.ops.keys()].sort()).toEqual([a, b].sort());
  });

  it("timeout depois de o servidor gravar: reenvio devolve a mesma operação (1 venda)", async () => {
    const t = setup(undefined, SHORT);
    const id = await record();
    let lose = true;
    const real = t.server.fetch;
    t.server.setOverride(async ({ method, path }) => {
      if (lose && method === "POST" && path === "/voice") {
        lose = false;
        t.server.setOverride(null);
        await real("/api/v1/voice", { method: "POST", body: (() => { const f = new FormData(); f.append("operation_id", id); return f; })() });
        return hang(); // servidor gravou, resposta nunca chega
      }
      return null as unknown as Response;
    });
    await t.engine.sync();
    expect((await getOutboxItem(id))?.state).toBe("retry_wait");
    expect(t.server.sales).toBe(1);
    t.advance(60_000);
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.server.sales).toBe(1);
  });

  it("dois timeouts seguidos param o lote (rede provavelmente morta)", async () => {
    const t = setup(undefined, SHORT);
    await record();
    await record();
    const c = await record();
    t.server.setOverride(({ method, path }) => (method === "POST" && path === "/voice" ? hang() : (null as unknown as Response)));
    await t.engine.sync();
    expect(t.server.log.filter((l) => l === "POST /voice")).toHaveLength(2);
    expect((await getOutboxItem(c))?.state).toBe("queued");
  });

  it("'Tentar novamente' durante execução pendurada inicia execução nova (não espera a velha)", async () => {
    // fetch pendurado E o prazo do upload enorme: só o abandono destrava
    const t = setup(undefined, { ...SHORT, uploadMs: 60_000, runStallMs: 60_000 });
    const id = await record();
    let hangIt = true;
    t.server.setOverride(({ method, path }) =>
      hangIt && method === "POST" && path === "/voice" ? hang() : (null as unknown as Response),
    );
    const stuck = t.engine.sync();
    await sleep(80); // execução velha (> staleOnRetryMs) e ainda pendurada
    expect((await getOutboxItem(id))?.state).toBe("uploading");
    expect(t.engine.activeOperationId()).toBe(id);
    hangIt = false;
    await t.engine.retryNow(id);
    await stuck; // a execução pendurada terminou (abandonada)
    await t.engine.sync();
    for (let i = 0; i < 50 && (await getOutboxItem(id)); i++) await sleep(10);
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.diag.some((d) => d.startsWith("abandoned:restart"))).toBe(true);
    expect(t.diag).toContain("recovered");
    expect(t.server.sales).toBe(1);
  });

  it("execução abandonada ignora resultado tardio", async () => {
    const t = setup(undefined, { ...SHORT, uploadMs: 60_000, runStallMs: 60_000 });
    const id = await record();
    let release!: (r: Response) => void;
    let calls = 0;
    t.server.setOverride(({ method, path }) => {
      if (method === "POST" && path === "/voice" && ++calls === 1) {
        return new Promise<Response>((r) => (release = r));
      }
      return jsonRes(503, { error: { code: "server_busy", message: "", retryable: true } }, { "Retry-After": "60" });
    });
    // fetch que ignora o AbortSignal: a resposta "chega" depois do abandono
    const first = t.engine.sync();
    await sleep(50);
    void t.engine.resume(); // volta à tela: execução velha é abandonada → nova recebe 503
    await first;
    await t.engine.sync();
    expect((await getOutboxItem(id))?.lastErrorCode).toBe("server_busy");
    const before = t.events.length;
    release(jsonRes(201, { operation_id: id, status: "accepted", sale: null }));
    await sleep(30);
    // o 201 tardio da execução abandonada não removeu nem emitiu resultado
    expect((await getOutboxItem(id))?.state).toBe("retry_wait");
    expect(t.events.slice(before).some((e) => e.type === "result")).toBe(false);
  });

  it("watchdog: execução sem progresso é abandonada e sync() sempre termina", async () => {
    const t = setup(undefined, { ...SHORT, uploadMs: 60_000, runStallMs: 100 });
    await record();
    t.server.setOverride(({ method, path }) => (method === "POST" && path === "/voice" ? hang() : (null as unknown as Response)));
    const started = Date.now();
    await t.engine.sync();
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(t.diag.some((d) => d.startsWith("abandoned:stalled"))).toBe(true);
    expect(t.engine.activeOperationId()).toBeNull();
  });

  it("item 'uploading' órfão (app reaberto) é recuperado com o mesmo UUID", async () => {
    const t = setup(undefined, SHORT);
    const id = await record();
    await updateOutboxItem(id, { state: "uploading", attempts: 2 });
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.diag).toContain("recovered");
    expect([...t.server.ops.keys()]).toEqual([id]);
  });

  it("lock preso por outra aba: desiste no prazo sem pendurar", async () => {
    const t = setup(undefined, SHORT, async (_fn, { timeoutMs }) => {
      await sleep(timeoutMs);
      return false;
    });
    await record();
    const started = Date.now();
    await t.engine.sync();
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(t.server.log).toEqual([]);
  });

  it("descarte com consulta pendurada termina no prazo pedindo confirmação", async () => {
    const t = setup(undefined, SHORT);
    const id = await record();
    await updateOutboxItem(id, { state: "retry_wait", attempts: 1 });
    t.server.setOverride(({ method }) => (method === "GET" ? hang() : (null as unknown as Response)));
    const r = await t.engine.discardLocal(id);
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "timeout" });
    expect((await t.engine.discardLocal(id, { force: true })).removed).toBe(true);
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("corrida: GET 404 antes de o POST em andamento gravar → não apaga sem confirmação", async () => {
    const t = setup(undefined, { ...SHORT, uploadMs: 60_000, runStallMs: 60_000 });
    const id = await record();
    let commit!: () => void;
    const real = t.server.fetch;
    t.server.setOverride(({ method, path, form }) => {
      if (method === "POST" && path === "/voice") {
        // o servidor só grava depois (POST já saiu do aparelho)
        return new Promise<Response>((resolve) => {
          commit = () => {
            t.server.setOverride(null);
            void real("/api/v1/voice", { method: "POST", body: form }).then(resolve);
          };
        });
      }
      return null as unknown as Response;
    });
    const run = t.engine.sync();
    await sleep(30);
    expect(t.engine.activeOperationId()).toBe(id);
    const r = await t.engine.discardLocal(id); // GET → 404: operação ainda não gravada
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(await getOutboxItem(id)).toBeDefined(); // áudio preservado
    commit(); // o POST abortado no cliente grava mesmo assim no servidor
    await run;
    await sleep(20);
    expect(t.server.sales).toBe(1);
    // nova tentativa de descarte agora concilia com a venda existente
    const again = await t.engine.discardLocal(id);
    expect(again.removed).toBe(false);
    expect("operation" in again && again.operation.operation_id).toBe(id);
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("descarte com resposta 200 de UUID diferente → desconhecido, só force remove", async () => {
    const t = setup(undefined, SHORT);
    const id = await record();
    await updateOutboxItem(id, { state: "retry_wait", attempts: 1 });
    t.server.setOverride(({ method }) =>
      method === "GET" ? jsonRes(200, { operation_id: "outro", status: "accepted" }) : (null as unknown as Response),
    );
    expect(await t.engine.discardLocal(id)).toEqual({ removed: false, needsConfirmation: true, code: "unexpected_response" });
    expect(await getOutboxItem(id)).toBeDefined();
    expect(await t.engine.discardLocal(id, { force: true })).toEqual({ removed: true, unverified: true });
    expect(await getOutboxItem(id)).toBeUndefined();
  });

  it("item nunca enviado (attempts 0) é descartado sem consultar o servidor", async () => {
    const t = setup(undefined, SHORT);
    const id = await record();
    t.server.setOverride(() => {
      throw new Error("não deveria consultar");
    });
    expect(await t.engine.discardLocal(id)).toEqual({ removed: true });
    expect(t.server.log).toEqual([]);
  });

  it("descartar item sendo enviado agora aborta o envio e só remove com confirmação", async () => {
    const t = setup(undefined, { ...SHORT, uploadMs: 60_000, runStallMs: 60_000 });
    const id = await record();
    const other = await record();
    t.server.setOverride(({ method, path }) => {
      if (method === "POST" && path === "/voice" && t.server.log.filter((l) => l === "POST /voice").length === 1) return hang();
      return null as unknown as Response; // GET /voice/:id → 404 (servidor não tem)
    });
    const run = t.engine.sync();
    await sleep(30);
    expect(t.engine.activeOperationId()).toBe(id);
    expect(await t.engine.discardLocal(id)).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(await t.engine.discardLocal(id, { force: true })).toEqual({ removed: true, unverified: true });
    await run;
    expect(await getOutboxItem(id)).toBeUndefined(); // não foi recriado pelo envio abortado
    expect(await getOutboxItem(other)).toBeUndefined(); // a fila seguiu
    expect(t.server.ops.has(id)).toBe(false);
  });

  it("IndexedDB que não responde falha com StorageError('timeout') em vez de pendurar", async () => {
    _resetDBForTests({ timeoutMs: 50 });
    // open() cujo request nunca dispara success/error (navegador travado)
    globalThis.indexedDB = { open: () => ({}) } as unknown as IDBFactory;
    const started = Date.now();
    const err = await listOutbox(OWNER_A).catch((e) => e);
    expect(err).toBeInstanceOf(StorageError);
    expect(err.code).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(1_000);
    // e o motor termina mesmo assim
    const t = setup(undefined, SHORT);
    await t.engine.sync();
    expect(t.diag).toContain("storage_error:timeout");
  });
});

let mseq = 0;
async function recordManual(amountCents = 1500, ownerId = OWNER_A) {
  const operationId = `00000000-0000-4000-9000-${String(++mseq).padStart(12, "0")}`;
  await enqueueManual({ operationId, ownerId, soldAt: "2026-12-14T16:10:00.000-03:00", amountCents });
  return operationId;
}

describe("TASK-050: lançamento manual na mesma fila (D-18)", () => {
  it("salva antes de enviar (sem áudio), envia JSON e remove só com external_id igual", async () => {
    const t = setup();
    const id = await recordManual(1500);
    const saved = (await getOutboxItem(id)) as ManualItem;
    expect(saved).toMatchObject({ kind: "manual", amountCents: 1500, state: "queued", attempts: 0 });
    expect("audio" in saved).toBe(false);
    await t.engine.sync();
    const body = t.server.manual.get(id);
    expect(body).toMatchObject({ amount_cents: 1500, external_id: id, source: "manual" });
    expect(t.server.log).toEqual(["POST /sales"]);
    expect(await getOutboxItem(id)).toBeUndefined();
    const ev = t.events.find((e) => e.type === "sale_result");
    expect(ev && ev.type === "sale_result" && ev.sale.amount_cents).toBe(1500);
    expect(t.diag).not.toContain("1500"); // diagnóstico sem valores
  });

  it("valor inválido nunca entra na fila", async () => {
    for (const v of [0, -1, 1.5, Number.NaN]) {
      await expect(
        enqueueManual({ operationId: `bad-${v}`, ownerId: OWNER_A, soldAt: "x", amountCents: v }),
      ).rejects.toBeInstanceOf(StorageError);
    }
  });

  it("voz e manual na mesma fila, em ordem de criação", async () => {
    const t = setup();
    await record();
    await sleep(3); // createdAt distintos (mesmo ms empata a ordem)
    await recordManual(700);
    await sleep(3);
    await record();
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /voice", "POST /sales", "POST /voice"]);
    expect(await listOutbox(OWNER_A)).toEqual([]);
  });

  it("resposta perdida/timeout: reenvio do MESMO UUID não duplica (servidor idempotente)", async () => {
    const t = setup(undefined, { requestMs: 60, uploadMs: 60 });
    const id = await recordManual(1500);
    let lose = true;
    const real = t.server.fetch;
    t.server.setOverride(async ({ method, path }) => {
      if (lose && method === "POST" && path === "/sales") {
        lose = false;
        t.server.setOverride(null);
        await real("/api/v1/sales", {
          method: "POST",
          body: JSON.stringify({ operation_id: id, sold_at: "2026-12-14T16:10:00.000-03:00", amount_cents: 1500 }),
        });
        return new Promise<Response>(() => undefined); // gravou, resposta nunca chega
      }
      return null as unknown as Response;
    });
    await t.engine.sync();
    expect((await getOutboxItem(id))?.state).toBe("retry_wait");
    expect((await getOutboxItem(id))?.lastErrorCode).toBe("timeout");
    t.advance(60_000);
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.server.sales).toBe(1);
  });

  it("offline → fica na fila; volta a rede → enviado", async () => {
    const t = setup();
    const id = await recordManual(900);
    t.server.setOverride(() => {
      throw new TypeError("offline");
    });
    await t.engine.sync();
    expect((await getOutboxItem(id))?.state).toBe("retry_wait");
    t.server.setOverride(null);
    t.advance(60_000);
    await t.engine.sync();
    expect(await getOutboxItem(id)).toBeUndefined();
    expect(t.server.sales).toBe(1);
  });

  it("external_id diferente na resposta não remove o item", async () => {
    const t = setup();
    const id = await recordManual();
    t.server.setOverride(({ path }) =>
      path === "/sales"
        ? jsonRes(201, { sale: { id: "s", source: "manual", external_id: "outro", amount_cents: 1, status: "completed" } })
        : (null as unknown as Response),
    );
    await t.engine.sync();
    expect((await getOutboxItem(id))?.lastErrorCode).toBe("unexpected_response");
  });

  it("422 invalid_amount → blocked e a fila segue", async () => {
    const t = setup();
    const a = await recordManual(1);
    const b = await record();
    t.server.setOverride(({ path }) =>
      path === "/sales"
        ? jsonRes(422, { error: { code: "invalid_amount", message: "", retryable: false } })
        : (null as unknown as Response),
    );
    await t.engine.sync();
    expect((await getOutboxItem(a))?.state).toBe("blocked");
    expect(await getOutboxItem(b)).toBeUndefined();
  });

  it("descarte: nunca enviado remove; já enviado concilia pela consulta manual ou pede confirmação", async () => {
    const t = setup();
    const never = await recordManual();
    expect(await t.engine.discardLocal(never)).toEqual({ removed: true });
    expect(t.server.log).toEqual([]);

    // servidor já tem a venda → concilia (não descarta às cegas)
    const sent = await recordManual(1200);
    await updateOutboxItem(sent, { state: "retry_wait", attempts: 1 });
    t.server.manual.set(sent, { id: "s1", source: "manual", external_id: sent, amount_cents: 1200, status: "completed" });
    const r = await t.engine.discardLocal(sent);
    expect(r.removed).toBe(false);
    expect("sale" in r && r.sale.id).toBe("s1");
    expect(t.server.log.at(-1)).toBe(`GET /sales/manual/${sent}`);
    expect(await getOutboxItem(sent)).toBeUndefined();

    // 404 → desconhecido; só force remove
    const unknown = await recordManual();
    await updateOutboxItem(unknown, { state: "retry_wait", attempts: 1 });
    expect(await t.engine.discardLocal(unknown)).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(await t.engine.discardLocal(unknown, { force: true })).toEqual({ removed: true, unverified: true });
  });

  it("itens antigos sem 'kind' continuam sendo enviados como voz", async () => {
    const t = setup();
    const id = await record();
    await updateOutboxItem(id, {});
    const raw = (await getOutboxItem(id)) as VoiceItem;
    delete (raw as { kind?: string }).kind;
    const { idbPut } = await import("@/lib/idb");
    await idbPut("outbox", raw);
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /voice"]);
  });
});

describe("F2: conta bloqueada", () => {
  it("403 account_blocked mantém os itens, não repete em laço e retoma ao desbloquear", async () => {
    const t = setup();
    const id = await recordManual(1500);
    await sleep(3);
    await record();
    t.server.setOverride(() => jsonRes(403, { error: { code: "account_blocked", message: "", retryable: false } }));
    await t.engine.sync();
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /sales"]); // parou o lote e não insistiu
    expect(await getOutboxItem(id)).toMatchObject({ state: "queued", lastErrorCode: "account_blocked" });
    expect(await listOutbox(OWNER_A)).toHaveLength(2);
    expect(await t.engine.nextWakeAt()).toBeNull();
    expect(t.events.some((e) => e.type === "account_blocked")).toBe(true);

    t.server.setOverride(null);
    t.engine.setAccountBlocked(false);
    await t.engine.sync();
    expect(await listOutbox(OWNER_A)).toEqual([]);
    expect(t.server.sales).toBe(2);
  });
});

describe("F4: fiado na mesma fila", () => {
  it("venda fiado leva debtor_name; o recebimento espera a venda da mesma pessoa", async () => {
    const t = setup();
    const sale = `00000000-0000-4000-a000-000000000001`;
    const receipt = `00000000-0000-4000-a000-000000000002`;
    const base = { ownerId: OWNER_A, soldAt: "2026-12-14T16:10:00.000-03:00" };
    await enqueueManual({ ...base, operationId: sale, amountCents: 900, debtorName: "Maria" });
    await sleep(3);
    await enqueueReceipt({ ...base, operationId: receipt, amountCents: 500, debtorName: "maria" });

    const bodies: Record<string, unknown>[] = [];
    let saleFails = true;
    t.server.setOverride(({ path }) => {
      if (path === "/sales" && saleFails)
        return jsonRes(500, { error: { code: "internal_error", message: "", retryable: true } });
      if (path === "/fiado/receipts") {
        bodies.push({ path });
        return jsonRes(201, { receipt: { id: "r1", operation_id: receipt, amount_cents: 500 } });
      }
      return undefined as unknown as Response;
    });
    await t.engine.sync();
    await t.engine.sync();
    expect(bodies).toEqual([]); // não passa na frente da venda

    saleFails = false;
    t.advance(10 * 60_000);
    await t.engine.sync();
    expect(t.server.manual.get(sale)).toMatchObject({ amount_cents: 900 });
    expect(bodies).toHaveLength(1);
    expect(await listOutbox(OWNER_A)).toEqual([]);
    expect(t.events.some((e) => e.type === "receipt_result")).toBe(true);
  });
});

describe("R3: fila", () => {
  it("recebimento preso atrás de venda fiado não acorda a fila em laço", async () => {
    const t = setup();
    const base = { ownerId: OWNER_A, soldAt: "2026-12-14T16:10:00.000-03:00" };
    await enqueueManual({ ...base, operationId: "s-wait", amountCents: 900, debtorName: "Ana" });
    await sleep(3);
    await enqueueReceipt({ ...base, operationId: "r-wait", amountCents: 500, debtorName: "ana" });
    t.server.setOverride(() => jsonRes(422, { error: { code: "invalid_amount", message: "", retryable: false } }));
    await t.engine.sync();
    expect(await getOutboxItem("s-wait")).toMatchObject({ state: "blocked" });
    expect(await getOutboxItem("r-wait")).toMatchObject({ state: "queued" });
    expect(await t.engine.nextWakeAt()).toBeNull();
  });

  it("outra aba trocou de conta: a fila do usuário anterior não é enviada", async () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    const owner = {
      get id() {
        return isTabOwner(OWNER_A) ? OWNER_A : null;
      },
    };
    const t = setup(owner);
    await recordManual(1500);
    setTabOwner(OWNER_B);
    await t.engine.sync();
    expect(t.server.log).toEqual([]);
    setTabOwner(OWNER_A);
    await t.engine.sync();
    expect(t.server.log).toEqual(["POST /sales"]);
    vi.unstubAllGlobals();
  });
});
