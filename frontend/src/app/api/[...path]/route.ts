// Proxy same-origin (D-01): repassa /api/* ao backend Go em BACKEND_INTERNAL_URL,
// lido em tempo de execução (não embutido no build). Corpo em streaming (uploads
// multipart), múltiplos Set-Cookie preservados, sem cache.
import type { NextRequest } from "next/server";

export const runtime = "nodejs";

/** Prazo até o backend responder (D-17: backend ≤ 100 s, proxy 110 s, cliente 120 s). */
const PROXY_TIMEOUT_MS = 110_000;

// Cabeçalhos hop-by-hop ou recalculados que não devem ser repassados.
const DROP_REQUEST = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "content-length",
  "accept-encoding",
]);
const DROP_RESPONSE = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-encoding",
  "content-length",
  "set-cookie",
]);

function backendBase(): string | null {
  const url = process.env.BACKEND_INTERNAL_URL;
  if (!url) return null;
  return url.replace(/\/+$/, "");
}

function errorResponse(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message, retryable: true } },
    { status, headers: { "Cache-Control": "no-store", "Retry-After": "5" } },
  );
}

async function proxy(req: NextRequest): Promise<Response> {
  const base = backendBase();
  if (!base) {
    console.error("[proxy] BACKEND_INTERNAL_URL não configurado");
    return errorResponse(503, "unavailable", "Serviço indisponível no momento.");
  }

  const { pathname, search } = req.nextUrl;
  if (!pathname.startsWith("/api/")) {
    return errorResponse(404, "not_found", "Não encontrado.");
  }
  const target = `${base}${pathname}${search}`;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!DROP_REQUEST.has(key.toLowerCase())) headers.set(key, value);
  });
  // Origin, Referer, Cookie e X-CSRF-Token seguem como vieram do navegador.
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) headers.set("X-Forwarded-For", fwd);
  headers.set("X-Forwarded-Host", req.headers.get("host") ?? req.nextUrl.host);
  headers.set("X-Forwarded-Proto", req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", ""));

  const method = req.method.toUpperCase();
  const hasBody = method !== "GET" && method !== "HEAD" && req.body !== null;

  // Cancela se o navegador desistir OU se o backend não responder no prazo.
  const ctl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctl.abort();
  }, PROXY_TIMEOUT_MS);
  const onClientAbort = () => ctl.abort();
  if (req.signal.aborted) ctl.abort();
  else req.signal.addEventListener("abort", onClientAbort, { once: true });

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method,
      headers,
      body: hasBody ? req.body : undefined,
      // Necessário para enviar ReadableStream como corpo no Node (undici).
      ...(hasBody ? { duplex: "half" } : {}),
      redirect: "manual",
      cache: "no-store",
      signal: ctl.signal,
    } as RequestInit & { duplex?: "half" });
  } catch (err) {
    if (timedOut) {
      console.error("[proxy] backend sem resposta no prazo", { route: pathname.replace(/[0-9a-f-]{36}/gi, ":id") });
      return errorResponse(504, "upstream_timeout", "O servidor demorou demais para responder. Tentaremos de novo.");
    }
    if (req.signal.aborted) return new Response(null, { status: 499 });
    console.error("[proxy] backend inacessível:", (err as Error)?.name ?? "erro");
    return errorResponse(502, "unavailable", "Serviço indisponível no momento.");
  } finally {
    // Cabeçalhos chegaram (o backend só responde ao terminar): o corpo segue sem prazo
    // aqui; o cliente mantém o seu (120 s) e aborta se precisar.
    clearTimeout(timer);
  }

  const out = new Headers();
  upstream.headers.forEach((value, key) => {
    if (!DROP_RESPONSE.has(key.toLowerCase())) out.set(key, value);
  });
  for (const cookie of upstream.headers.getSetCookie()) out.append("Set-Cookie", cookie);
  out.set("Cache-Control", "no-store");

  const noBody = method === "HEAD" || upstream.status === 204 || upstream.status === 304;
  return new Response(noBody ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: out,
  });
}

export const GET = proxy;
export const HEAD = proxy;
export const POST = proxy;
export const PUT = proxy;
export const PATCH = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;
