import { ApiError } from "@/lib/api/client";

/** Mensagem amigável para falhas de ações online (editar/cancelar/revisar). */
export function actionErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.isNetwork) return "Sem internet. Editar, desfazer e revisar só funcionam conectado.";
    switch (e.code) {
      case "account_blocked":
        return "Conta bloqueada. Fale com o suporte para liberar.";
      case "sale_canceled":
        return "Esta venda já foi cancelada e não pode ser editada.";
      case "invalid_amount":
        return "Valor inválido. Use um valor entre R$ 0,01 e R$ 10.000,00.";
      case "operation_discarded":
        return "Esta gravação já foi descartada.";
      case "operation_already_accepted":
        return "Esta gravação já virou venda. Para remover, cancele a venda no histórico.";
      case "not_found":
        return "Registro não encontrado.";
      case "refresh_invalid":
      case "unauthenticated":
        return "Sua sessão expirou. Entre novamente.";
    }
    return e.message || "Não foi possível concluir agora. Tente novamente.";
  }
  return "Não foi possível concluir agora. Tente novamente.";
}
