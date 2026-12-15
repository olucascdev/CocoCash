import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient, parseRetryAfter } from "./client";

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("apiFetch", () => {
  it("envia X-CSRF-Token do cookie em mutações e não em GET", async () => {
    const fetch = vi.fn(async () => json(200, { ok: true }));
    const api = createApiClient({ fetch, getCookie: (n) => (n === "cc_csrf" ? "tok123" : null) });

    await api.json("/sales");
    await api.json("/sales/1", { method: "PATCH", json: { amount_cents: 100 } });

    const [getUrl, getInit] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(getUrl).toBe("/api/v1/sales");
    expect(new Headers(getInit.headers).get("X-CSRF-Token")).toBeNull();
    expect(getInit.credentials).toBe("same-origin");

    const [, patchInit] = fetch.mock.calls[1] as unknown as [string, RequestInit];
    const h = new Headers(patchInit.headers);
    expect(h.get("X-CSRF-Token")).toBe("tok123");
    expect(h.get("Content-Type")).toBe("application/json");
    expect(patchInit.body).toBe('{"amount_cents":100}');
  });

  it("401 → refresh uma vez → repete a requisição", async () => {
    const calls: string[] = [];
    let authed = false;
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method} ${url}`);
      if (url.endsWith("/auth/refresh")) {
        authed = true;
        return json(200, { user: { id: "u1" } });
      }
      return authed ? json(200, { items: [] }) : json(401, { error: { code: "unauthenticated" } });
    });
    const api = createApiClient({ fetch: fetch as typeof globalThis.fetch, getCookie: () => "c" });
    const events: string[] = [];
    api.onSessionEvent((e) => events.push(e.type));

    await expect(api.json("/sales")).resolves.toEqual({ items: [] });
    expect(calls).toEqual(["GET /api/v1/sales", "POST /api/v1/auth/refresh", "GET /api/v1/sales"]);
    expect(events).toEqual(["refreshed"]);
  });

  it("refresh é single-flight entre requisições concorrentes", async () => {
    let refreshCount = 0;
    let authed = false;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        refreshCount++;
        await new Promise((r) => setTimeout(r, 10));
        authed = true;
        return json(200, { user: { id: "u1" } });
      }
      return authed ? json(200, { ok: url }) : json(401, { error: { code: "unauthenticated" } });
    });
    const api = createApiClient({ fetch: fetch as typeof globalThis.fetch, getCookie: () => null });
    await Promise.all([api.json("/a"), api.json("/b"), api.json("/c")]);
    expect(refreshCount).toBe(1);
  });

  it("refresh falho → ApiError 401 sem repetir e emite auth_lost", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/auth/refresh")
        ? json(401, { error: { code: "refresh_invalid", message: "x", retryable: false } })
        : json(401, { error: { code: "unauthenticated" } }),
    );
    const api = createApiClient({ fetch: fetch as typeof globalThis.fetch, getCookie: () => null });
    const events: string[] = [];
    api.onSessionEvent((e) => events.push(e.type));
    const err = (await api.json("/sales").catch((e) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(401);
    expect(err.authRequired).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["auth_lost"]);
  });

  it("409 refresh_superseded → repete UMA vez sem pedir login", async () => {
    const calls: string[] = [];
    let n = 0;
    const fetch = vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith("/auth/refresh")) {
        return json(409, { error: { code: "refresh_superseded", message: "", retryable: true } });
      }
      // a outra aba já renovou: a repetição passa
      return n++ === 0 ? json(401, { error: { code: "unauthenticated" } }) : json(200, { ok: true });
    });
    const api = createApiClient({ fetch: fetch as typeof globalThis.fetch, getCookie: () => null });
    const events: string[] = [];
    api.onSessionEvent((e) => events.push(e.type));
    await expect(api.json("/sales")).resolves.toEqual({ ok: true });
    expect(calls).toEqual(["/api/v1/sales", "/api/v1/auth/refresh", "/api/v1/sales"]);
    expect(events).toEqual([]);
  });

  it("409 refresh_superseded seguido de 401 → sessão perdida", async () => {
    const fetch = vi.fn(async (url: string) =>
      url.endsWith("/auth/refresh")
        ? json(409, { error: { code: "refresh_superseded", message: "", retryable: true } })
        : json(401, { error: { code: "unauthenticated" } }),
    );
    const api = createApiClient({ fetch: fetch as typeof globalThis.fetch, getCookie: () => null });
    const events: string[] = [];
    api.onSessionEvent((e) => events.push(e.type));
    const err = (await api.json("/sales").catch((e) => e)) as ApiError;
    expect(err.authRequired).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(events).toEqual(["auth_lost"]);
  });

  it("noRefresh não tenta renovar (login)", async () => {
    const fetch = vi.fn(async () => json(401, { error: { code: "invalid_credentials", message: "E-mail ou senha inválidos.", retryable: false } }));
    const api = createApiClient({ fetch, getCookie: () => null });
    const err = (await api.json("/auth/login", { method: "POST", json: {}, noRefresh: true }).catch((e) => e)) as ApiError;
    expect(err.code).toBe("invalid_credentials");
    expect(err.message).toBe("E-mail ou senha inválidos.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("erros tipados: envelope, Retry-After e falha de rede", async () => {
    const api = createApiClient({
      fetch: async () => json(503, { error: { code: "server_busy", message: "Ocupado", retryable: true } }, { "Retry-After": "7" }),
      getCookie: () => null,
    });
    const err = (await api.json("/voice").catch((e) => e)) as ApiError;
    expect([err.status, err.code, err.retryable, err.retryAfter]).toEqual([503, "server_busy", true, 7]);

    const offline = createApiClient({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
      getCookie: () => null,
    });
    const e2 = (await offline.json("/x").catch((e) => e)) as ApiError;
    expect(e2.isNetwork).toBe(true);
    expect(e2.retryable).toBe(true);

    const html = createApiClient({ fetch: async () => new Response("<html>", { status: 502 }), getCookie: () => null });
    const e3 = (await html.json("/x").catch((e) => e)) as ApiError;
    expect([e3.status, e3.code, e3.retryable]).toEqual([502, "http_502", true]);
  });

  it("204 retorna undefined", async () => {
    const api = createApiClient({ fetch: async () => new Response(null, { status: 204 }), getCookie: () => null });
    await expect(api.json("/auth/logout", { method: "POST" })).resolves.toBeUndefined();
  });

  it("parseRetryAfter aceita segundos e data HTTP", () => {
    expect(parseRetryAfter("5")).toBe(5);
    expect(parseRetryAfter(null)).toBeUndefined();
    const now = Date.parse("2026-12-14T10:00:00Z");
    expect(parseRetryAfter("Mon, 14 Dec 2026 10:00:30 GMT", now)).toBe(30);
  });
});

describe("prazos (D-17)", () => {
  const hang = () => new Promise<Response>(() => undefined);

  it("fetch pendurado que ignora o sinal vira ApiError 'timeout' retryable", async () => {
    let seen: AbortSignal | undefined;
    const c = createApiClient({
      fetch: ((_u: string, init?: RequestInit) => {
        seen = init?.signal ?? undefined;
        return hang();
      }) as typeof fetch,
      getCookie: () => null,
      defaultTimeoutMs: 30,
    });
    const err = (await c.json("/sales").catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("timeout");
    expect(err.retryable).toBe(true);
    expect(err.isNetwork).toBe(true);
    expect(seen?.aborted).toBe(true); // o fetch real é abortado
  });

  it("timeoutMs por chamada sobrepõe o padrão; corpo lento também conta", async () => {
    const c = createApiClient({
      fetch: (async () =>
        new Response(new ReadableStream({ start() {} }), { status: 200 })) as typeof fetch,
      getCookie: () => null,
      defaultTimeoutMs: 10_000,
    });
    const err = (await c.json("/voice", { method: "POST", timeoutMs: 30 }).catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe("timeout");
  });

  it("sinal do chamador cancela com AbortError (não é timeout)", async () => {
    const c = createApiClient({ fetch: hang as unknown as typeof fetch, getCookie: () => null });
    const ctl = new AbortController();
    const p = c.json("/sales", { signal: ctl.signal });
    ctl.abort();
    const err = (await p.catch((e: unknown) => e)) as ApiError;
    expect(err.name).toBe("AbortError");
  });
});

describe("refresh com prazo único (D-17)", () => {
  it("corpo do /auth/refresh pendurado: single-flight termina no prazo e a próxima chamada renova", async () => {
    let refreshCalls = 0;
    let authed = false;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        refreshCalls++;
        if (refreshCalls === 1) {
          // headers 200 chegam, corpo nunca termina
          return new Response(new ReadableStream({ start() {} }), { status: 200 });
        }
        authed = true;
        return json(200, { user: { id: "u1" } });
      }
      return authed ? json(200, { ok: true }) : json(401, { error: { code: "unauthenticated", message: "", retryable: false } });
    });
    const api = createApiClient({ fetch: fetch as unknown as typeof globalThis.fetch, getCookie: () => null, defaultTimeoutMs: 40 });
    const events: string[] = [];
    api.onSessionEvent((e) => events.push(e.type));

    // 2 chamadas concorrentes compartilham o refresh pendurado: ambas terminam com timeout
    const [a, b] = await Promise.all([
      api.json("/sales").catch((e: unknown) => e as ApiError),
      api.json("/reports").catch((e: unknown) => e as ApiError),
    ]);
    expect((a as ApiError).code).toBe("timeout");
    expect((b as ApiError).code).toBe("timeout");
    expect(refreshCalls).toBe(1);
    expect(events).not.toContain("auth_lost"); // prazo não é perda de sessão

    // o refresh pendurado também estoura o próprio prazo (começou ms depois)
    await new Promise((r) => setTimeout(r, 30));
    // a próxima chamada faz um refresh NOVO (não reaproveita a promessa pendurada)
    await expect(api.json("/sales")).resolves.toEqual({ ok: true });
    expect(refreshCalls).toBe(2);
    expect(events).toContain("refreshed");
  });

  it("refresh com corpo de erro pendurado também termina no prazo", async () => {
    let refreshCalls = 0;
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith("/auth/refresh")) {
        refreshCalls++;
        return new Response(new ReadableStream({ start() {} }), { status: 503 });
      }
      return json(401, { error: { code: "unauthenticated", message: "", retryable: false } });
    });
    const api = createApiClient({ fetch: fetch as unknown as typeof globalThis.fetch, getCookie: () => null, defaultTimeoutMs: 40 });
    const err = (await api.json("/sales").catch((e: unknown) => e)) as ApiError;
    expect(err.code).toBe("timeout");
    await new Promise((r) => setTimeout(r, 30));
    await api.json("/sales").catch(() => undefined);
    expect(refreshCalls).toBe(2);
  });
});
