"use client";
// Microfone + feedback do registro por voz (spec §4.3). Sem modal bloqueante.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudOff, Loader2, Mic, Square, X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { formatBRL } from "@/lib/format";
import { StorageError } from "@/lib/idb";
import { reviewReasonText, type Sale, type VoiceOperation } from "@/types/api";
import { useSession } from "@/features/auth/SessionProvider";
import { enqueueRecording } from "@/features/offline/outbox";
import { itemStatusText } from "@/features/offline/PendingList";
import type { SyncEvent } from "@/features/offline/sync";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { ReviewDialog } from "@/features/sales/ReviewDialog";
import { useRecorder, type Recording, type RecorderError } from "./useRecorder";

type Feedback =
  | { kind: "saving"; id: string }
  | { kind: "processing"; id: string }
  | { kind: "waiting"; id: string; text: string }
  | { kind: "auth"; id: string }
  | { kind: "blocked"; id: string; text: string }
  | { kind: "save_failed"; text: string }
  | { kind: "accepted"; id: string; sale: Sale }
  | { kind: "review"; id: string; op: VoiceOperation }
  | { kind: "discarded"; id: string };

const RECORDER_ERRORS: Record<RecorderError, string> = {
  denied:
    "O microfone está bloqueado. Toque no cadeado ao lado do endereço (ou abra as configurações do navegador), em Permissões › Microfone escolha Permitir e tente de novo.",
  no_mic: "Nenhum microfone encontrado neste aparelho.",
  unsupported: "Este navegador não consegue gravar áudio. Use o Chrome (Android) ou o Safari (iPhone) atualizado.",
  insecure: "A gravação só funciona em conexão segura (https).",
  empty: "A gravação ficou vazia. Toque e fale o valor de novo.",
  failed: "Não foi possível gravar. Tente de novo.",
};

function seconds(ms: number) {
  const s = Math.floor(ms / 1000);
  return `0:${String(s).padStart(2, "0")}`;
}

