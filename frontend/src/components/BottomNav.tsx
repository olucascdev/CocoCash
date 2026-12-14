"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, History, Home } from "lucide-react";

const items = [
  { href: "/", label: "Início", Icon: Home },
  { href: "/historico", label: "Histórico", Icon: History },
  { href: "/relatorios", label: "Relatórios", Icon: BarChart3 },
] as const;

export function BottomNav() {
  const path = usePathname();
  return (
    <nav
      aria-label="Navegação principal"
      className="fixed inset-x-0 bottom-0 z-20 border-t border-gray-300 bg-white pb-[env(safe-area-inset-bottom)]"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-3">
        {items.map(({ href, label, Icon }) => {
          const active = href === "/" ? path === "/" : path.startsWith(href);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-sm font-semibold ${
                  active ? "text-coco-800" : "text-gray-700"
                }`}
              >
                <Icon aria-hidden className={`h-6 w-6 ${active ? "stroke-[2.5]" : ""}`} />
                <span className={active ? "underline decoration-2 underline-offset-4" : ""}>{label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
