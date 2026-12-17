import Link from "next/link";
import { formatBRL, formatCalendarDate, formatDateTime } from "@/lib/format";
import { clientStatus, type Client } from "./api";

export function ClientRow({ client: c }: { client: Client }) {
  const s = clientStatus(c);
  return (
    <li>
      <Link href={`/admin/clientes/${c.id}`} className="flex min-h-14 items-center justify-between gap-3 p-3 hover:bg-surface-2">
        <span className="min-w-0">
          <span className="block truncate font-semibold">{c.name}</span>
          <span className="block text-sm text-muted">
            {[c.city, formatBRL(c.monthly_fee_cents), c.due_date ? `vence ${formatCalendarDate(c.due_date)}` : null]
              .filter(Boolean)
              .join(" · ")}
          </span>
          <span className="block text-xs text-muted">
            {c.last_seen_at ? `Último acesso ${formatDateTime(c.last_seen_at)}` : "Nunca acessou"}
          </span>
        </span>
        <span className={`shrink-0 text-sm font-bold ${s.tone}`}>{s.text}</span>
      </Link>
    </li>
  );
}
