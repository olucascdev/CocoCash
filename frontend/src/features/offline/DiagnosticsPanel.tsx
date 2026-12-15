"use client";
// Ajustes → Diagnóstico (TASK-048): últimas etapas da fila guardadas no aparelho, para
// o vendedor copiar e mandar ao suporte. Só metadados (sem áudio, texto ou valores).
import { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { useSession } from "@/features/auth/SessionProvider";
import { describeStep, formatDiag, listDiag, type DiagEntry } from "./diag";
import { itemStatusText } from "./PendingList";

export function DiagnosticsPanel() {
  const { outbox, engine, status } = useSession();
  const [entries, setEntries] = useState<DiagEntry[] | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEntries(await listDiag(100));
    } catch {
      setEntries([]);
      setMsg("Não foi possível ler o diagnóstico do aparelho.");
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, outbox]);

  const active = engine.activeOperationId();

  function text(): string {
    const header: Record<string, string> = {
      gerado: new Date().toISOString(),
      sessao: status,
      online: typeof navigator !== "undefined" ? String(navigator.onLine) : "?",
      pendentes: String(outbox.length),
      app: typeof navigator !== "undefined" ? navigator.userAgent : "?",
    };
    outbox.forEach((i) => {
      header[`fila ${i.operationId.slice(0, 8)}`] =
        `${i.state} · tentativas ${i.attempts} · ${itemStatusText(i, active === i.operationId)}`;
    });
    return formatDiag(entries ?? [], header);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text());
      setMsg("Diagnóstico copiado.");
    } catch {
      setMsg("Não foi possível copiar. Selecione o texto abaixo e copie manualmente.");
    }
  }

  return (
    <div className="space-y-2" data-testid="diagnostics">
      <p className="text-sm text-muted">
        Últimas etapas de envio das gravações neste aparelho. Não inclui áudio, texto nem valores.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={copy}>
          <Copy aria-hidden className="h-5 w-5" /> Copiar diagnóstico
        </Button>
        <Button variant="ghost" onClick={() => void load()}>
          <RefreshCw aria-hidden className="h-5 w-5" /> Atualizar
        </Button>
      </div>
      {msg && <Notice tone="info">{msg}</Notice>}
      {entries && entries.length === 0 && <p className="text-sm text-muted">Nenhuma etapa registrada.</p>}
      {entries && entries.length > 0 && (
        <ol className="max-h-64 overflow-auto rounded-card border border-line/70 bg-surface p-2 font-mono text-xs">
          {entries.map((e) => (
            <li key={e.id ?? `${e.at}-${e.step}`} className="py-0.5">
              <span className="text-muted">{new Date(e.at).toLocaleTimeString("pt-BR")}</span>{" "}
              <span>{e.operationId.slice(0, 8)}</span> {describeStep(e)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
