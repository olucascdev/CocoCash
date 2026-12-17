// Snapshots de dados por conta (spec §10.1, AC-23) e perfil local (D-13).
// Nada aqui é credencial: perfil = {id,name,email,role,billing}; tokens ficam só em cookies HttpOnly.
import { idbDelete, idbGet, idbGetAllByOwner, idbPut, withStore } from "@/lib/idb";
import type { User } from "@/types/api";

export type CacheEntry<T> = { key: string; ownerId: string; updatedAt: string; data: T };

const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // política de limpeza: 30 dias

function cacheKey(ownerId: string, name: string) {
  return `${ownerId}:${name}`;
}

export async function saveCache<T>(ownerId: string, name: string, data: T): Promise<void> {
  try {
    await idbPut<CacheEntry<T>>("cache", {
      key: cacheKey(ownerId, name),
      ownerId,
      updatedAt: new Date().toISOString(),
      data,
    });
  } catch {
    // cache é best-effort; nunca quebra a tela
  }
}

export async function readCache<T>(ownerId: string, name: string): Promise<CacheEntry<T> | null> {
  try {
    const e = await idbGet<CacheEntry<T>>("cache", cacheKey(ownerId, name));
    if (!e || e.ownerId !== ownerId) return null;
    if (Date.now() - Date.parse(e.updatedAt) > MAX_AGE_MS) return null;
    return e;
  } catch {
    return null;
  }
}

export async function clearCacheForOwner(ownerId: string): Promise<void> {
  const entries = await idbGetAllByOwner<CacheEntry<unknown>>("cache", ownerId).catch(() => []);
  for (const e of entries) await idbDelete("cache", e.key).catch(() => undefined);
}

/** Remove snapshots de contas diferentes da atual (troca de conta no aparelho). */
export async function clearCacheExcept(ownerId: string): Promise<void> {
  await withStore<undefined>("cache", "readwrite", (s) => {
    const req = s.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) return;
      if ((cur.value as CacheEntry<unknown>).ownerId !== ownerId) cur.delete();
      cur.continue();
    };
  }).catch(() => undefined);
}

type ProfileRecord = { key: "profile"; value: User };

export async function loadProfile(): Promise<User | null> {
  try {
    const r = await idbGet<ProfileRecord>("meta", "profile");
    const v = r?.value;
    if (v && typeof v.id === "string" && typeof v.email === "string") {
      return { id: v.id, email: v.email, name: v.name ?? "", role: v.role, billing: v.billing };
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveProfile(user: User): Promise<void> {
  // Admin nunca fica salvo no aparelho (o painel só funciona online).
  if (user.role === "admin") return clearProfile();
  // Apenas campos de identificação (nunca tokens).
  await idbPut<ProfileRecord>("meta", {
    key: "profile",
    value: { id: user.id, email: user.email, name: user.name, role: user.role, billing: user.billing },
  });
}

export async function clearProfile(): Promise<void> {
  await idbDelete("meta", "profile");
}
