// Ordem de eventos da fila × feedback do Início (revisão do Codex na TASK-050).
import { describe, expect, it } from "vitest";
import type { Sale, VoiceOperation } from "@/types/api";
import type { ManualItem, VoiceItem } from "@/features/offline/outbox";
import { reactToSyncEvent, type Feedback } from "./feedback";

const ID = "00000000-0000-4000-9000-000000000001";
const manual: ManualItem = {
  kind: "manual",
  operationId: ID,
  ownerId: "u",
  soldAt: "2026-12-14T16:10:00.000-03:00",
  amountCents: 1500,
  state: "queued",
  attempts: 0,
  createdAt: "2026-12-14T19:10:00.000Z",
};
const sale = (status: Sale["status"]): Sale => ({
  id: "s1",
  amount_cents: 1500,
  source: "manual",
  external_id: ID,
  status,
  sold_at: "2026-12-14T19:10:00.000Z",
  transcription: null,
  created_at: "2026-12-14T19:10:01.000Z",
  updated_at: "2026-12-14T19:10:01.000Z",
  canceled_at: status === "canceled" ? "2026-12-14T19:20:00.000Z" : null,
});

/** Aplica os eventos na ordem dada, como o VoiceRecorder (setFeedback(updater)). */
function play(events: Parameters<typeof reactToSyncEvent>[0][], online = true) {
  const shown = new Set<string>();
  let fb: Feedback | null = null;
  const announced: string[] = [];
  for (const e of events) {
    const r = reactToSyncEvent(e, shown, online);
    if (!r) continue;
    fb = r.update(fb);
    if (r.announce) announced.push(r.announce);
  }
  return { fb, announced };
}

describe("feedback do lançamento manual", () => {
  it("ordem normal: queued → sale_result mostra o recibo", () => {
    const { fb, announced } = play([
      { type: "queued", item: manual },
      { type: "sale_result", item: manual, sale: sale("completed") },
    ]);
    expect(fb).toMatchObject({ kind: "accepted", id: ID });
    expect(announced).toEqual(["Registrando venda…", "Venda registrada: R$ 15,00"]);
  });

  it("inversão: sale_result ANTES de queued não é sobrescrito por Processando/Aguardando", () => {
    for (const online of [true, false]) {
      const { fb, announced } = play(
        [
          { type: "sale_result", item: manual, sale: sale("completed") },
          { type: "queued", item: manual },
        ],
        online,
      );
      expect(fb).toMatchObject({ kind: "accepted", id: ID });
      expect(announced).toEqual(["Venda registrada: R$ 15,00"]); // queued tardio não anuncia
    }
  });

  it("queued tardio também não rebaixa estado final mesmo sem registro em shown", () => {
    const r = reactToSyncEvent({ type: "queued", item: manual }, new Set(), true)!;
    const accepted: Feedback = { kind: "accepted", id: ID, sale: sale("completed") };
    expect(r.update(accepted)).toBe(accepted);
    const other: Feedback = { kind: "accepted", id: "outro", sale: sale("completed") };
    expect(r.update(other)).toMatchObject({ kind: "processing", id: ID }); // outro item: novo acompanhamento
  });

  it("reenvio devolve venda CANCELADA: Receipt trata, anúncio não diz 'Venda registrada'", () => {
    const { fb, announced } = play([
      { type: "queued", item: manual },
      { type: "sale_result", item: manual, sale: sale("canceled") },
    ]);
    expect(fb).toMatchObject({ kind: "accepted", sale: { status: "canceled" } });
    expect(announced.at(-1)).toBe("Esta venda já tinha sido desfeita. Nada foi somado.");
    expect(announced.some((a) => a.startsWith("Venda registrada"))).toBe(false);
  });

  it("voz com venda já cancelada no reenvio: mesmo anúncio neutro", () => {
    const voice = { kind: "voice", operationId: "v1" } as VoiceItem;
    const op = { operation_id: "v1", status: "accepted", sale: sale("canceled") } as unknown as VoiceOperation;
    const { announced } = play([{ type: "result", item: voice, operation: op }]);
    expect(announced).toEqual(["Esta venda já tinha sido desfeita. Nada foi somado."]);
  });

  it("resultado repetido é exibido/anunciado uma vez; retry_wait tardio não apaga o recibo", () => {
    const { fb, announced } = play([
      { type: "queued", item: manual },
      { type: "sale_result", item: manual, sale: sale("completed") },
      { type: "sale_result", item: manual, sale: sale("completed") },
      { type: "retry_wait", item: manual, code: "timeout", nextAttemptAt: 0 },
    ]);
    expect(fb).toMatchObject({ kind: "accepted" });
    expect(announced.filter((a) => a.startsWith("Venda registrada"))).toHaveLength(1);
  });

  it("offline: queued mostra 'Valor salvo. Aguardando conexão.'", () => {
    const { fb } = play([{ type: "queued", item: manual }], false);
    expect(fb).toEqual({ kind: "waiting", id: ID, text: "Valor salvo. Aguardando conexão." });
  });
});

describe("textos da fila mista", () => {
  it("sessão expirada durante o envio do manual: feedback auth marca manual", () => {
    const { fb } = play([{ type: "queued", item: manual }, { type: "auth_required" }]);
    expect(fb).toEqual({ kind: "auth", id: ID, manual: true });
  });
});