export function VoiceRecorder() {
  const { ownerId, engine } = useSession();
  const announce = useAnnounce();
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [editing, setEditing] = useState<{ sale: Sale; undo: boolean } | null>(null);
  const [reviewing, setReviewing] = useState<VoiceOperation | null>(null);

  const onComplete = useCallback(
    async (r: Recording) => {
      if (!ownerId) return;
      setFeedback({ kind: "saving", id: r.operationId });
      try {
        // Persistir ANTES de enviar (spec §5.1.3).
        await enqueueRecording({
          operationId: r.operationId,
          ownerId,
          soldAt: r.soldAt,
          audio: r.blob,
          mimeType: r.mimeType,
        });
      } catch (e) {
        const text =
          e instanceof StorageError && e.code === "quota"
            ? "Sem espaço no aparelho: o áudio NÃO foi salvo. Libere espaço e grave de novo."
            : "Não foi possível salvar o áudio no aparelho. O áudio NÃO foi salvo; grave de novo.";
        setFeedback({ kind: "save_failed", text });
        announce(text, true);
        return;
      }
      if (typeof navigator !== "undefined" && navigator.onLine === false) {
        setFeedback({ kind: "waiting", id: r.operationId, text: "Áudio salvo. Aguardando conexão." });
        announce("Áudio salvo. Aguardando conexão.");
      } else {
        setFeedback((f) => (f && "id" in f && f.id === r.operationId && f.kind !== "saving" ? f : { kind: "processing", id: r.operationId }));
        announce("Processando venda…");
      }
    },
    [ownerId, announce],
  );

  const rec = useRecorder({ onComplete });

  // Resultados do envio chegam como EVENTOS, só enquanto esta tela está montada.
  // Não há estado global de "último resultado": voltar ao Início nunca recria um
  // recibo antigo (cada resultado é exibido e anunciado no máximo uma vez).
  const shown = useRef(new Set<string>());
  useEffect(() => {
    return engine.on((e: SyncEvent) => {
      if (e.type === "queued" && e.item.kind === "manual") {
        // Lançamento manual (D-18) salvo na fila: mesmo acompanhamento da voz.
        const id = e.item.operationId;
        const offline = typeof navigator !== "undefined" && navigator.onLine === false;
        setFeedback(
          offline ? { kind: "waiting", id, text: "Valor salvo. Aguardando conexão." } : { kind: "processing", id },
        );
        announce(offline ? "Valor salvo. Aguardando conexão." : "Registrando venda…");
      } else if (e.type === "sale_result") {
        if (shown.current.has(e.item.operationId)) return;
        shown.current.add(e.item.operationId);
        setFeedback({ kind: "accepted", id: e.item.operationId, sale: e.sale });
        announce(`Venda registrada: ${formatBRL(e.sale.amount_cents)}`);
      } else if (e.type === "result") {
        const op = e.operation;
        if (shown.current.has(op.operation_id)) return;
        shown.current.add(op.operation_id);
        setFeedback(
          op.status === "accepted" && op.sale
            ? { kind: "accepted", id: op.operation_id, sale: op.sale }
            : op.status === "needs_review"
              ? { kind: "review", id: op.operation_id, op }
              : { kind: "discarded", id: op.operation_id },
        );
        if (op.status === "accepted" && op.sale) announce(`Venda registrada: ${formatBRL(op.sale.amount_cents)}`);
        else if (op.status === "needs_review") announce("Precisa revisar o valor desta gravação.");
      } else if (e.type === "retry_wait" || e.type === "blocked") {
        setFeedback((f) => {
          if (!f || !("id" in f) || f.id !== e.item.operationId) return f;
          if (e.type === "blocked") return { kind: "blocked", id: f.id, text: itemStatusText(e.item) };
          const what = e.item.kind === "manual" ? "Valor" : "Áudio";
          const text =
            e.code === "network_error"
              ? `${what} salvo. Aguardando conexão.`
              : e.code === "transcription_unavailable" || e.code === "transcription_timeout" || e.code === "server_busy"
                ? "Não foi possível processar o áudio agora. O áudio está salvo e será enviado de novo automaticamente."
                : `${what} salvo. Nova tentativa em breve.`;
          return { kind: "waiting", id: f.id, text };
        });
      } else if (e.type === "auth_required") {
        setFeedback((f) => (f && "id" in f && (f.kind === "processing" || f.kind === "saving") ? { kind: "auth", id: f.id } : f));
      }
    });
  }, [engine, announce]);


  const recording = rec.status === "recording";
  const busyMic = rec.status === "requesting" || rec.status === "stopping";
  const progress = Math.min(1, rec.elapsedMs / rec.maxMs);

  return (
    <section aria-label="Registrar venda por voz" className="flex flex-col items-center py-3">
      <button
        type="button"
        onClick={rec.toggle}
        aria-label={recording ? "Parar gravação" : "Registrar venda"}
        data-testid="mic-button"
        data-status={rec.status}
        disabled={rec.status === "stopping"}
        className={`relative flex h-28 w-28 items-center justify-center rounded-full shadow-lg transition-colors focus-visible:outline-offset-4 ${
          recording ? "cc-pulse bg-danger text-on-lime" : "bg-lime text-on-lime hover:bg-lime-soft"
        }`}
      >
        {busyMic ? (
          <Loader2 aria-hidden className="h-10 w-10 animate-spin" />
        ) : recording ? (
          <Square aria-hidden className="h-9 w-9 fill-current" />
        ) : (
          <Mic aria-hidden className="h-11 w-11" />
        )}
      </button>

      {recording ? (
        <div className="mt-3 flex flex-col items-center gap-2" role="status">
          <p className="flex items-center gap-2 text-lg font-bold">
            <span aria-hidden className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-danger" />
            Gravando <span className="tabular">{seconds(rec.elapsedMs)}</span>
            <span className="tabular text-sm font-normal text-muted">/ {seconds(rec.maxMs)}</span>
          </p>
          <div className="h-1.5 w-48 overflow-hidden rounded-full bg-surface-2" aria-hidden>
            <div className="h-full bg-danger" style={{ width: `${progress * 100}%` }} />
          </div>
          <p className="text-sm text-muted">Toque de novo para parar</p>
          <Button variant="secondary" onClick={rec.cancel}>
            <X aria-hidden className="h-5 w-5" /> Cancelar
          </Button>
        </div>
      ) : (
        <div className="mt-3 text-center">
          <p className="text-lg font-bold">Registrar venda</p>
          <p className="text-sm text-muted">Toque e fale o valor</p>
        </div>
      )}

      {rec.error && (
        <Notice tone="error" className="mt-4 w-full">
          <p role="alert">{RECORDER_ERRORS[rec.error]}</p>
        </Notice>
      )}

      {feedback && !recording && (
        <div className="mt-4 w-full" data-testid="voice-feedback">
          <FeedbackCard
            feedback={feedback}
            onEdit={(sale) => setEditing({ sale, undo: false })}
            onUndo={(sale) => setEditing({ sale, undo: true })}
            onReview={(op) => setReviewing(op)}
            onDismiss={() => setFeedback(null)}
            onRetry={(id) => void engine.retryNow(id)}
          />
        </div>
      )}

      <SaleEditDialog
        sale={editing?.sale ?? null}
        startWithCancel={editing?.undo}
        onClose={() => setEditing(null)}
        onChanged={(s) =>
          setFeedback((f) => (f?.kind === "accepted" && f.sale.id === s.id ? { ...f, sale: s } : f))
        }
      />
      <ReviewDialog
        op={reviewing}
        onClose={() => setReviewing(null)}
        onDone={(op) =>
          setFeedback(
            op.status === "accepted" && op.sale
              ? { kind: "accepted", id: op.operation_id, sale: op.sale }
              : { kind: "discarded", id: op.operation_id },
          )
        }
      />
    </section>
  );
}

