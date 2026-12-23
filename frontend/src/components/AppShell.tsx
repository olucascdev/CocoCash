"use client";
// Guarda das rotas do app + cabeçalho, avisos de sessão/conexão e navegação inferior.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft, Loader2, Settings, WifiOff } from "lucide-react";
import { useSession } from "@/features/auth/SessionProvider";
import { AccountNotice } from "./AccountNotice";
import { BottomNav } from "./BottomNav";
import { Logo } from "./Logo";
import { SettingsDialog } from "./SettingsDialog";

const TITLES: Record<string, string> = { "/historico": "Histórico", "/relatorios": "Relatórios", "/fiado": "Fiado", "/despesas": "Despesas" };

export function AppShell({ children }: { children: React.ReactNode }) {
  const { status, user } = useSession();
  const router = useRouter();
  const path = usePathname();
  const [settings, setSettings] = useState(false);
  const title = TITLES[path];

  useEffect(() => {
    if (status === "anonymous") router.replace("/login");
    else if (user?.role === "admin") router.replace("/admin");
  }, [status, user, router]);

  if (status === "loading" || status === "anonymous" || user?.role === "admin") {
    return (
      <div className="flex flex-1 items-center justify-center p-8" role="status">
        <Loader2 aria-hidden className="h-8 w-8 animate-spin text-lime" />
        <span className="sr-only">Carregando…</span>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col pb-[calc(5rem+env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
        {title ? (
          <div className="flex items-center gap-1">
            <Link
              href="/"
              aria-label="Voltar para o início"
              className="-ml-2 flex h-12 w-12 items-center justify-center rounded-full text-ink hover:bg-surface"
            >
              <ArrowLeft aria-hidden className="h-5 w-5" />
            </Link>
            <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
          </div>
        ) : (
          <span className="flex items-center gap-2 font-display text-xl font-bold text-lime">
            <Logo /> CocoCash
          </span>
        )}
        <button
          type="button"
          onClick={() => setSettings(true)}
          aria-label="Ajustes"
          className="flex h-12 w-12 items-center justify-center rounded-full border border-line text-muted hover:bg-surface hover:text-ink"
        >
          <Settings aria-hidden className="h-5 w-5" />
        </button>
      </header>

      {status === "offline" && (
        <div
          className="mx-4 mb-2 flex items-center gap-2 rounded-card border border-line bg-surface px-3 py-2 text-sm"
          role="status"
        >
          <WifiOff aria-hidden className="h-5 w-5 shrink-0 text-warn" />
          Sem conexão. Você pode gravar; o envio acontece quando a internet voltar.
        </div>
      )}
      {status === "needs_login" && (
        <div className="mx-4 mb-2 rounded-card border border-l-4 border-line border-l-warn bg-surface px-3 py-2 text-sm" role="status">
          Sua sessão expirou. Você pode gravar, mas o envio só acontece depois de{" "}
          <Link href="/login" className="font-bold text-lime underline">
            entrar novamente{user ? ` como ${user.email}` : ""}
          </Link>
          .
        </div>
      )}

      <AccountNotice />

      <main id="conteudo" className="flex-1 px-4">
        {children}
      </main>
      <BottomNav />
      <SettingsDialog open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}
