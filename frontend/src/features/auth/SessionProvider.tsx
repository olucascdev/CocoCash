"use client";
// Sessão (spec §4.1, D-13): cookies HttpOnly autenticam; o aparelho guarda só o perfil
// do último usuário ({id,name,email}) para abrir offline e gravar.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api/client";
import { requestPersistentStorage } from "@/lib/idb";
import type { User } from "@/types/api";
import { announceSessionChange, getTabOwner, isTabOwner, onSessionChange, setTabOwner } from "./tabSession";
import { clearCacheExcept, clearCacheForOwner, clearProfile, loadProfile, saveProfile } from "@/features/offline/cache";
import { listOutbox, onOutboxChange, type VoiceOutboxItem } from "@/features/offline/outbox";
import { createSyncEngine, type SyncEngine, type SyncEvent, type SyncTimeouts } from "@/features/offline/sync";

export type SessionStatus =
  | "loading"
  | "authenticated" // sessão válida confirmada pelo servidor
  | "offline" // sem servidor, mas há perfil local do usuário: app abre e grava
  | "needs_login" // sessão expirou (refresh falhou): fila mantida, pedir login da MESMA conta
  | "anonymous"; // sem perfil local: precisa entrar (online)

type Ctx = {
  status: SessionStatus;
  user: User | null;
  /** Dono das gravações (perfil atual), mesmo offline. */
  ownerId: string | null;
  outbox: VoiceOutboxItem[];
  engine: SyncEngine;
  /** Incrementa quando dados do servidor mudaram (venda criada/editada/cancelada). */
  dataVersion: number;
  bumpData: () => void;
  login: (email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
  recheck: () => Promise<void>;
  /** Conta bloqueada: consulta liberada, escrita não. */
  blocked: boolean;
  storagePersisted: boolean | null;
};

const SessionContext = createContext<Ctx | null>(null);

// Uma instância por aba; o dono é lido a cada envio.
let ownerRef: string | null = null;
let syncAllowed = false;
/**
 * Prazos do motor. Produção usa os padrões (D-17); o E2E injeta prazos curtos via
 * `window.__COCOCASH_TEST_TIMEOUTS__` (addInitScript) para simular rede pendurada.
 */
function timeoutOverrides(): Partial<SyncTimeouts> | undefined {
  if (typeof window === "undefined") return undefined;
  const o = (window as unknown as { __COCOCASH_TEST_TIMEOUTS__?: Partial<SyncTimeouts> }).__COCOCASH_TEST_TIMEOUTS__;
  return o && typeof o === "object" ? o : undefined;
}
const engine = createSyncEngine({
  api,
  getOwnerId: () => (syncAllowed && ownerRef && isTabOwner(ownerRef) ? ownerRef : null),
  timeouts: timeoutOverrides(),
});

const SYNC_INTERVAL_MS = 30_000;

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [user, setUser] = useState<User | null>(null);
  const [outbox, setOutbox] = useState<VoiceOutboxItem[]>([]);
  const [dataVersion, setDataVersion] = useState(0);
  const [storagePersisted, setStoragePersisted] = useState<boolean | null>(null);
  const statusRef = useRef<SessionStatus>("loading");

  const blockedRef = useRef(false);

  const apply = useCallback((s: SessionStatus, u: User | null) => {
    statusRef.current = s;
    blockedRef.current = u?.billing?.blocked === true;
    engine.setAccountBlocked(blockedRef.current);
    ownerRef = u?.id ?? null;
    // Envia somente com sessão plausível; em needs_login a fila espera o login da mesma conta.
    syncAllowed = s === "authenticated" || s === "offline";
    setUser(u);
    setStatus(s);
  }, []);

  const refreshOutbox = useCallback(async () => {
    if (!ownerRef) {
      setOutbox([]);
      return;
    }
    try {
      setOutbox(await listOutbox(ownerRef));
    } catch {
      setOutbox([]);
    }
  }, []);

  const recheck = useCallback(async () => {
    const profile = await loadProfile();
    try {
      const { user: me } = await api.json<{ user: User }>("/auth/me");
      if (profile && profile.id !== me.id) await clearCacheExcept(me.id);
      await saveProfile(me).catch(() => undefined);
      setTabOwner(me.id); // confirmado pelo servidor: é a conta dos cookies
      apply("authenticated", me);
      engine.resumeAfterLogin();
    } catch (e) {
      const err = e instanceof ApiError ? e : null;
      if (err?.status === 401) {
        apply(profile ? "needs_login" : "anonymous", profile);
      } else {
        // rede/servidor indisponível: abre com o perfil local, se houver
        apply(profile ? "offline" : "anonymous", profile);
      }
    }
    await refreshOutbox();
  }, [apply, refreshOutbox]);

  /** Relê `me` (bloqueio e vencimento). Falha de rede não muda a sessão. */
  const refreshAccount = useCallback(async () => {
    if (statusRef.current !== "authenticated") return;
    try {
      const { user: me } = await api.json<{ user: User }>("/auth/me");
      if (statusRef.current !== "authenticated") return;
      if (me.id !== ownerRef) return void recheck(); // outra aba trocou de conta
      await saveProfile(me).catch(() => undefined);
      apply("authenticated", me);
      void engine.sync();
    } catch {
      /* tenta de novo no próximo gatilho */
    }
  }, [apply, recheck]);

  // Outra aba entrou ou saiu: relê a sessão antes de enviar qualquer coisa.
  useEffect(() => onSessionChange(() => void recheck()), [recheck]);

  // Inicialização
  useEffect(() => {
    // assíncrono: o estado só muda após a resposta (não é setState síncrono)
    const t = setTimeout(() => void recheck(), 0);
    void requestPersistentStorage().then(setStoragePersisted);
    return () => clearTimeout(t);
  }, [recheck]);

  // Eventos do cliente HTTP e da sincronização
  useEffect(() => {
    const offApi = api.onSessionEvent((e) => {
      if (e.type === "auth_lost" && statusRef.current !== "anonymous") {
        apply("needs_login", user);
      }
    });
    const offSync = engine.on((e: SyncEvent) => {
      if (e.type === "result" || e.type === "sale_result" || e.type === "receipt_result" || e.type === "expense_result") {
        setDataVersion((v) => v + 1);
        if (statusRef.current === "offline") apply("authenticated", user);
      } else if (e.type === "account_blocked") {
        // Sem consultar `me` aqui: o próximo ciclo (30 s) confirma, sem laço.
        if (user) {
          const billing = user.billing ?? {
            blocked: true, reason: null, exempt: false, due_date: null,
            days_until_due: null, monthly_fee_cents: 0, pix_key: "", whatsapp: "",
          };
          const next = { ...user, billing: { ...billing, blocked: true } };
          void saveProfile(next).catch(() => undefined);
          apply(statusRef.current, next);
        }
      } else if (e.type === "auth_required") {
        apply("needs_login", user);
      }
    });
    return () => {
      offApi();
      offSync();
    };
  }, [apply, user]);

  // Outbox: mudanças locais e de outras abas
  useEffect(() => {
    const off = onOutboxChange(() => void refreshOutbox());
    let ch: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      ch = new BroadcastChannel("cococash-outbox");
      ch.onmessage = () => void refreshOutbox();
    }
    return () => {
      off();
      ch?.close();
    };
  }, [refreshOutbox]);

  // Gatilhos de sincronização: init, online, voltar à tela, intervalo e próximo retry.
  useEffect(() => {
    if (status !== "authenticated" && status !== "offline") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;

    const schedule = async () => {
      if (timer) clearTimeout(timer);
      if (disposed) return;
      const at = await engine.nextWakeAt().catch(() => null);
      const delay = at === null ? SYNC_INTERVAL_MS : Math.max(1_000, Math.min(at - Date.now(), SYNC_INTERVAL_MS));
      timer = setTimeout(() => void run(), delay);
    };
    const run = async (resume = false) => {
      if (disposed) return;
      if (document.visibilityState === "visible") {
        if (statusRef.current === "offline") await recheck();
        else if (blockedRef.current) await refreshAccount();
        else if (resume) void refreshAccount();
        // Voltar à tela / rede mudou: um fetch iniciado antes pode estar morto
        // (PWA congelado, troca 4G↔Wi-Fi) → o motor abandona a execução velha.
        await (resume ? engine.resume() : engine.sync()).catch(() => undefined);
      }
      void schedule();
    };
    const onResume = () => {
      if (document.visibilityState === "visible") void run(true);
    };
    const offOutbox = onOutboxChange(() => {
      // nova gravação na fila: tenta enviar já
      void engine.sync().catch(() => undefined).then(schedule);
    });
    // Troca de rede sem passar por offline (só Chromium; nos demais, ignorado).
    const conn = (navigator as Navigator & { connection?: EventTarget }).connection;

    window.addEventListener("online", onResume);
    window.addEventListener("pageshow", onResume);
    document.addEventListener("visibilitychange", onResume);
    document.addEventListener("resume", onResume); // Page Lifecycle (descongelou)
    conn?.addEventListener?.("change", onResume);
    void run();
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      offOutbox();
      window.removeEventListener("online", onResume);
      window.removeEventListener("pageshow", onResume);
      document.removeEventListener("visibilitychange", onResume);
      document.removeEventListener("resume", onResume);
      conn?.removeEventListener?.("change", onResume);
    };
  }, [status, recheck, refreshAccount]);

  const login = useCallback(
    async (email: string, password: string) => {
      // Durante o login os cookies mudam: nenhuma aba envia até saber quem entrou.
      const before = getTabOwner();
      setTabOwner("");
      let me: User;
      try {
        ({ user: me } = await api.json<{ user: User }>("/auth/login", {
          method: "POST",
          json: { email, password },
          noRefresh: true,
        }));
      } catch (e) {
        if (before !== null) setTabOwner(before);
        throw e;
      }
      setTabOwner(me.id);
      const prev = await loadProfile();
      if (prev && prev.id !== me.id) await clearCacheExcept(me.id);
      await saveProfile(me);
      apply("authenticated", me);
      announceSessionChange();
      await refreshOutbox();
      void engine.resumeAfterLogin();
      return me;
    },
    [apply, refreshOutbox],
  );

  /** Encerra a sessão no servidor (exige conexão) e bloqueia o acesso offline. */
  const logout = useCallback(async () => {
    await api.json("/auth/logout", { method: "POST", noRefresh: true });
    setTabOwner("");
    const owner = ownerRef;
    await clearProfile().catch(() => undefined);
    if (owner) await clearCacheForOwner(owner).catch(() => undefined);
    // Gravações pendentes NÃO são apagadas: continuam vinculadas ao dono e só
    // serão enviadas se a mesma conta entrar de novo.
    apply("anonymous", null);
    announceSessionChange();
    setOutbox([]);
  }, [apply]);

  const bumpData = useCallback(() => setDataVersion((v) => v + 1), []);

  const value = useMemo<Ctx>(
    () => ({
      status,
      user,
      ownerId: user?.id ?? null,
      outbox,
      engine,
      dataVersion,
      bumpData,
      login,
      logout,
      recheck,
      blocked: user?.billing?.blocked === true,
      storagePersisted,
    }),
    [status, user, outbox, dataVersion, bumpData, login, logout, recheck, storagePersisted],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): Ctx {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession fora do SessionProvider");
  return ctx;
}
