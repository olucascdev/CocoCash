/* CocoCash Service Worker (spec §10.1).
 * - Versionado pela query ?v=<build> do registro: cada deploy usa caches novos.
 * - Precache do app shell: /, /historico, /relatorios, /login e os assets
 *   /_next/static referenciados nessas páginas.
 * - Navegação: network-first com fallback ao cache.
 * - /api/* NUNCA é cacheado (dados autenticados ficam só no IndexedDB, por conta).
 * - Atualização remove apenas caches "cococash-*" antigos; IndexedDB/outbox intactos.
 */
const SW_FORMAT = 1;
const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const PREFIX = "cococash-";
const SHELL_CACHE = `${PREFIX}shell-${SW_FORMAT}-${VERSION}`;
const STATIC_CACHE = `${PREFIX}static-${SW_FORMAT}-${VERSION}`;
const PAGES = ["/", "/historico", "/relatorios", "/fiado", "/despesas", "/login"];
const EXTRA_ASSETS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/favicon.ico",
];
const ASSET_RE = /\/_next\/static\/[^"'\s)\\<>]+/g;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const shell = await caches.open(SHELL_CACHE);
      const statics = await caches.open(STATIC_CACHE);
      const assets = new Set(EXTRA_ASSETS);
      // Páginas são obrigatórias: se alguma falhar, a instalação falha e o SW
      // anterior (se houver) continua servindo o app offline.
      for (const page of PAGES) {
        const res = await fetch(new Request(page, { cache: "reload", credentials: "same-origin" }));
        if (!res.ok) throw new Error(`precache falhou: ${page} ${res.status}`);
        const html = await res.clone().text();
        for (const m of html.matchAll(ASSET_RE)) assets.add(m[0].replace(/&amp;/g, "&"));
        await shell.put(page, res);
      }
      await Promise.all(
        [...assets].map(async (url) => {
          try {
            const res = await fetch(new Request(url, { cache: "reload", credentials: "same-origin" }));
            if (res.ok) await statics.put(url, res);
          } catch {
            /* asset opcional; será buscado sob demanda */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith(PREFIX) && k !== SHELL_CACHE && k !== STATIC_CACHE)
          .map((k) => caches.delete(k)),
      );
      await self.clients.claim();
    })(),
  );
});

function shellKey(pathname) {
  const p = pathname.replace(/\/+$/, "") || "/";
  return PAGES.includes(p) ? p : null;
}

async function handleNavigation(request) {
  const url = new URL(request.url);
  const key = shellKey(url.pathname);
  try {
    const res = await fetch(request);
    if (res.ok && key && res.type === "basic" && !res.redirected) {
      const copy = res.clone();
      caches.open(SHELL_CACHE).then((c) => c.put(key, copy)).catch(() => {});
    }
    return res;
  } catch {
    const cache = await caches.open(SHELL_CACHE);
    const cached = (key && (await cache.match(key))) || (await cache.match("/"));
    if (cached) return cached;
    return new Response(
      "<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>CocoCash</title><body style=\"font-family:sans-serif;padding:2rem\"><h1>Sem conexão</h1><p>Abra o CocoCash uma vez com internet para usar sem conexão.</p></body></html>",
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request, { ignoreSearch: false });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.type === "basic") cache.put(request, res.clone()).catch(() => {});
  return res;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE);
  const hit = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      if (res.ok && res.type === "basic") cache.put(request, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => undefined);
  return hit || (await network) || Response.error();
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Nunca interceptar API (autenticada) nem o próprio SW.
  if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    event.respondWith(handleNavigation(request));
    return;
  }
  // Requisições RSC do roteador: só rede (em falha, o Next recarrega a página → navegação acima).
  if (request.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) return;

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request));
    return;
  }
  if (EXTRA_ASSETS.includes(url.pathname) || url.pathname.startsWith("/icons/")) {
    event.respondWith(staleWhileRevalidate(request));
  }
});
