"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, HandCoins, History, House, Receipt } from "lucide-react";

const items = [
  { href: "/", label: "Início", Icon: House },
  { href: "/historico", label: "Histórico", Icon: History },
  { href: "/fiado", label: "Fiado", Icon: HandCoins },
  { href: "/despesas", label: "Despesas", Icon: Receipt },
  { href: "/relatorios", label: "Relatórios", Icon: BarChart3 },
] as const;

export function BottomNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-bg/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {items.map(({ href, label, Icon }) => {
          const active = href === "/" ? path === "/" : path.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-16 flex-col items-center justify-center gap-1 text-xs ${
                  active ? "font-semibold text-lime" : "font-medium text-muted hover:text-ink"
                }`}
              >
                {/* pílula: indicador de forma (não depende só de cor) */}
                <span
                  aria-hidden
                  className={`flex h-8 w-14 items-center justify-center rounded-full transition-colors ${
                    active ? "bg-secondary-bg" : ""
                  }`}
                >
                  <Icon className="h-5 w-5" />
                </span>
                <span>{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
