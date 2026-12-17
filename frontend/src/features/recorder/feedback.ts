// Decisão do feedback do Início a partir dos eventos da fila (voz e manual, D-18).
// Função pura para teste determinístico de ordem de eventos: `queued` pode chegar
// DEPOIS do resultado (o envio é disparado assim que a outbox muda, antes de a tela
// anunciar o item) e nunca pode apagar um recibo já mostrado.
import { formatBRL } from "@/lib/format";
import type { Sale, VoiceOperation } from "@/types/api";
import { itemStatusText } from "@/features/offline/PendingList";
import type { SyncEvent } from "@/features/offline/sync";

export type Feedback =
  | { kind: "saving"; id: string }
  /** `manual`: lançamento digitado (D-18) — textos dizem "Valor", não "Áudio". */
  | { kind: "processing"; id: string; manual?: boolean }
  | { kind: "waiting"; id: string; text: string }
  | { kind: "auth"; id: string; manual?: boolean }
  | { kind: "blocked"; id: string; text: string }
  | { kind: "save_failed"; text: string }
  /** Venda devolvida pelo servidor; o Receipt já trata `sale.status === "canceled"`. */
  | { kind: "accepted"; id: string; sale: Sale }
  | { kind: "review"; id: string; op: VoiceOperation }
  | { kind: "discarded"; id: string };

export type Reaction = {
  update: (prev: Feedback | null) => Feedback | null;
  announce?: string;
};

/**
 * Resultado de venda (voz aceita ou manual). Reenvio pode devolver a venda já
 * CANCELADA (estado atual do servidor): o Receipt mostra "Venda desfeita" sem ações,
 * e o anúncio não pode dizer "Venda registrada".
 */
function saleFeedback(id: string, sale: Sale): Reaction {
  return {
    update: () => ({ kind: "accepted", id, sale }),
    announce:
      sale.status === "canceled"
        ? "Esta venda já tinha sido desfeita. Nada foi somado."
        : `Venda registrada: ${formatBRL(sale.amount_cents)}`,
  };
}

/**
 * Reação a um evento da fila. `shown` guarda os UUIDs cujo resultado já foi exibido
 * nesta tela (cada resultado aparece e é anunciado no máximo uma vez).
 */
export function reactToSyncEvent(e: SyncEvent, shown: Set<string>, online: boolean): Reaction | null {
  switch (e.type) {
    case "queued": {
      if (e.item.kind !== "manual") return null; // a voz já tem o seu "Salvando áudio…"
      const id = e.item.operationId;
      if (shown.has(id)) return null; // resultado chegou antes: mantém o recibo
      const next: Feedback = online
        ? { kind: "processing", id, manual: true }
        : { kind: "waiting", id, text: "Valor salvo. Aguardando conexão." };
      return {
        // mesmo sem `shown`, nunca rebaixa um estado final do mesmo item
        update: (prev) =>
          prev && "id" in prev && prev.id === id && !["saving", "processing", "waiting"].includes(prev.kind) ? prev : next,
        announce: online ? "Registrando venda…" : "Valor salvo. Aguardando conexão.",
      };
    }
    case "sale_result": {
      const id = e.item.operationId;
      if (shown.has(id)) return null;
      shown.add(id);
      return saleFeedback(id, e.sale);
    }
    case "result": {
      const op = e.operation;
      if (shown.has(op.operation_id)) return null;
      shown.add(op.operation_id);
      if (op.status === "accepted" && op.sale) return saleFeedback(op.operation_id, op.sale);
      if (op.status === "needs_review")
        return { update: () => ({ kind: "review", id: op.operation_id, op }), announce: "Precisa revisar o valor desta gravação." };
      return { update: () => ({ kind: "discarded", id: op.operation_id }) };
    }
    case "retry_wait":
    case "blocked":
      return {
        update: (f) => {
          if (!f || !("id" in f) || f.id !== e.item.operationId) return f;
          if (f.kind !== "saving" && f.kind !== "processing" && f.kind !== "waiting" && f.kind !== "blocked") return f;
          if (e.type === "blocked") return { kind: "blocked", id: f.id, text: itemStatusText(e.item) };
          const what = e.item.kind === "manual" ? "Valor" : "Áudio";
          const text =
            e.code === "network_error"
              ? `${what} salvo. Aguardando conexão.`
              : e.code === "transcription_unavailable" || e.code === "transcription_timeout" || e.code === "server_busy"
                ? "Não foi possível processar o áudio agora. O áudio está salvo e será enviado de novo automaticamente."
                : `${what} salvo. Nova tentativa em breve.`;
          return { kind: "waiting", id: f.id, text };
        },
      };
    case "account_blocked":
      return {
        update: (f) =>
          f && "id" in f && f.id === e.item.operationId
            ? {
                kind: "waiting",
                id: f.id,
                text: `${e.item.kind === "manual" ? "Valor" : "Áudio"} salvo. Será enviado quando a conta for liberada.`,
              }
            : f,
      };
    case "auth_required":
      return {
        update: (f) => (f && "id" in f && (f.kind === "processing" || f.kind === "saving")
            ? { kind: "auth", id: f.id, manual: f.kind === "processing" && f.manual }
            : f),
      };
    default:
      return null;
  }
}
