"use client";
// Gravações locais ainda não processadas pelo servidor (outbox). Não entram nos totais.
import { useState } from "react";
import { CloudOff, RotateCw, Trash2 } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { useAnnounce } from "@/components/Announcer";
import { formatDateTime, formatTime } from "@/lib/format";
import { useSession } from "@/features/auth/SessionProvider";
import { actionErrorMessage } from "@/features/sales/messages";
import type { VoiceOutboxItem } from "./outbox";

const ERROR_TEXT: Record<string, string> = {
  network_error: "sem conexão",
  transcription_unavailable: "transcrição indisponível",
  transcription_timeout: "transcrição demorou demais",
  server_busy: "servidor ocupado",
  audio_invalid: "áudio ilegível",
  audio_empty: "áudio vazio",
  audio_too_long: "gravação longa demais",
  audio_too_large: "arquivo grande demais",
  unsupported_media_type: "formato de áudio não suportado",
  invalid_sold_at: "data da gravação inválida",
  operation_conflict: "gravação pertence a outra conta",
  refresh_invalid: "sessão expirada",
  unauthenticated: "sessão expirada",
};

export function itemStatusText(item: VoiceOutboxItem): string {
  const why = item.lastErrorCode ? ERROR_TEXT[item.lastErrorCode] ?? "falha temporária" : null;
  switch (item.state) {
    case "queued":
      return why ? `Aguardando envio (${why})` : "Aguardando envio";
    case "uploading":
      return "Enviando…";
    case "retry_wait":
      return `Nova tentativa em breve${why ? ` (${why})` : ""}`;
    case "blocked":
      return `Não foi possível processar${why ? `: ${why}` : ""}`;
  }
}

export function PendingList({ compact = false }: { compact?: boolean }) {
  const { outbox, engine, status } = useSession();
  const announce = useAnnounce();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (outbox.length === 0) return null;
  const items = compact ? outbox.slice(-3) : outbox;

  async function retry(id: string) {
    setBusy(id);
    setError(null);
    try {
      await engine.retryNow(id);
    } finally {
      setBusy(null);
    }
  }

  async function discard(id: string) {
    setBusy(id);
    setError(null);
    try {
      const r = await engine.discardLocal(id);
      setConfirming(null);
      announce(r.removed ? "Gravação descartada" : "Esta gravação já tinha sido processada pelo servidor");
    } catch (e) {
      setError(
        actionErrorMessage(e).startsWith("Sem internet")
          ? "Sem internet: não dá para confirmar se esta gravação já foi processada. Tente descartar conectado."
          : actionErrorMessage(e),
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby="pending-title" className="space-y-2" data-testid="pending-list">
      <h2 id="pending-title" className="flex items-center gap-2 font-bold">
        <CloudOff aria-hidden className="h-5 w-5 text-warn" />
        Gravações pendentes ({outbox.length})
      </h2>
      <p className="text-sm text-muted">
        Ainda não foram somadas aos totais.
        {status === "needs_login" ? " Entre novamente para enviar." : " Serão enviadas quando houver conexão."}
      </p>
      <ul className="divide-y divide-line/70 rounded-card border border-line/70 bg-surface">
        {items.map((item) => (
          <li key={item.operationId} className="space-y-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="tabular font-semibold">
                {compact ? formatTime(item.soldAt) : formatDateTime(item.soldAt)}
              </span>
              <span className="text-right text-sm text-muted">{itemStatusText(item)}</span>
            </div>
            {!compact && (
              <div className="flex flex-wrap gap-2">
                {confirming === item.operationId ? (
                  <>
                    <Button variant="danger" onClick={() => discard(item.operationId)} busy={busy === item.operationId}>
                      Sim, descartar áudio
                    </Button>
                    <Button variant="secondary" onClick={() => setConfirming(null)}>
                      Manter
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      onClick={() => retry(item.operationId)}
                      busy={busy === item.operationId}
                      disabled={status === "needs_login"}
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
