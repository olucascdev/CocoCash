// Cliente HTTP same-origin (docs/api.md §1, §7).
// - Cookies HttpOnly fazem a autenticação; tokens nunca são lidos nem guardados pelo JS.
// - Mutações enviam X-CSRF-Token com o valor do cookie cc_csrf (double-submit, D-03).
// - Em 401 `unauthenticated`, tenta POST /auth/refresh UMA vez (single-flight) e repete.
// - Toda chamada tem prazo (D-17): 15 s por padrão, `timeoutMs` por chamada (POST /voice
//   usa 120 s). Estourou → aborta o fetch e lança ApiError retryable code "timeout"
//   (resultado DESCONHECIDO: quem envia mutação reenvia o mesmo UUID). O prazo cobre
//   também a leitura do corpo e vale mesmo que o fetch ignore o AbortSignal.

export type ApiErrorInit = {
  status: number;
  code: string;
  message: string;
  retryable: boolean;
  retryAfter?: number; // segundos
};

export class ApiError extends Error {
  status: number;
  code: string;
  retryable: boolean;
  retryAfter?: number;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.retryable = init.retryable;
    this.retryAfter = init.retryAfter;
  }

  /** Sessão inválida e o refresh falhou: precisa de novo login. */
  get authRequired(): boolean {
    return this.status === 401;
  }

  /** Falha de rede (sem resposta do servidor), inclusive prazo estourado. */
  get isNetwork(): boolean {
    return this.status === 0;
  }

  /** O prazo da requisição estourou: o servidor pode ou não ter processado. */
  get isTimeout(): boolean {
    return this.code === "timeout";
  }
}

export const API_PREFIX = "/api/v1";

/** Prazo padrão de consultas e mutações curtas (D-17). */
export const DEFAULT_TIMEOUT_MS = 15_000;
/** Prazo do POST /voice no cliente (D-17: backend 100 s, proxy 110 s). */
export const VOICE_UPLOAD_TIMEOUT_MS = 120_000;

type Deps = {
  fetch: typeof fetch;
  getCookie: (name: string) => string | null;
  /** Prazo padrão por chamada (ms). */
  defaultTimeoutMs?: number;
};

export function timeoutError(): ApiError {
  return new ApiError({
    status: 0,
    code: "timeout",
    message: "O servidor demorou demais para responder.",
    retryable: true,
  });
}

export function isAbortError(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === "AbortError";
}

function abortError(): Error {
  if (typeof DOMException !== "undefined") return new DOMException("Operação cancelada.", "AbortError");
  const e = new Error("Operação cancelada.");
  e.name = "AbortError";
  return e;
}

export type SessionEvent = { type: "refreshed"; user: unknown } | { type: "auth_lost" };

export type RequestOptions = Omit<RequestInit, "body"> & {
  json?: unknown;
  body?: BodyInit | null;
  /** Não tentar refresh em 401 (login/refresh/logout). */
  noRefresh?: boolean;
  /** Prazo desta chamada em ms (padrão DEFAULT_TIMEOUT_MS). */
  timeoutMs?: number;
};

function browserCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const m = document.cookie.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function parseRetryAfter(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return secs;
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, Math.ceil((date - now) / 1000));
  return undefined;
}

export async function errorFromResponse(res: Response): Promise<ApiError> {
  let code = `http_${res.status}`;
  let message = "Não foi possível concluir agora.";
  let retryable = res.status >= 500 || res.status === 429 || res.status === 408;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string; retryable?: boolean } };
    if (body?.error) {
      if (typeof body.error.code === "string") code = body.error.code;
      if (typeof body.error.message === "string") message = body.error.message;
      if (typeof body.error.retryable === "boolean") retryable = body.error.retryable;
    }
  } catch {
    // corpo não-JSON (ex.: proxy fora do ar): mantém defaults
  }
  return new ApiError({
    status: res.status,
    code,
    message,
    retryable,
    retryAfter: parseRetryAfter(res.headers.get("Retry-After")),
  });
}

