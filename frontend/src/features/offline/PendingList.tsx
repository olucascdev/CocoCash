"use client";
// Gravações locais ainda não processadas pelo servidor (outbox). Não entram nos totais.
import { useState } from "react";
import { CloudOff, RotateCw, Trash2 } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { formatBRL, formatDateTime, formatTime } from "@/lib/format";
import { categoryLabel } from "@/features/expenses/categories";
import { useSession } from "@/features/auth/SessionProvider";
import { actionErrorMessage } from "@/features/sales/messages";
import { isAmountItem, type VoiceOutboxItem } from "./outbox";

const ERROR_TEXT: Record<string, string> = {
  network_error: "sem conexão",
  timeout: "servidor não respondeu a tempo",
  upstream_timeout: "servidor não respondeu a tempo",
  unexpected_response: "resposta inesperada",
  transcription_unavailable: "transcrição indisponível",
  transcription_timeout: "transcrição demorou demais",
  server_busy: "servidor ocupado",
  audio_invalid: "áudio ilegível",
  audio_empty: "áudio vazio",
  audio_too_long: "gravação longa demais",
  audio_too_large: "arquivo grande demais",
  amount_exceeds_debt: "valor maior que a dívida",
  not_found: "nome não encontrado",
  invalid_date: "data fora do prazo",
  invalid_amount: "valor inválido",
  invalid_quantity: "quantidade inválida",
  unsupported_media_type: "formato de áudio não suportado",
  invalid_sold_at: "data da gravação inválida",
  operation_conflict: "gravação pertence a outra conta",
  refresh_invalid: "sessão expirada",
  unauthenticated: "sessão expirada",
  account_blocked: "conta bloqueada",
};

/**
 * `sendingNow`: há uma execução viva enviando este item. Sem ela, um item gravado como
 * 'uploading' é órfão (app reaberto/execução abandonada) e aparece como aguardando.
 */
export function itemStatusText(item: VoiceOutboxItem, sendingNow = item.state === "uploading"): string {
  const why = item.lastErrorCode ? ERROR_TEXT[item.lastErrorCode] ?? "falha temporária" : null;
  switch (item.state) {
    case "queued":
      return why ? `Aguardando envio (${why})` : "Aguardando envio";
    case "uploading":
      return sendingNow ? "Enviando…" : "Aguardando envio";
    case "retry_wait":
      return `Nova tentativa em breve${why ? ` (${why})` : ""}`;
    case "blocked":
      return `Não foi possível processar${why ? `: ${why}` : ""}`;
  }
}

export function PendingList({ compact = false }: { compact?: boolean }) {
  const { outbox, engine, status, blocked } = useSession();
  const announce = useAnnounce();
  // confirming: 1º passo do descarte; unverified: servidor não pôde ser consultado.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [unverified, setUnverified] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (outbox.length === 0) return null;
  const items = compact ? outbox.slice(-3) : outbox;
  const active = engine.activeOperationId();

  function cancelDiscard() {
    setConfirming(null);
    setUnverified(null);
  }

  async function retry(id: string) {
    setBusy(id);
    setError(null);
    try {
      // Resolve assim que o item volta para a fila; o envio segue em segundo plano.
      await engine.retryNow(id);
    } catch {
      setError("Não foi possível acessar as gravações do aparelho. Tente de novo.");
    } finally {
      setBusy(null);
    }
  }

  async function discard(id: string, force = false) {
    setBusy(id);
    setError(null);
    try {
      // Sempre termina: consulta com prazo (15 s) e IndexedDB com prazo (10 s).
      const r = await engine.discardLocal(id, { force });
      if (!r.removed && "needsConfirmation" in r) {
        setUnverified(id);
        return;
      }
      cancelDiscard();
      announce(r.removed ? "Pendência descartada" : "Esta pendência já tinha sido processada pelo servidor");
    } catch (e) {
      setError(actionErrorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="pending-title" className="space-y-2" data-testid="pending-list">
      <h2 id="pending-title" className="flex items-center gap-2 font-bold">
        <CloudOff aria-hidden className="h-5 w-5 text-warn" />
        Envios pendentes ({outbox.length})
      </h2>
      <p className="text-sm text-muted">
        Ainda não foram somadas aos totais.
        {blocked
          ? " Serão enviadas quando a conta for liberada."
          : status === "needs_login"
            ? " Entre novamente para enviar."
            : " Serão enviadas quando houver conexão."}
      </p>
      <ul className="divide-y divide-line rounded-card border border-line bg-surface">
        {items.map((item) => (
          <li key={item.operationId} className="space-y-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="tabular font-semibold">
                {compact ? formatTime(item.soldAt) : formatDateTime(item.soldAt)}
                {isAmountItem(item) && (
                  <span className="ml-2 font-normal text-muted" data-testid="pending-manual">
                    {item.kind === "expense"
                      ? `Despesa · ${categoryLabel(item.expense.category)}`
                      : item.kind === "receipt"
                      ? `Recebido de ${item.debtorName}`
                      : item.debtorName
                        ? `Fiado · ${item.debtorName}`
                        : "Manual"}{" "}
                    · {formatBRL(item.amountCents)}
                  </span>
                )}
              </span>
              <span className="text-right text-sm text-muted" data-testid="pending-status">
                {itemStatusText(item, active === item.operationId)}
              </span>
            </div>
            {!compact && (
              <div className="flex flex-wrap gap-2">
                {unverified === item.operationId ? (
                  <div className="w-full space-y-2" role="alertdialog" aria-label="Confirmar descarte sem verificação">
                    <Notice tone="warn">
                      {item.kind === "expense"
                        ? "Não foi possível confirmar se esta despesa já foi registrada. Descartar deste aparelho mesmo assim?"
                        : item.kind === "receipt"
                        ? "Não foi possível confirmar se este recebimento já foi registrado. Descartar deste aparelho mesmo assim?"
                        : item.kind === "manual"
                        ? "Não foi possível confirmar se este valor já virou venda. Se já virou, ela vai aparecer no Histórico. Descartar este lançamento do aparelho mesmo assim?"
                        : "Não foi possível confirmar se esta gravação já virou venda. Se já virou, ela vai aparecer no Histórico. Descartar o áudio deste aparelho mesmo assim?"}
                    </Notice>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="danger"
                        onClick={() => discard(item.operationId, true)}
                        busy={busy === item.operationId}
                      >
                        Descartar mesmo assim
                      </Button>
                      <Button variant="secondary" onClick={cancelDiscard}>
                        Manter
                      </Button>
                    </div>
                  </div>
                ) : confirming === item.operationId ? (
                  <>
                    <Button variant="danger" onClick={() => discard(item.operationId)} busy={busy === item.operationId}>
                      {isAmountItem(item) ? "Sim, descartar lançamento" : "Sim, descartar áudio"}
                    </Button>
                    <Button variant="secondary" onClick={cancelDiscard}>
                      Manter
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => retry(item.operationId)}
                      busy={busy === item.operationId}
                      disabled={status === "needs_login" || blocked}
                    >
                      <RotateCw aria-hidden className="h-5 w-5" /> Tentar novamente
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(item.operationId)}>
                      <Trash2 aria-hidden className="h-5 w-5" /> Descartar
                    </Button>
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {error && <Notice tone="error">{error}</Notice>}
    </section>
  );
}
