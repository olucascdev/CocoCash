"use client";
import { useEffect, useId, useState } from "react";
import { Button, Notice } from "@/components/ui";
import { AmountField } from "@/features/sales/AmountField";
import { centsToInput, formatCalendarDate, localDateISO } from "@/lib/format";
import { adminError, duePreview, type PaymentInput } from "./api";
import { parseFee } from "./clientInput";

export const inputClass =
  "mt-1 min-h-12 w-full rounded-control border border-line bg-bg px-3 text-base text-ink focus:border-lime focus:outline-none";

export function Field({ label, ...rest }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm text-muted">
        {label}
      </label>
      <input id={id} autoComplete="off" {...rest} className={inputClass} />
    </div>
  );
}

export type PaymentDraft = { months: string; amount: string | null; paidAt: string };

export const emptyPayment = (): PaymentDraft => ({ months: "1", amount: null, paidAt: localDateISO() });

/** Valor mostrado: o digitado ou mensalidade × meses. */
export function draftAmount(d: PaymentDraft, feeCents: number): string {
  return d.amount ?? centsToInput(feeCents * (Number(d.months) || 0));
}

export function toPayment(d: PaymentDraft, feeCents: number): PaymentInput | null {
  const months = Number(d.months);
  const amount = draftAmount(d, feeCents).trim();
  const cents = amount ? parseFee(amount) : null; // 0,00 = cortesia; vazio é inválido
  if (!Number.isInteger(months) || months < 1 || cents === null || !d.paidAt || d.paidAt > localDateISO()) return null;
  return { months, amount_cents: cents, paid_at: d.paidAt };
}

/** Meses, valor, data e o novo vencimento calculado pelo servidor. */
export function PaymentFields({
  draft,
  onChange,
  feeCents,
  clientId,
  dueDate,
}: {
  draft: PaymentDraft;
  onChange: (d: PaymentDraft) => void;
  feeCents: number;
  clientId?: string;
  dueDate?: string;
}) {
  const months = Number(draft.months);
  const valid = Number.isInteger(months) && months >= 1 && !!draft.paidAt;
  const key = valid ? `${months}|${draft.paidAt}|${dueDate ?? ""}` : "";
  const [preview, setPreview] = useState<{ key: string; text: string } | null>(null);

  useEffect(() => {
    if (!key) return;
    let alive = true;
    const t = setTimeout(() => {
      duePreview({ months, paid_at: draft.paidAt, client_id: clientId, due_date: dueDate || undefined })
        .then((r) => alive && setPreview({ key, text: `Novo vencimento: ${formatCalendarDate(r.due_date)}` }))
        .catch((e) => alive && setPreview({ key, text: adminError(e) }));
    }, 300);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // key resume meses, data e vencimento base
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, clientId]);

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm text-muted">Meses</p>
        <div className="mt-1 flex gap-2" role="group" aria-label="Meses">
          {["1", "3", "6"].map((m) => (
            <Button
              key={m}
              variant={draft.months === m ? "primary" : "secondary"}
              aria-pressed={draft.months === m}
              className="flex-1"
              onClick={() => onChange({ ...draft, months: m, amount: null })}
            >
              {m}
            </Button>
          ))}
        </div>
      </div>
      <Field
        label="Outra quantidade de meses"
        inputMode="numeric"
        value={draft.months}
        onChange={(e) => onChange({ ...draft, months: e.target.value.replace(/\D/g, ""), amount: null })}
      />
      <AmountField
        label="Valor recebido"
        value={draftAmount(draft, feeCents)}
        onChange={(amount) => onChange({ ...draft, amount })}
      />
      <Field
        label="Data do pagamento"
        type="date"
        max={localDateISO()}
        value={draft.paidAt}
        onChange={(e) => onChange({ ...draft, paidAt: e.target.value })}
      />
      <Notice tone="info">
        <p role="status" data-testid="due-preview">
          {!key ? "Informe os meses e a data." : preview?.key === key ? preview.text : "Calculando vencimento…"}
        </p>
      </Notice>
    </div>
  );
}

/** Senha gerada: fica só na memória da tela e não volta a aparecer. */
export function PasswordReveal({ login, password, onDone }: { login: string; password: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-3" data-testid="password-reveal">
      <Notice tone="warn">Anote ou copie agora. A senha não aparece de novo.</Notice>
      <p className="text-sm text-muted break-all">Login: {login}</p>
      <p className="tabular select-all rounded-card border border-line bg-bg p-3 text-center text-2xl font-bold">
        {password}
      </p>
      <Button
        size="lg"
        onClick={() =>
          void navigator.clipboard.writeText(password).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? "Senha copiada" : "Copiar senha"}
      </Button>
      <Button variant="secondary" className="w-full" onClick={onDone}>
        Concluir
      </Button>
    </div>
  );
}
