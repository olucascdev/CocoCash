"use client";
// Aviso de conta bloqueada ou mensalidade perto de vencer.
import { MessageCircle } from "lucide-react";
import { Notice } from "./ui";
import { useSession } from "@/features/auth/SessionProvider";
import { formatCalendarDate } from "@/lib/format";

export function AccountNotice() {
  const { user, blocked } = useSession();
  const b = user?.billing;
  if (!b) return null;
  const days = b.days_until_due;
  const dueSoon = !blocked && !b.exempt && days !== null && days >= 0 && days <= 3;
  if (!blocked && !dueSoon) return null;

  return (
    <Notice tone={blocked ? "error" : "warn"} className="mx-4 mb-2 text-sm">
      <div role="status" data-testid="account-notice">
        {blocked ? (
          <>
            <p className="font-bold">{b.reason === "overdue" ? "Conta bloqueada: mensalidade vencida." : "Conta bloqueada."}</p>
            <p className="text-muted">
              {b.reason === "overdue"
                ? "Entre em contato com o responsável para efetuar o pagamento e liberar sua conta."
                : "Entre em contato com o responsável para liberar sua conta."}
            </p>
            <p className="text-muted">
              Você ainda pode consultar suas vendas, e o que estava pendente será enviado após a liberação.
            </p>
          </>
        ) : (
          <p className="font-bold">
            Sua mensalidade vence {days === 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`}
            {b.due_date ? ` (${formatCalendarDate(b.due_date)})` : ""}.
          </p>
        )}
      </div>
      {b.whatsapp && (
        <div className="mt-2 flex flex-wrap gap-2">
          <a
            href={`https://api.whatsapp.com/send/?phone=${b.whatsapp.replace(/\D/g, "")}&text&type=phone_number&app_absent=0`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-12 items-center gap-2 rounded-control border border-line bg-surface-2 px-4 py-2 text-[15px] font-semibold text-ink hover:border-lime"
          >
            <MessageCircle aria-hidden className="h-4 w-4" /> Falar com o responsável
          </a>
        </div>
      )}
    </Notice>
  );
}
