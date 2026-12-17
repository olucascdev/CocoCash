"use client";
// Busca dados do servidor e guarda um snapshot por conta no IndexedDB.
// Sem conexão, mostra o snapshot com "Atualizado às ..." (AC-23).
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api/client";
import { useSession } from "@/features/auth/SessionProvider";
import { readCache, saveCache } from "./cache";

export type QueryState<T> = {
  data: T | null;
  /** ISO do snapshot quando os dados vieram do cache local. */
  cachedAt: string | null;
  loading: boolean;
  error: ApiError | null;
  reload: () => void;
};

export function useCachedQuery<T>(
  cacheName: string | null,
  fetcher: () => Promise<T>,
  deps: unknown[],
  /** Numa falha mantém o que já está na tela (dados que não vão para o cache). */
  { keepOnError = false }: { keepOnError?: boolean } = {},
): QueryState<T> {
  const { ownerId, dataVersion, status } = useSession();
  const [data, setData] = useState<T | null>(null);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiError | null>(null);
  const [nonce, setNonce] = useState(0);
  const fetcherRef = useRef(fetcher);
  useEffect(() => {
    fetcherRef.current = fetcher;
  });

  useEffect(() => {
    if (!ownerId || status === "loading") return;
    let alive = true;
    (async () => {
      await Promise.resolve();
      if (!alive) return;
      setLoading(true);
      try {
        const fresh = await fetcherRef.current();
        if (!alive) return;
        setData(fresh);
        setCachedAt(null);
        setError(null);
        if (cacheName) void saveCache(ownerId, cacheName, fresh);
      } catch (e) {
        if (!alive) return;
        const err = e instanceof ApiError ? e : new ApiError({ status: 0, code: "network_error", message: "Sem conexão.", retryable: true });
        setError(err);
        const cached = cacheName ? await readCache<T>(ownerId, cacheName) : null;
        if (!alive) return;
        if (cached) {
          setData(cached.data);
          setCachedAt(cached.updatedAt);
        } else if (!keepOnError) {
          setData(null);
          setCachedAt(null);
        }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerId, status, dataVersion, nonce, cacheName, ...deps]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, cachedAt, loading, error, reload };
}
