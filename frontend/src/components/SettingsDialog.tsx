"use client";
// Ajustes mínimos: conta, armazenamento, instalação e Sair (spec §4.1, §4.2).
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Activity, LogOut } from "lucide-react";
import { Dialog } from "./Dialog";
import { Button, Notice } from "./ui";
import { InstallHint } from "./InstallHint";
import { useSession } from "@/features/auth/SessionProvider";
import { ApiError } from "@/lib/api/client";
import { DiagnosticsPanel } from "@/features/offline/DiagnosticsPanel";

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, outbox, logout, engine, status, storagePersisted } = useSession();
  const router = useRouter();
  const [step, setStep] = useState<"idle" | "confirm_pending">("idle");
  const [busy, setBusy] = useState<"sync" | "logout" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showDiag, setShowDiag] = useState(false);
  const pending = outbox.length;

  function close() {
    setStep("idle");
    setError(null);
    setShowDiag(false);
    onClose();
  }

  async function doLogout() {
    setBusy("logout");
    setError(null);
    try {
      await logout();
      close();
      router.replace("/login");
    } catch (e) {
      setError(
        e instanceof ApiError && e.isNetwork
          ? "Sem internet. Conecte-se para sair com segurança."
          : "Não foi possível sair agora. Tente novamente.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function syncNow() {
    setBusy("sync");
    setError(null);
    try {
      for (const it of outbox) await engine.retryNow(it.operationId);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Dialog open={open} onClose={close} title="Ajustes">
      <div className="space-y-4">
        {user && (
          <div className="text-base">
            <p className="font-semibold">{user.name || user.email}</p>
            <p className="text-muted">{user.email}</p>
          </div>
        )}
        {storagePersisted === false && (
          <p className="text-sm text-muted">
            O navegador pode apagar gravações pendentes se faltar espaço. Envie-as assim que tiver internet.
          </p>
        )}
        <InstallHint />

        <Button
          variant="ghost"
          className="w-full"
          aria-expanded={showDiag}
          onClick={() => setShowDiag((v) => !v)}
        >
          <Activity aria-hidden className="h-5 w-5" /> Diagnóstico
        </Button>
        {showDiag && <DiagnosticsPanel />}

        {step === "idle" && (
          <Button
            variant="secondary"
            className="w-full"
            onClick={() => (pending > 0 ? setStep("confirm_pending") : doLogout())}
            busy={busy === "logout"}
          >
            <LogOut aria-hidden className="h-5 w-5" /> Sair
          </Button>
        )}

        {step === "confirm_pending" && (
          <div className="space-y-3">
            <Notice tone="warn">
              Você tem {pending === 1 ? "1 gravação que ainda não foi enviada" : `${pending} gravações que ainda não foram enviadas`}.
              Se sair agora, elas ficam guardadas neste aparelho e só serão enviadas quando você entrar de novo com esta mesma conta.
            </Notice>
            <Button className="w-full" onClick={syncNow} busy={busy === "sync"} disabled={status === "needs_login"}>
              Enviar pendências agora
            </Button>
            <Button variant="danger" className="w-full" onClick={doLogout} busy={busy === "logout"}>
              Sair mesmo assim
            </Button>
            <Button variant="secondary" className="w-full" onClick={() => setStep("idle")}>
              Voltar
            </Button>
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
