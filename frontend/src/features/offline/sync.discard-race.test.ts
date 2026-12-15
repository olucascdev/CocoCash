// Corrida do descarte (revisão do Codex): o retrato lido no início do descarte diz
// attempts 0, mas antes de remover outra execução/aba já marcou o envio (POST
// iniciado). O descarte NÃO pode apagar como "nunca enviado".
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "@/lib/api/client";
import { _resetDBForTests } from "@/lib/idb";
import * as outbox from "./outbox";
import { createSyncEngine } from "./sync";

// Gancho executado logo DEPOIS de o descarte ler o item (retrato) e antes de seguir.
const hook: { afterSnapshot: ((id: string) => Promise<void>) | null } = { afterSnapshot: null };
vi.mock("./outbox", async (orig) => {
  const real = await orig<typeof import("./outbox")>();
  return {
    ...real,
    getOutboxItem: async (id: string) => {
      const snap = await real.getOutboxItem(id);
      const h = hook.afterSnapshot;
      if (h) {
        hook.afterSnapshot = null;
        await h(id);
      }
      return snap;
    },
  };
});

const OWNER = "user-a";
const ID = "00000000-0000-4000-8000-0000000000aa";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const hang = () => new Promise<Response>(() => undefined);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  _resetDBForTests();
  hook.afterSnapshot = null;
  await outbox.enqueueRecording({
    operationId: ID,
    ownerId: OWNER,
    soldAt: "2026-12-14T16:10:00.000-03:00",
    audio: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" }),
    mimeType: "audio/webm",
  });
});

function engineWith(fetchImpl: (url: string, init?: RequestInit) => Promise<Response>) {
  const log: string[] = [];
  const api = createApiClient({
    fetch: (async (url: string, init?: RequestInit) => {
      log.push(`${(init?.method ?? "GET").toUpperCase()} ${url.replace("/api/v1", "")}`);
      return fetchImpl(url, init);
    }) as typeof fetch,
    getCookie: () => null,
  });
  const engine = createSyncEngine({
    api,
    getOwnerId: () => OWNER,
    timeouts: { uploadMs: 60_000, requestMs: 100, runStallMs: 60_000 },
    diag: () => undefined,
    withLock: async (fn) => (await fn(), true),
  });
  return { engine, log };
}

describe("descarte × envio iniciado depois do retrato", () => {
  it("outra aba marca o envio (attempts 1) entre o retrato e a remoção → pede confirmação", async () => {
    const { engine, log } = engineWith(async (url) =>
      url.includes(`/voice/${ID}`) ? json(404, { error: { code: "not_found", message: "", retryable: false } }) : hang(),
    );
    hook.afterSnapshot = async (id) => {
      // "outra aba": persiste o início do envio (o POST dela sai logo em seguida)
      await outbox.updateOutboxItem(id, { state: "uploading", attempts: 1 });
    };
    const r = await engine.discardLocal(ID);
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(log).toEqual([`GET /voice/${ID}`]); // verificou no servidor
    expect(((await outbox.getOutboxItem(ID)) as outbox.VoiceItem | undefined)?.audio.size).toBe(3); // único áudio preservado
    expect(await engine.discardLocal(ID, { force: true })).toEqual({ removed: true, unverified: true });
    expect(await outbox.getOutboxItem(ID)).toBeUndefined();
  });

  it("esta aba inicia o POST entre o retrato e a remoção → aborta, verifica e pede confirmação", async () => {
    let postSignal: AbortSignal | undefined;
    const { engine, log } = engineWith(async (url, init) => {
      if (url.endsWith("/voice") && init?.method === "POST") {
        postSignal = init.signal ?? undefined;
        return hang();
      }
      return json(404, { error: { code: "not_found", message: "", retryable: false } });
    });
    let run: Promise<void> = Promise.resolve();
    hook.afterSnapshot = async () => {
      run = engine.sync();
      for (let i = 0; i < 100 && !log.includes("POST /voice"); i++) await sleep(5);
    };
    const r = await engine.discardLocal(ID);
    expect(log[0]).toBe("POST /voice"); // o POST começou depois do retrato attempts 0
    expect(postSignal?.aborted).toBe(true); // envio em curso abortado
    expect(r).toEqual({ removed: false, needsConfirmation: true, code: "not_found" });
    expect(await outbox.getOutboxItem(ID)).toBeDefined();
    await run;
  });

  it("descarte remove antes do envio marcar → o envio não encontra o item e não faz POST", async () => {
    const { engine, log } = engineWith(async () => json(201, {}));
    expect(await engine.discardLocal(ID)).toEqual({ removed: true });
    await engine.sync();
    expect(log).toEqual([]);
    expect(await outbox.getOutboxItem(ID)).toBeUndefined();
  });

  it("removeOutboxItemIfUnsent decide na mesma transação", async () => {
    await outbox.updateOutboxItem(ID, { attempts: 1, state: "retry_wait" });
    expect(await outbox.removeOutboxItemIfUnsent(ID)).toBe("sent");
    expect(await outbox.getOutboxItem(ID)).toBeDefined();
    await outbox.updateOutboxItem(ID, { attempts: 0, state: "uploading" });
    expect(await outbox.removeOutboxItemIfUnsent(ID)).toBe("sent");
    await outbox.updateOutboxItem(ID, { attempts: 0, state: "queued" });
    expect(await outbox.removeOutboxItemIfUnsent(ID)).toBe("removed");
    expect(await outbox.removeOutboxItemIfUnsent(ID)).toBe("missing");
  });
});