function FeedbackCard({
  feedback: f,
  onEdit,
  onUndo,
  onReview,
  onDismiss,
  onRetry,
}: {
  feedback: Feedback;
  onEdit: (s: Sale) => void;
  onUndo: (s: Sale) => void;
  onReview: (op: VoiceOperation) => void;
  onDismiss: () => void;
  onRetry: (id: string) => void;
}) {
  switch (f.kind) {
    case "saving":
    case "processing":
      return (
        <Notice tone="info">
          <p className="flex items-center gap-2 font-semibold">
            <Loader2 aria-hidden className="h-5 w-5 animate-spin text-lime" />
            {f.kind === "saving" ? "Salvando áudio…" : "Processando venda…"}
          </p>
          <p className="text-sm text-muted">Você já pode gravar a próxima venda.</p>
        </Notice>
      );
    case "waiting":
      return (
        <Notice tone="warn">
          <p className="flex items-center gap-2 font-semibold">
            <CloudOff aria-hidden className="h-5 w-5 shrink-0 text-warn" /> {f.text}
          </p>
          <p className="text-sm text-muted">O valor ainda não foi somado ao total.</p>
          <Button variant="secondary" className="mt-2" onClick={() => onRetry(f.id)}>
            Tentar novamente
          </Button>
        </Notice>
      );
    case "auth":
      return (
        <Notice tone="warn">
          <p className="font-semibold">Áudio salvo. Entre novamente para enviar.</p>
        </Notice>
      );
    case "blocked":
      return (
        <Notice tone="error">
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden className="h-5 w-5 shrink-0 text-danger" /> {f.text}
          </p>
          <p className="text-sm text-muted">Veja em Histórico › Gravações pendentes para tentar de novo ou descartar.</p>
        </Notice>
      );
    case "save_failed":
      return (
        <Notice tone="error">
          <p className="font-semibold">{f.text}</p>
        </Notice>
      );
    case "accepted":
      return <Receipt key={f.id} sale={f.sale} onEdit={onEdit} onUndo={onUndo} onDismiss={onDismiss} />;
    case "review":
      return (
        <Notice tone="warn">
          <p className="font-semibold">Precisa revisar: {reviewReasonText(f.op.reason)}</p>
          <p className="text-sm">Você disse: {f.op.transcription ? `“${f.op.transcription}”` : "(nada foi entendido)"}</p>
          <p className="text-sm text-muted">Nenhuma venda foi registrada ainda.</p>
          <div className="mt-3 flex flex-col gap-2">
            <Button size="lg" onClick={() => onReview(f.op)}>
              Revisar agora
            </Button>
            <Button variant="secondary" className="w-full" onClick={onDismiss}>
              Depois
            </Button>
          </div>
        </Notice>
      );
    case "discarded":
      return (
        <Notice tone="info">
          <p>Gravação descartada. Nenhuma venda registrada.</p>
          <Button size="lg" className="mt-3" onClick={onDismiss}>
            OK
          </Button>
        </Notice>
      );
  }
}

/**
 * Recibo da venda aceita: OK é a ação principal (cheio, verde-limão, largura
 * total); Editar e Desfazer são secundários, lado a lado, abaixo dele.
 */
function Receipt({
  sale,
  onEdit,
  onUndo,
  onDismiss,
}: {
  sale: Sale;
  onEdit: (s: Sale) => void;
  onUndo: (s: Sale) => void;
  onDismiss: () => void;
}) {
  const canceled = sale.status === "canceled";
  const okRef = useRef<HTMLButtonElement>(null);

  // Foco inicial no OK só se o foco estava "solto" (corpo da página ou o
  // microfone que acabou de ser usado): nunca rouba o foco de outro campo.
  useEffect(() => {
    const active = document.activeElement;
    const loose = !active || active === document.body || (active instanceof HTMLElement && active.dataset.testid === "mic-button");
    if (loose) okRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="rounded-card border border-lime/60 bg-surface p-4" data-testid="receipt">
      <p className="flex items-center gap-2 font-semibold text-lime">
        <CheckCircle2 aria-hidden className="h-5 w-5" />
        {canceled ? "Venda desfeita" : "Venda registrada:"}
      </p>
      <p className={`tabular mt-1 text-3xl font-bold ${canceled ? "text-muted line-through" : ""}`}>
        {formatBRL(sale.amount_cents)}
      </p>
      {sale.transcription && <p className="mt-1 text-sm text-muted">Você disse: “{sale.transcription}”</p>}
      <Button ref={okRef} size="lg" className="mt-3" onClick={onDismiss}>
        OK
      </Button>
      {!canceled && (
        <div className="mt-2 flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => onEdit(sale)}>
            Editar
          </Button>
          <Button variant="secondary" className="flex-1" onClick={() => onUndo(sale)}>
            Desfazer
          </Button>
        </div>
      )}
    </div>
  );
}
