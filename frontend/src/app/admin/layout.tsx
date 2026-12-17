"use client";
// Painel admin: barra inferior no celular, lateral no desktop. A permissão real é do servidor.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LayoutDashboard, Loader2, LogOut, Users } from "lucide-react";
import { useSession } from "@/features/auth/SessionProvider";
import { Logo } from "@/components/Logo";

const items = [
  { href: "/admin", label: "Visão geral", Icon: LayoutDashboard },
  { href: "/admin/clientes", label: "Clientes", Icon: Users },
];

export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const { status, user, logout } = useSession();
  const router = useRouter();
  const path = usePathname();
  const [failed, setFailed] = useState(false);
  const isAdmin = status === "authenticated" && user?.role === "admin";

  useEffect(() => {
    if (status === "anonymous" || status === "needs_login") router.replace("/login");
    else if (status !== "loading" && user?.role !== "admin") router.replace("/");
  }, [status, user, router]);

  if (!isAdmin) {
    return (
      <div className="flex flex-1 items-center justify-center p-8" role="status">
        <Loader2 aria-hidden className="h-8 w-8 animate-spin text-lime" />
        <span className="sr-only">Carregando…</span>
      </div>
    );
  }

  const link = (active: boolean) =>
    `flex min-h-16 flex-1 flex-col items-center justify-center gap-1 text-xs md:min-h-12 md:flex-none md:flex-row md:justify-start md:gap-3 md:rounded-full md:px-4 md:text-[15px] ${
      active ? "font-semibold text-lime md:bg-secondary-bg" : "font-medium text-muted hover:text-ink"
    }`;
  // No celular a pílula envolve o ícone; na lateral, a linha inteira.
  const pill = (active: boolean) =>
    `flex h-8 w-16 items-center justify-center rounded-full md:h-auto md:w-auto md:bg-transparent ${
      active ? "bg-secondary-bg" : ""
    }`;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col md:flex-row">
      <nav
        aria-label="Painel"
        className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] md:sticky md:top-0 md:h-dvh md:w-56 md:flex-col md:gap-1 md:border-t-0 md:border-r md:bg-bg-2 md:p-3"
      >
        <span className="hidden items-center gap-2 px-3 py-3 font-display text-xl font-bold text-lime md:flex">
          <Logo /> CocoCash
        </span>
        {items.map(({ href, label, Icon }) => {
          const active = href === "/admin" ? path === href : path.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={active ? "page" : undefined} className={link(active)}>
              <span aria-hidden className={pill(active)}>
                <Icon className="h-5 w-5" />
              </span>{" "}
              {label}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => void logout().then(() => router.replace("/login"), () => setFailed(true))}
          className={link(false)}
        >
          <span aria-hidden className={pill(false)}>
            <LogOut className="h-5 w-5" />
          </span>{" "}
          Sair
        </button>
      </nav>
      <main id="conteudo" className="min-w-0 flex-1 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-24 md:px-6 md:pb-6">
        {failed && <p className="mb-2 text-sm text-danger">Não foi possível sair. Confira a internet.</p>}
        {children}
      </main>
    </div>
  );
}
