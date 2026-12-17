"use client";
// Revisão de gravação (spec §4.3, §8.2): confirmar/corrigir valor ou descartar. Somente online.
import { useState } from "react";
import { Dialog } from "@/components/Dialog";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { formatBRL, formatDateTime, parseBRLInput } from "@/lib/format";
import { reviewReasonText, type VoiceOperation } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { AmountField } from "./AmountField";
import { discardReview, resolveReview } from "./api";
import { actionErrorMessage } from "./messages";

export function ReviewDialog({
  op,
  onClose,
  onDone,
}: {
  op: VoiceOperation | null;
  onClose: () => void;
  onDone?: (op: VoiceOperation) => void;
}) {
  return (
    <Dialog open={!!op} onClose={onClose} title="Revisar gravação">
      {op && <ReviewForm key={op.operation_id} op={op} onClose={onClose} onDone={onDone} />}
    </Dialog>
  );
}

function ReviewForm({ op, onClose, onDone }: { op: VoiceOperation; onClose: () => void; onDone?: (op: VoiceOperation) => void }) {
  const { status, bumpData, blocked } = useSession();
  const announce = useAnnounce();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"resolve" | "discard" | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const offline = status === "offline";

  async function resolve(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseBRLInput(value);
    if (cents === null) {
      setInvalid("Digite o valor da venda, por exemplo 15,00.");
      return;
    }
    setInvalid(null);
    setBusy("resolve");
    setError(null);
    try {
      const res = await resolveReview(op.operation_id, cents);
      const amount = res.sale?.amount_cents ?? cents;
      announce(`Venda registrada: ${formatBRL(amount)}`);
      bumpData();
      onDone?.(res);
      onClose();
    } catch (err) {
      setError(actionErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function discard() {
    setBusy("discard");
    setError(null);
    try {
      const res = await discardReview(op.operation_id);
      announce("Gravação descartada");
      bumpData();
      onDone?.(res);
      onClose();
    } catch (err) {
      setError(actionErrorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <form onSubmit={resolve} className="space-y-4">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-base">
        <dt className="font-semibold text-muted">Gravada em</dt>
        <dd className="tabular">{formatDateTime(op.sold_at)}</dd>
        <dt className="font-semibold text-muted">Você disse</dt>
        <dd data-testid="review-transcription">{op.transcription ? `“${op.transcription}”` : "(nada foi entendido)"}</dd>
        <dt className="font-semibold text-muted">Motivo</dt>
        <dd>{reviewReasonText(op.reason)}</dd>
      </dl>
      {offline && <Notice tone="warn">Sem internet. A revisão só funciona conectado.</Notice>}
      {!confirmDiscard ? (
        <>
          <AmountField value={value} onChange={setValue} invalid={invalid} label="Qual foi o valor da venda?" />
          <Button type="submit" className="w-full" busy={busy === "resolve"} disabled={offline || blocked || busy !== null}>
            Registrar venda
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => setConfirmDiscard(true)} disabled={busy !== null}>
            Não foi venda — descartar
          </Button>
        </>
      ) : (
        <div className="space-y-3">
          <p className="text-lg font-semibold">Descartar esta gravação? Nenhuma venda será registrada.</p>
          <Button variant="danger" className="w-full" onClick={discard} busy={busy === "discard"} disabled={offline || busy !== null}>
            Sim, descartar
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => setConfirmDiscard(false)} disabled={busy !== null}>
            Voltar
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
