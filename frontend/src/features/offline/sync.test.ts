import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import { createApiClient } from "@/lib/api/client";
import { _resetDBForTests, StorageError } from "@/lib/idb";
import { enqueueRecording, getOutboxItem, listOutbox, updateOutboxItem } from "./outbox";
import { backoffDelay, createSyncEngine, type SyncEvent } from "./sync";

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

function setup(owner: { id: string | null } = { id: OWNER_A }) {
  const server = fakeServer();
  let clock = 1_000_000;
  const api = createApiClient({ fetch: server.fetch, getCookie: () => "csrf" });
  const engine = createSyncEngine({
    api,
    getOwnerId: () => owner.id,
    now: () => clock,
    withLock: async (fn) => {
      await fn();
      return true;
    },
  });
  const events: SyncEvent[] = [];
  engine.on((e) => events.push(e));
  return {
    server,
    engine,
    events,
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
    expect(item?.audio.size).toBe(4);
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
    expect(item?.audio.size).toBe(4);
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

    const r = await t.engine.discardLocal(id);
    expect(r.removed).toBe(true);
    expect(t.server.log.at(-1)).toBe(`GET /voice/${id}`);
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

  it("descarte offline com resultado desconhecido não remove", async () => {
    const t = setup();
    const id = await record();
    await updateOutboxItem(id, { state: "retry_wait", attempts: 1 });
    t.server.setOverride(() => {
      throw new TypeError("offline");
    });
    await expect(t.engine.discardLocal(id)).rejects.toBeTruthy();
    expect(await getOutboxItem(id)).toBeDefined();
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
