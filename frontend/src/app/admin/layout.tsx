"use client";
// Painel admin: barra inferior no celular, lateral no desktop. A permissão real é do servidor.
import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { LayoutDashboard, Loader2, LogOut, Users } from "lucide-react";
import { useSession } from "@/features/auth/SessionProvider";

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
    `flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs md:min-h-11 md:flex-none md:flex-row md:justify-start md:gap-2 md:rounded-card md:px-3 md:text-base ${
      active ? "font-bold text-lime md:bg-surface" : "text-muted hover:text-ink"
    }`;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col md:flex-row">
      <nav
        aria-label="Painel"
        className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line/70 bg-bg-2/95 pb-[env(safe-area-inset-bottom)] md:static md:w-52 md:flex-col md:gap-1 md:border-t-0 md:border-r md:bg-transparent md:p-3"
      >
        <span className="hidden px-3 pb-3 text-lg font-bold text-lime md:block">CocoCash</span>
        {items.map(({ href, label, Icon }) => {
          const active = href === "/admin" ? path === href : path.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={active ? "page" : undefined} className={link(active)}>
              <Icon aria-hidden className="h-5 w-5" /> {label}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => void logout().then(() => router.replace("/login"), () => setFailed(true))}
          className={link(false)}
        >
          <LogOut aria-hidden className="h-5 w-5" /> Sair
        </button>
      </nav>
      <main id="conteudo" className="min-w-0 flex-1 px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-24 md:pb-6">
        {failed && <p className="mb-2 text-sm text-danger">Não foi possível sair. Confira a internet.</p>}
        {children}
      </main>
    </div>
  );
}
