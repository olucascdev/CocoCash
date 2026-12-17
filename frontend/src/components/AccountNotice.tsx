"use client";
// Aviso de conta bloqueada ou mensalidade perto de vencer, com Pix e WhatsApp.
import { useState } from "react";
import { Copy, MessageCircle } from "lucide-react";
import { Button, Notice } from "./ui";
import { useSession } from "@/features/auth/SessionProvider";
import { formatCalendarDate } from "@/lib/format";

export function AccountNotice() {
  const { user, blocked } = useSession();
  const [copied, setCopied] = useState<boolean | null>(null);
  const b = user?.billing;
  if (!b) return null;
  const days = b.days_until_due;
  const dueSoon = !blocked && !b.exempt && days !== null && days >= 0 && days <= 3;
  if (!blocked && !dueSoon) return null;

  async function copyPix() {
    try {
      await navigator.clipboard.writeText(b!.pix_key);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Notice tone={blocked ? "error" : "warn"} className="mx-4 mb-2 text-sm">
      <div role="status" data-testid="account-notice">
        {blocked ? (
          <>
            <p className="font-bold">Conta bloqueada{b.reason === "overdue" ? ": mensalidade vencida" : ""}.</p>
            <p className="text-muted">
              Você pode consultar. O que já estava pendente fica guardado e é enviado após a liberação.
            </p>
          </>
        ) : (
          <p className="font-bold">
            Sua mensalidade vence {days === 0 ? "hoje" : days === 1 ? "amanhã" : `em ${days} dias`}
            {b.due_date ? ` (${formatCalendarDate(b.due_date)})` : ""}.
          </p>
        )}
      </div>
      {(b.pix_key || b.whatsapp) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {b.pix_key && (
            <Button variant="secondary" onClick={copyPix}>
              <Copy aria-hidden className="h-4 w-4" /> {copied ? "Pix copiado" : "Copiar Pix"}
            </Button>
          )}
          {b.whatsapp && (
            <a
              href={`https://wa.me/${b.whatsapp.replace(/\D/g, "")}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center gap-2 rounded-card border border-line bg-surface-2 px-4 py-2 text-base font-semibold text-ink hover:border-lime"
            >
              <MessageCircle aria-hidden className="h-4 w-4" /> WhatsApp
            </a>
          )}
        </div>
      )}
      {copied === false && <p className="mt-1 break-all">Chave Pix: {b.pix_key}</p>}
    </Notice>
  );
}
