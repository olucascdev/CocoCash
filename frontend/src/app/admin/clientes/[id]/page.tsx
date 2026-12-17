"use client";
import { useState } from "react";
import { useParams } from "next/navigation";
import { useCachedQuery } from "@/features/offline/useCachedQuery";
import {
  addPayment,
  adminError,
  cancelPayment,
  clientStatus,
  getClient,
  newPassword,
  setBlocked,
  updateClient,
  type Client,
  type Payment,
} from "@/features/admin/api";
import { ClientForm } from "@/features/admin/ClientForm";
import { PasswordReveal, PaymentFields, emptyPayment, toPayment, type PaymentDraft } from "@/features/admin/fields";
import { Dialog } from "@/components/Dialog";
import { Button, Notice } from "@/components/ui";
import { newOperationId } from "@/features/recorder/useRecorder";
import { formatBRL, formatCalendarDate } from "@/lib/format";

type Modal = { kind: "pay" | "edit" | "block" | "password" } | { kind: "cancel"; payment: Payment };

export default function ClientPage() {
  const { id } = useParams<{ id: string }>();
  const q = useCachedQuery(null, () => getClient(id), [id], { keepOnError: true });
  const [modal, setModal] = useState<Modal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [password, setPassword] = useState<string | null>(null);
  const data = q.data?.client.id === id ? q.data : null;

  function close() {
    setModal(null);
    setError(null);
    setPassword(null); // a senha some junto com a janela
  }

  async function run(action: () => Promise<unknown>, keepOpen = false) {
    setBusy(true);
    setError(null);
    try {
      await action();
      if (!keepOpen) close();
      q.reload();
    } catch (e) {
      setError(adminError(e));
      q.reload(); // pode ter registrado sem a resposta chegar
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return q.error ? <Notice tone="error">{adminError(q.error)}</Notice> : <p role="status">Carregando…</p>;
  }
  const c = data.client;
  const status = clientStatus(c);
  const manualBlock = c.blocked && c.reason === "manual";
  const rows: [string, string][] = [
    ["Login", c.login],
    ["Telefone", c.phone || "—"],
    ["Cidade", c.city || "—"],
    ["Mensalidade", formatBRL(c.monthly_fee_cents)],
    ["Vencimento", c.due_date ? formatCalendarDate(c.due_date) : "—"],
  ];

  return (
    <div className="max-w-md space-y-4 lg:grid lg:max-w-none lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
      <div className="space-y-4">
      {q.error && <Notice tone="error">{adminError(q.error)}</Notice>}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{c.name}</h1>
        <p className={`font-bold ${status.tone}`} data-testid="client-status">
          {status.text}
        </p>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 rounded-card border border-line bg-bg-2 p-4">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted">{k}</dt>
            <dd className="tabular break-all">{v}</dd>
          </div>
        ))}
      </dl>

      <Button size="lg" onClick={() => setModal({ kind: "pay" })}>
        Registrar pagamento
      </Button>
      <div className="grid grid-cols-3 gap-2">
        <Button variant="secondary" className="whitespace-nowrap !px-2" onClick={() => setModal({ kind: "edit" })}>
          Editar
        </Button>
        <Button variant="secondary" className="whitespace-nowrap !px-2" onClick={() => setModal({ kind: "block" })}>
          {manualBlock ? "Desbloquear" : "Bloquear"}
        </Button>
        <Button variant="secondary" className="whitespace-nowrap !px-2" onClick={() => setModal({ kind: "password" })}>
          Nova senha
        </Button>
      </div>

      </div>

      <section aria-label="Pagamentos" className="rounded-card border border-line bg-bg-2 p-4">
        <h2 className="mb-2 font-bold">Pagamentos</h2>
        {data.payments.length === 0 && <p className="text-sm text-muted">Nenhum pagamento.</p>}
        <ul className="divide-y divide-line" data-testid="payments">
          {data.payments.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className={`tabular font-semibold ${p.canceled_at ? "text-muted line-through" : ""}`}>
                  {formatBRL(p.amount_cents)} · {p.months === 1 ? "1 mês" : `${p.months} meses`}
                </p>
                <p className="text-sm text-muted">
                  {formatCalendarDate(p.paid_at)}
                  {p.canceled_at
                    ? " · cancelado"
                    : p.covers_until
                      ? ` · cobre até ${formatCalendarDate(p.covers_until)}`
                      : ""}
                  {p.note ? ` · ${p.note}` : ""}
                </p>
              </div>
              {!p.canceled_at && (
                <Button variant="ghost" onClick={() => setModal({ kind: "cancel", payment: p })}>
                  Cancelar
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>

      <Dialog open={modal?.kind === "pay"} onClose={close} title="Registrar pagamento">
        <PayForm client={c} busy={busy} onPay={(input) => run(() => addPayment(c.id, input))} />
        {error && <Notice tone="error" className="mt-3">{error} Confira a lista antes de lançar de novo.</Notice>}
      </Dialog>

      <Dialog open={modal?.kind === "edit"} onClose={close} title="Editar cliente">
        <ClientForm
          client={c}
          onSubmit={async (patch) => {
            if (Object.keys(patch).length) await updateClient(c.id, patch);
            close();
            q.reload();
          }}
        />
      </Dialog>

      <Dialog
        open={modal?.kind === "block"}
        onClose={close}
        title={manualBlock ? "Desbloquear cliente" : "Bloquear cliente"}
      >
        <div className="space-y-3">
          <p>
            {manualBlock
              ? "O cliente volta a registrar vendas, se não estiver vencido."
              : "O cliente consulta, mas não registra vendas."}
          </p>
          <Button
            size="lg"
            variant={manualBlock ? "primary" : "danger"}
            busy={busy}
            onClick={() => run(() => setBlocked(c.id, !manualBlock))}
          >
            {manualBlock ? "Sim, desbloquear" : "Sim, bloquear"}
          </Button>
          {error && <Notice tone="error">{error}</Notice>}
        </div>
      </Dialog>

      <Dialog open={modal?.kind === "password"} onClose={close} title="Nova senha">
        {password ? (
          <PasswordReveal login={c.login} password={password} onDone={close} />
        ) : (
          <div className="space-y-3">
            <p>A senha atual deixa de valer e o cliente precisa entrar de novo.</p>
            <Button
              size="lg"
              busy={busy}
              onClick={() => run(async () => setPassword((await newPassword(c.id)).password), true)}
            >
              Gerar nova senha
            </Button>
            {error && <Notice tone="error">{error}</Notice>}
          </div>
        )}
      </Dialog>

      <Dialog open={modal?.kind === "cancel"} onClose={close} title="Cancelar pagamento">
        {modal?.kind === "cancel" && (
          <div className="space-y-3">
            <p>
              Cancelar o pagamento de {formatBRL(modal.payment.amount_cents)}? O vencimento é recalculado.
            </p>
            <Button size="lg" variant="danger" busy={busy} onClick={() => run(() => cancelPayment(modal.payment.id))}>
              Sim, cancelar pagamento
            </Button>
            {error && <Notice tone="error">{error}</Notice>}
          </div>
        )}
      </Dialog>
    </div>
  );
}

function PayForm({
  client,
  busy,
  onPay,
}: {
  client: Client;
  busy: boolean;
  onPay: (input: NonNullable<ReturnType<typeof toPayment>> & { id: string }) => void;
}) {
  const [draft, setDraft] = useState(emptyPayment);
  // Mesmo id enquanto os dados não mudam: reenviar não duplica.
  const [opId, setOpId] = useState(newOperationId);
  const payment = toPayment(draft, client.monthly_fee_cents);
  const change = (d: PaymentDraft) => {
    setDraft(d);
    setOpId(newOperationId());
  };
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (payment) onPay({ ...payment, id: opId });
      }}
    >
      <PaymentFields draft={draft} onChange={change} feeCents={client.monthly_fee_cents} clientId={client.id} />
      <Button type="submit" size="lg" busy={busy} disabled={!payment}>
        Confirmar pagamento
      </Button>
    </form>
  );
}
