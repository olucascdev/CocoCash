"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, HandCoins, History, House } from "lucide-react";

const items = [
  { href: "/", label: "Início", Icon: House },
  { href: "/historico", label: "Histórico", Icon: History },
  { href: "/fiado", label: "Fiado", Icon: HandCoins },
  { href: "/relatorios", label: "Relatórios", Icon: BarChart3 },
] as const;

export function BottomNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-line/70 bg-bg-2/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-4">
        {items.map(({ href, label, Icon }) => {
          const active = href === "/" ? path === "/" : path.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`relative flex min-h-14 flex-col items-center justify-center gap-1 text-xs ${
                  active ? "font-bold text-lime" : "text-muted hover:text-ink"
                }`}
              >
                {/* indicador de forma (não depende só de cor) */}
                <span
                  aria-hidden
                  className={`absolute top-0 h-[3px] w-10 rounded-b ${active ? "bg-lime" : "bg-transparent"}`}
                />
                <Icon aria-hidden className={`h-5 w-5 ${active ? "stroke-[2.5]" : ""}`} />
                <span>{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
