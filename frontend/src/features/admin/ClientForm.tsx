"use client";
// Cadastro (criar e editar). Na edição só os campos alterados são enviados.
import { useState } from "react";
import { Button, Notice } from "@/components/ui";
import { AmountField } from "@/features/sales/AmountField";
import { centsToInput, parseBRLInput } from "@/lib/format";
import { adminError, type Client, type ClientInput } from "./api";
import { Field, MAX_ADMIN_CENTS, PaymentFields, emptyPayment, toPayment } from "./fields";

export function ClientForm({
  client,
  onSubmit,
}: {
  client?: Client;
  onSubmit: (input: Partial<ClientInput>) => Promise<void>;
}) {
  const [login, setLogin] = useState(client?.login ?? "");
  const [name, setName] = useState(client?.name ?? "");
  const [phone, setPhone] = useState(client?.phone ?? "");
  const [city, setCity] = useState(client?.city ?? "");
  const [fee, setFee] = useState(client ? centsToInput(client.monthly_fee_cents) : "");
  const [exempt, setExempt] = useState(client?.billing_exempt ?? false);
  const [dueDate, setDueDate] = useState(client?.due_date ?? "");
  const [paying, setPaying] = useState(false);
  const [draft, setDraft] = useState(emptyPayment);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const feeCents = fee.trim() ? parseBRLInput(fee, MAX_ADMIN_CENTS) : 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!login.trim() || !name.trim()) return setError("Preencha o login e o nome.");
    if (feeCents === null) return setError("Mensalidade inválida.");
    const payment = !client && paying ? toPayment(draft, feeCents) : null;
    if (!client && paying && !payment) return setError("Confira o pagamento.");

    const full: ClientInput = {
      login: login.trim(),
      name: name.trim(),
      phone: phone.trim(),
      city: city.trim(),
      monthly_fee_cents: feeCents,
      billing_exempt: exempt,
      due_date: dueDate || undefined,
    };
    let input: Partial<ClientInput> = full;
    if (client) {
      const before: Record<string, unknown> = { ...client, phone: client.phone ?? "", city: client.city ?? "", due_date: client.due_date ?? undefined };
      input = Object.fromEntries(Object.entries(full).filter(([k, v]) => before[k] !== v));
    } else if (payment) {
      input = { ...full, payment };
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(input);
    } catch (err) {
      setError(adminError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" noValidate>
      <Field label="E-mail ou telefone (login)" autoCapitalize="none" value={login} onChange={(e) => setLogin(e.target.value)} />
      <Field label="Nome" value={name} onChange={(e) => setName(e.target.value)} />
      <Field label="Telefone" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <Field label="Cidade" value={city} onChange={(e) => setCity(e.target.value)} />
      <AmountField label="Mensalidade" value={fee} onChange={setFee} />
      <label className="flex min-h-11 items-center gap-3">
        <input type="checkbox" className="h-5 w-5 accent-lime" checked={exempt} onChange={(e) => setExempt(e.target.checked)} />
        Isento de cobrança
      </label>
      <Field label="Vencimento" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      {!client && !exempt && (
        <>
          <label className="flex min-h-11 items-center gap-3">
            <input type="checkbox" className="h-5 w-5 accent-lime" checked={paying} onChange={(e) => setPaying(e.target.checked)} />
            Já registrar um pagamento
          </label>
          {paying && <PaymentFields draft={draft} onChange={setDraft} feeCents={feeCents ?? 0} dueDate={dueDate} />}
        </>
      )}
      {error && (
        <Notice tone="error">
          <span role="alert">{error}</span>
        </Notice>
      )}
      <Button type="submit" size="lg" busy={busy}>
        {client ? "Salvar" : "Criar cliente"}
      </Button>
    </form>
  );
}
