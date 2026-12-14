// Cliente HTTP same-origin (docs/api.md §1, §7).
// - Cookies HttpOnly fazem a autenticação; tokens nunca são lidos nem guardados pelo JS.
// - Mutações enviam X-CSRF-Token com o valor do cookie cc_csrf (double-submit, D-03).
// - Em 401 `unauthenticated`, tenta POST /auth/refresh UMA vez (single-flight) e repete.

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

  /** Falha de rede (sem resposta do servidor). */
  get isNetwork(): boolean {
    return this.status === 0;
  }
}

export const API_PREFIX = "/api/v1";

type Deps = {
  fetch: typeof fetch;
  getCookie: (name: string) => string | null;
};

export type SessionEvent = { type: "refreshed"; user: unknown } | { type: "auth_lost" };

export type RequestOptions = Omit<RequestInit, "body"> & {
  json?: unknown;
  body?: BodyInit | null;
  /** Não tentar refresh em 401 (login/refresh/logout). */
  noRefresh?: boolean;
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
    const { json, noRefresh: _noRefresh, headers, ...rest } = opts;
    void _noRefresh;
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

  async function rawFetch(path: string, opts: RequestOptions): Promise<Response> {
    try {
      return await deps.fetch(`${API_PREFIX}${path}`, buildInit(opts));
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      throw new ApiError({
        status: 0,
        code: "network_error",
        message: "Sem conexão com o servidor.",
        retryable: true,
      });
    }
  }

  /** Renovação single-flight: chamadas concorrentes aguardam a mesma promessa. */
  function refresh(): Promise<boolean> {
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const res = await rawFetch("/auth/refresh", { method: "POST", noRefresh: true });
          if (res.ok) {
            const body = await res.json().catch(() => null);
            emit({ type: "refreshed", user: body?.user });
            return true;
          }
          if (res.status === 409) {
            // refresh_superseded: outra aba/requisição acabou de renovar com o mesmo
            // cookie; os cookies novos já estão no navegador → só repetir.
            const err = await errorFromResponse(res);
            if (err.code === "refresh_superseded") return true;
            throw err;
          }
          if (res.status === 401 || res.status === 403) {
            emit({ type: "auth_lost" });
            return false;
          }
          // 5xx/429 no refresh: não é perda de sessão; falha recuperável
          throw await errorFromResponse(res);
        } finally {
          refreshing = null;
        }
      })();
    }
    return refreshing;
  }

  /** Executa a requisição e devolve a Response OK; lança ApiError caso contrário. */
  async function request(path: string, opts: RequestOptions = {}): Promise<Response> {
    let res = await rawFetch(path, opts);
    if (res.status === 401 && !opts.noRefresh) {
      const ok = await refresh();
      if (ok) {
        res = await rawFetch(path, opts);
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

  async function json<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await request(path, opts);
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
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
