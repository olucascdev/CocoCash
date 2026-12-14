"use client";
// Guarda das rotas do app + cabeçalho, avisos de sessão/conexão e navegação inferior.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Settings, WifiOff } from "lucide-react";
import { useSession } from "@/features/auth/SessionProvider";
import { BottomNav } from "./BottomNav";
import { SettingsDialog } from "./SettingsDialog";

export function AppShell({ children }: { children: React.ReactNode }) {
  const { status, user } = useSession();
  const router = useRouter();
  const [settings, setSettings] = useState(false);

  useEffect(() => {
    if (status === "anonymous") router.replace("/login");
  }, [status, router]);

  if (status === "loading" || status === "anonymous") {
    return (
      <div className="flex flex-1 items-center justify-center p-8" role="status">
        <Loader2 aria-hidden className="h-8 w-8 animate-spin text-coco-700" />
        <span className="sr-only">Carregando…</span>
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-lg flex-1 flex-col pb-[calc(4.5rem+env(safe-area-inset-bottom))]">
      <header className="flex items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2">
        <span className="text-xl font-extrabold text-coco-800">CocoCash</span>
        <button
          type="button"
          onClick={() => setSettings(true)}
          className="flex min-h-11 items-center gap-1 rounded-xl px-3 font-semibold text-gray-800 hover:bg-gray-100"
        >
          <Settings aria-hidden className="h-5 w-5" /> Ajustes
        </button>
      </header>

      {status === "offline" && (
        <div className="mx-4 mb-2 flex items-center gap-2 rounded-xl bg-gray-900 px-3 py-2 text-base text-white" role="status">
          <WifiOff aria-hidden className="h-5 w-5 shrink-0" />
          Sem conexão. Você pode gravar; o envio acontece quando a internet voltar.
        </div>
      )}
      {status === "needs_login" && (
        <div className="mx-4 mb-2 rounded-xl border-l-4 border-amber-700 bg-amber-50 px-3 py-2 text-base text-amber-950" role="status">
          Sua sessão expirou. Você pode gravar, mas o envio só acontece depois de{" "}
          <Link href="/login" className="font-bold underline">
            entrar novamente{user ? ` como ${user.email}` : ""}
          </Link>
          .
        </div>
      )}

      <main id="conteudo" className="flex-1 px-4">
        {children}
      </main>
      <BottomNav />
      <SettingsDialog open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}