export function createApiClient(deps: Deps) {
  let refreshing: Promise<boolean> | null = null;
  const listeners = new Set<(e: SessionEvent) => void>();

  const emit = (e: SessionEvent) => listeners.forEach((l) => l(e));

  function buildInit(opts: RequestOptions): RequestInit {
    const { json, noRefresh: _noRefresh, timeoutMs: _timeoutMs, headers, ...rest } = opts;
    void _noRefresh;
    void _timeoutMs;
    const method = (rest.method ?? "GET").toUpperCase();
    const h = new Headers(headers);
    h.set("Accept", "application/json");
    let body = rest.body;
    if (json !== undefined) {
      h.set("Content-Type", "application/json");
      body = JSON.stringify(json);
    }
    if (!SAFE_METHODS.has(method)) {
      const csrf = deps.getCookie("cc_csrf");
      if (csrf) h.set("X-CSRF-Token", csrf);
    }
    return { ...rest, method, headers: h, body, credentials: "same-origin", cache: "no-store" };
  }

  const defaultTimeoutMs = deps.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function rawFetch(path: string, opts: RequestOptions, signal: AbortSignal): Promise<Response> {
    try {
      return await deps.fetch(`${API_PREFIX}${path}`, { ...buildInit(opts), signal });
    } catch (err) {
      if (signal.aborted || isAbortError(err)) throw abortError();
      throw new ApiError({
        status: 0,
        code: "network_error",
        message: "Sem conexão com o servidor.",
        retryable: true,
      });
    }
  }

  /**
   * Executa `work` com prazo: aborta o fetch ao estourar e, por garantia, rejeita
   * mesmo que a implementação de fetch ignore o sinal. Um `signal` do chamador
   * cancela com AbortError (não é timeout).
   */
  function withDeadline<T>(
    opts: RequestOptions,
    work: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const ms = opts.timeoutMs ?? defaultTimeoutMs;
    const ctl = new AbortController();
    const outer = opts.signal ?? null;
    let timedOut = false;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        outer?.removeEventListener("abort", onOuterAbort);
        fn();
      };
      const onOuterAbort = () => {
        ctl.abort();
        finish(() => reject(abortError()));
      };
      const timer = setTimeout(() => {
        timedOut = true;
        ctl.abort();
        finish(() => reject(timeoutError()));
      }, ms);
      if (outer?.aborted) {
        onOuterAbort();
        return;
      }
      outer?.addEventListener("abort", onOuterAbort);
      work(ctl.signal).then(
        (v) => finish(() => resolve(v)),
        (e) => finish(() => reject(timedOut ? timeoutError() : e)),
      );
    });
  }

  /** Renovação single-flight: chamadas concorrentes aguardam a mesma promessa. */
  function refresh(): Promise<boolean> {
    if (!refreshing) {
      // fetch + leitura/parsing do corpo num ÚNICO prazo: a promessa compartilhada
      // (single-flight) sempre termina, e a próxima chamada faz um refresh novo.
      refreshing = withDeadline({}, async (signal) => {
        const res = await rawFetch("/auth/refresh", { method: "POST", noRefresh: true }, signal);
        if (res.ok) {
          const body = await res.json().catch(() => null);
          return { ok: true as const, user: body?.user };
        }
        if (res.status === 409) {
          // refresh_superseded: outra aba/requisição acabou de renovar com o mesmo
          // cookie; os cookies novos já estão no navegador → só repetir.
          const err = await errorFromResponse(res);
          if (err.code === "refresh_superseded") return { ok: true as const, superseded: true };
          throw err;
        }
        if (res.status === 401 || res.status === 403) return { ok: false as const };
        // 5xx/429 no refresh: não é perda de sessão; falha recuperável
        throw await errorFromResponse(res);
      })
        .then((r) => {
          if (!r.ok) {
            emit({ type: "auth_lost" });
            return false;
          }
          if (!("superseded" in r)) emit({ type: "refreshed", user: r.user });
          return true;
        })
        .finally(() => {
          refreshing = null;
        });
    }
    return refreshing;
  }

  async function send(path: string, opts: RequestOptions, signal: AbortSignal): Promise<Response> {
    let res = await rawFetch(path, opts, signal);
    if (res.status === 401 && !opts.noRefresh) {
      const ok = await refresh();
      if (ok) {
        res = await rawFetch(path, opts, signal);
        if (res.status === 401) {
          // Repetição única também negada: sessão perdida de fato.
          emit({ type: "auth_lost" });
          throw new ApiError({
            status: 401,
            code: "refresh_invalid",
            message: "Sua sessão expirou. Entre novamente.",
            retryable: false,
          });
        }
      } else {
        throw new ApiError({
          status: 401,
          code: "refresh_invalid",
          message: "Sua sessão expirou. Entre novamente.",
          retryable: false,
        });
      }
    }
    if (!res.ok) throw await errorFromResponse(res);
    return res;
  }

  /** Executa a requisição e devolve a Response OK; lança ApiError caso contrário. */
  function request(path: string, opts: RequestOptions = {}): Promise<Response> {
    return withDeadline(opts, (signal) => send(path, opts, signal));
  }

  /** Requisição + leitura do JSON, tudo dentro do mesmo prazo. */
  function json<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    return withDeadline(opts, async (signal) => {
      const res = await send(path, opts, signal);
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    });
  }

  function onSessionEvent(l: (e: SessionEvent) => void): () => void {
    listeners.add(l);
    return () => listeners.delete(l);
  }

  return { request, json, refresh, onSessionEvent };
}

export type ApiClient = ReturnType<typeof createApiClient>;

export const api: ApiClient = createApiClient({
  fetch: (...args) => fetch(...args),
  getCookie: browserCookie,
});
