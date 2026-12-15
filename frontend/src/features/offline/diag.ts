// Diagnóstico local da fila (TASK-048): etapas por operation_id guardadas no aparelho
// para entender um envio travado sem acesso ao celular. Registra SOMENTE metadados:
// etapa, horário, tentativa, status HTTP, código de erro e duração. Nunca áudio,
// transcrição, valores, cookies ou tokens. Falhas aqui nunca afetam a fila.
import { idbAdd, idbGetAll, withStore } from "@/lib/idb";

export type DiagStep =
  | "saved" // gravação salva na outbox
  | "upload_start" // envio iniciado
  | "response" // resposta do servidor (sucesso ou erro HTTP)
  | "timeout" // prazo do envio estourou (resultado desconhecido)
  | "network_error" // sem resposta (rede)
  | "abandoned" // execução do motor abandonada (pendurada/velha)
  | "recovered" // item em 'uploading' sem execução viva voltou para a fila
  | "discard_check" // consulta ao servidor antes de descartar
  | "discarded" // removido pelo vendedor
  | "storage_error"; // falha/prazo do IndexedDB

export type DiagEntry = {
  id?: number;
  at: number;
  operationId: string;
  step: DiagStep;
  attempt?: number;
  status?: number;
  code?: string;
  ms?: number;
  run?: number;
};

/** Máximo de etapas guardadas por operation_id e no total. */
export const DIAG_PER_OPERATION = 50;
export const DIAG_TOTAL = 500;

let chain: Promise<void> = Promise.resolve();

/** Registra uma etapa em segundo plano (serializado, nunca lança). */
export function logStep(e: Omit<DiagEntry, "at" | "id"> & { at?: number }): Promise<void> {
  const entry: DiagEntry = { at: Date.now(), ...e };
  chain = chain.then(() => write(entry)).catch(() => undefined);
  return chain;
}

async function write(entry: DiagEntry) {
  await idbAdd("diag", entry);
  await prune(entry.operationId);
}

async function prune(operationId: string) {
  await withStore<undefined>("diag", "readwrite", (s) => {
    const byOp = s.index("operationId").getAllKeys(operationId);
    byOp.onsuccess = () => {
      const keys = byOp.result as number[];
      for (const k of keys.slice(0, Math.max(0, keys.length - DIAG_PER_OPERATION))) s.delete(k);
    };
    const count = s.count();
    count.onsuccess = () => {
      const extra = count.result - DIAG_TOTAL;
      if (extra <= 0) return;
      const cur = s.openKeyCursor();
      let left = extra;
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c || left <= 0) return;
        s.delete(c.primaryKey);
        left--;
        c.continue();
      };
    };
  });
}

/** Etapas mais recentes primeiro. */
export async function listDiag(limit = 200): Promise<DiagEntry[]> {
  const all = await idbGetAll<DiagEntry>("diag");
  return all.sort((a, b) => b.at - a.at || (b.id ?? 0) - (a.id ?? 0)).slice(0, limit);
}

export function clearDiag(): Promise<void> {
  return withStore<undefined>("diag", "readwrite", (s) => void s.clear());
}

const STEP_TEXT: Record<DiagStep, string> = {
  saved: "salvo no aparelho",
  upload_start: "envio iniciado",
  response: "resposta",
  timeout: "sem resposta no prazo",
  network_error: "sem conexão",
  abandoned: "envio abandonado",
  recovered: "retomado",
  discard_check: "consulta antes de descartar",
  discarded: "descartado",
  storage_error: "erro no armazenamento",
};

export function describeStep(e: DiagEntry): string {
  const parts = [STEP_TEXT[e.step] ?? e.step];
  if (e.attempt) parts.push(`tentativa ${e.attempt}`);
  if (e.status !== undefined) parts.push(`HTTP ${e.status}`);
  if (e.code) parts.push(e.code);
  if (e.ms !== undefined) parts.push(`${(e.ms / 1000).toFixed(1)} s`);
  return parts.join(" · ");
}

/** Texto para copiar e colar no suporte. */
export function formatDiag(entries: DiagEntry[], header: Record<string, string> = {}): string {
  const lines = Object.entries(header).map(([k, v]) => `${k}: ${v}`);
  for (const e of entries) {
    lines.push(`${new Date(e.at).toISOString()} ${e.operationId.slice(0, 8)} ${describeStep(e)}${e.run ? ` (exec ${e.run})` : ""}`);
  }
  return lines.join("\n");
}
