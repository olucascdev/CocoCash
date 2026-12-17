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
import type { SyncEvent } from "@/features/offline/sync";
import { SaleEditDialog } from "@/features/sales/SaleEditDialog";
import { ReviewDialog } from "@/features/sales/ReviewDialog";
import { useRecorder, type Recording, type RecorderError } from "./useRecorder";
import { reactToSyncEvent, type Feedback } from "./feedback";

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

/** `children`: a ação principal, na mesma linha do microfone. */
export function VoiceRecorder({ children }: { children?: React.ReactNode }) {
  const { ownerId, engine, blocked } = useSession();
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
      const online = typeof navigator === "undefined" || navigator.onLine !== false;
      const r = reactToSyncEvent(e, shown.current, online);
      if (!r) return;
      setFeedback(r.update);
      if (r.announce) announce(r.announce);
    });
  }, [engine, announce]);


  const recording = rec.status === "recording";
  const busyMic = rec.status === "requesting" || rec.status === "stopping";
  const progress = Math.min(1, rec.elapsedMs / rec.maxMs);

  return (
    <section aria-label="Registrar venda" className="flex flex-col items-center">
      <div className="flex w-full gap-3">
        {children}
        <button
          type="button"
          onClick={rec.toggle}
          aria-label={recording ? "Parar gravação" : "Falar valor"}
          data-testid="mic-button"
          data-status={rec.status}
          disabled={rec.status === "stopping" || (blocked && !recording)}
          className={`flex h-16 w-16 shrink-0 items-center justify-center rounded-card transition focus-visible:outline-offset-4 active:scale-[0.98] disabled:cursor-not-allowed disabled:border disabled:border-dashed disabled:border-line disabled:bg-surface disabled:text-outline disabled:active:scale-100 ${
            recording ? "cc-pulse bg-danger text-on-danger" : "border border-line bg-secondary-bg text-lime hover:border-lime"
          }`}
        >
          {busyMic ? (
            <Loader2 aria-hidden className="h-6 w-6 animate-spin" />
          ) : recording ? (
            <Square aria-hidden className="h-5 w-5 fill-current" />
          ) : (
            <Mic aria-hidden className="h-6 w-6" />
          )}
        </button>
      </div>

      {recording && (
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
          <p className="font-semibold">{f.manual ? "Valor salvo" : "Áudio salvo"}. Entre novamente para enviar.</p>
        </Notice>
      );
    case "blocked":
      return (
        <Notice tone="error">
          <p className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden className="h-5 w-5 shrink-0 text-danger" /> {f.text}
          </p>
          <p className="text-sm text-muted">Veja em Histórico › Envios pendentes para tentar de novo ou descartar.</p>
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
          <Button size="lg" className="mt-3" onClick={onDismiss} aria-label="Fechar aviso">
            Fechar
          </Button>
        </Notice>
      );
  }
}

/**
 * Recibo da venda aceita (voz ou manual): "Fechar" é a ação principal (cheio,
 * verde-limão, largura total) e só fecha o recibo — a venda já foi somada;
 * Editar e Desfazer são secundários, lado a lado, abaixo dele.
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

  // Foco inicial no Fechar só se o foco estava "solto" (corpo da página ou o
  // microfone que acabou de ser usado): nunca rouba o foco de outro campo.
  useEffect(() => {
    const active = document.activeElement;
    const loose = !active || active === document.body || (active instanceof HTMLElement && active.dataset.testid === "mic-button");
    if (loose) okRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div className="rounded-card border border-lime/60 bg-bg-2 p-4" data-testid="receipt">
      <p className="flex items-center gap-2 font-semibold text-lime">
        <CheckCircle2 aria-hidden className="h-5 w-5" />
        {canceled ? (
          "Venda desfeita"
        ) : (
          <>
            Venda registrada <span aria-hidden>✓</span>
          </>
        )}
      </p>
      <p className={`tabular mt-1 text-3xl font-bold ${canceled ? "text-muted line-through" : ""}`}>
        {formatBRL(sale.amount_cents)}
      </p>
      {!canceled && <p className="text-sm font-semibold text-ink">Já somada ao total de hoje</p>}
      {sale.debtor && <p className="text-sm font-semibold text-warn">Fiado · {sale.debtor.name}</p>}
      {sale.transcription && <p className="mt-1 text-sm text-muted">Você disse: “{sale.transcription}”</p>}
      <Button ref={okRef} size="lg" className="mt-3" onClick={onDismiss} aria-label="Fechar recibo" data-testid="receipt-close">
        Fechar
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
