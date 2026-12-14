import { ApiError } from "@/lib/api/client";
import { formatDateTime } from "@/lib/format";
import { Notice } from "./ui";

/** Aviso de dados desatualizados (cache local) ou de falha sem cache (AC-23). */
export function StaleNotice({
  cachedAt,
  error,
  hasData,
}: {
  cachedAt: string | null;
  error: ApiError | null;
  hasData: boolean;
}) {
  if (cachedAt) {
    return (
      <Notice tone="warn" className="mt-2 text-sm">
        <p data-testid="stale-notice">
          Atualizado às {formatDateTime(cachedAt)} (sem conexão). Gravações pendentes não estão incluídas.
        </p>
      </Notice>
    );
  }
  if (error && !hasData) {
    return (
      <Notice tone="error" className="mt-2 text-sm">
        {error.isNetwork ? "Sem conexão e sem dados salvos neste aparelho." : error.message || "Não foi possível carregar os dados."}
      </Notice>
    );
  }
  return null;
}
