"use client";
// Edição de valor (PATCH) e cancelamento lógico com confirmação (spec §4.4).
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { centsToInput, formatBRL, formatDateTime, parseBRLInput } from "@/lib/format";
import type { Sale } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { AmountField } from "./AmountField";
import { cancelSale, updateSaleAmount } from "./api";
import { actionErrorMessage } from "./messages";

export function SaleEditDialog({
  sale,
  onClose,
  onChanged,
  startWithCancel = false,
}: {
  sale: Sale | null;
  onClose: () => void;
  onChanged?: (s: Sale) => void;
  startWithCancel?: boolean;
}) {
  return (
    <Dialog open={!!sale} onClose={onClose} title={startWithCancel ? "Desfazer venda" : "Editar venda"}>
      {sale && (
        <SaleEditForm key={sale.id} sale={sale} onClose={onClose} onChanged={onChanged} startWithCancel={startWithCancel} />
      )}
    </Dialog>
  );
}

function SaleEditForm({
  sale,
  onClose,
  onChanged,
  startWithCancel,
}: {
  sale: Sale;
  onClose: () => void;
  onChanged?: (s: Sale) => void;
  startWithCancel: boolean;
}) {
  const { status, bumpData, blocked } = useSession();
  const announce = useAnnounce();
  const [value, setValue] = useState(centsToInput(sale.amount_cents));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"save" | "cancel" | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(startWithCancel);
  const canceled = sale.status === "canceled";
  const offline = status === "offline";

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseBRLInput(value);
    if (cents === null) {
      setInvalid("Digite um valor válido, por exemplo 15,00.");
      return;
    }
    setInvalid(null);
    if (cents === sale.amount_cents) {
      onClose();
      return;
    }
    setBusy("save");
    setError(null);
    try {
      const updated = await updateSaleAmount(sale.id, cents);
      announce(`Venda corrigida para ${formatBRL(updated.amount_cents)}`);
      bumpData();
      onChanged?.(updated);
      onClose();
    } catch (err) {
      setError(actionErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function doCancel() {
    setBusy("cancel");
    setError(null);
    try {
      const updated = await cancelSale(sale.id);
      announce(`Venda de ${formatBRL(updated.amount_cents)} cancelada`);
      bumpData();
      onChanged?.(updated);
      onClose();
    } catch (err) {
      setError(actionErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-base">
        <dt className="font-semibold text-muted">Data</dt>
        <dd className="tabular">{formatDateTime(sale.sold_at)}</dd>
        <dt className="font-semibold text-muted">Valor atual</dt>
        <dd className="tabular font-bold">{formatBRL(sale.amount_cents)}</dd>
        {sale.debtor && (
          <>
            <dt className="font-semibold text-muted">Fiado</dt>
            <dd>{sale.debtor.name}</dd>
          </>
        )}
        {sale.transcription && (
          <>
            <dt className="font-semibold text-muted">Você disse</dt>
            <dd data-testid="transcription">“{sale.transcription}”</dd>
          </>
        )}
      </dl>

      {offline && <Notice tone="warn">Sem internet. Editar e desfazer só funcionam conectado.</Notice>}
      {blocked && <Notice tone="warn">Conta bloqueada. Editar e desfazer voltam após a liberação.</Notice>}
      {canceled && <Notice tone="warn">Esta venda está cancelada e não entra nos totais.</Notice>}

      {!canceled && !confirmCancel && (
        <>
          <AmountField value={value} onChange={setValue} invalid={invalid} label="Valor correto" />
          <Button type="submit" className="w-full" busy={busy === "save"} disabled={offline || blocked || busy !== null}>
            Salvar valor
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => setConfirmCancel(true)} disabled={busy !== null}>
            Cancelar esta venda
          </Button>
        </>
      )}

      {!canceled && confirmCancel && (
        <div className="space-y-3" role="group" aria-label="Confirmar cancelamento">
          <p className="text-lg font-semibold">
            Cancelar a venda de {formatBRL(sale.amount_cents)}? Ela deixa de contar no faturamento.
          </p>
          <Button variant="danger" className="w-full" onClick={doCancel} busy={busy === "cancel"} disabled={offline || blocked || busy !== null}>
            Sim, cancelar venda
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => (startWithCancel ? onClose() : setConfirmCancel(false))} disabled={busy !== null}>
            Não, manter
          </Button>
        </div>
      )}

      {error && (
        <Notice tone="error">
          <span role="alert">{error}</span>
        </Notice>
      )}
    </form>
  );
}
