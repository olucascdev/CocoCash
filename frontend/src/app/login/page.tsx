"use client";
// Login (spec §4.1). Primeiro acesso exige internet; sem cadastro público.
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { Logo } from "@/components/Logo";
import { ApiError } from "@/lib/api/client";
import { useSession } from "@/features/auth/SessionProvider";
import { countOutboxOtherOwners } from "@/features/offline/outbox";

function loginErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.isNetwork) return "Sem internet. O primeiro acesso precisa de conexão.";
    if (e.code === "invalid_credentials") return "E-mail, telefone ou senha incorretos.";
    if (e.code === "too_many_attempts") {
      const min = e.retryAfter ? Math.max(1, Math.ceil(e.retryAfter / 60)) : null;
      return `Muitas tentativas. Aguarde${min ? ` ${min} min` : " um pouco"} e tente de novo.`;
    }
    if (e.code === "invalid_request") return "Preencha e-mail ou telefone e a senha.";
    return e.message || "Não foi possível entrar agora.";
  }
  return "Não foi possível entrar agora.";
}

export default function LoginPage() {
  const { status, user, login } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [otherPending, setOtherPending] = useState(0);
  const [emailTouched, setEmailTouched] = useState(false);

  // Sessão válida (ou offline com perfil): vai direto para o app.
  useEffect(() => {
    if (busy || otherPending > 0) return; // aguardando aviso de pendências de outra conta
    if (status === "authenticated" || status === "offline") router.replace("/");
  }, [status, router, busy, otherPending]);

  // Sessão expirada: sugere a MESMA conta para não deixar pendências órfãs.
  const expected = status === "needs_login" ? user : null;
  const emailValue = !emailTouched && expected ? expected.email : email;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const me = await login(emailValue.trim(), password);
      const others = await countOutboxOtherOwners(me.id).catch(() => 0);
      if (others > 0) {
        setOtherPending(others);
        return; // mostra aviso antes de seguir
      }
      router.replace("/");
    } catch (err) {
      setError(loginErrorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="flex flex-1 items-center justify-center" role="status">
        <Loader2 aria-hidden className="h-8 w-8 animate-spin text-lime" />
        <span className="sr-only">Carregando…</span>
      </div>
    );
  }

  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center px-5 py-10">
      <h1 className="mb-1 flex items-center gap-3 text-[2rem] font-bold text-lime">
        <Logo className="h-11 w-11" /> CocoCash
      </h1>
      <p className="mb-8 text-sm text-muted">Registre suas vendas falando o valor.</p>

      {otherPending > 0 ? (
        <div className="space-y-4">
          <Notice tone="warn">
            Este aparelho tem {otherPending === 1 ? "1 envio pendente" : `${otherPending} envios pendentes`} de outra
            conta. Eles não serão enviados por esta conta e continuam guardados para quem os registrou.
          </Notice>
          <Button size="lg" onClick={() => router.replace("/")}>
            Continuar
          </Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          {expected && (
            <Notice tone="warn">
              Sua sessão expirou. Entre com <strong>{expected.email}</strong> para mandar o que ficou pendente.
            </Notice>
          )}
          <div>
            <label htmlFor="email" className="mb-1 block text-sm text-muted">
              E-mail ou telefone
            </label>
            <input
              id="email"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              required
              value={emailValue}
              onChange={(e) => {
                setEmailTouched(true);
                setEmail(e.target.value);
              }}
              className="min-h-12 w-full rounded-control border border-line bg-bg-2 px-3 text-base text-ink focus:border-lime focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="password" className="mb-1 block text-sm text-muted">
              Senha
            </label>
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="min-h-12 w-full rounded-control border border-line bg-bg-2 px-3 text-base text-ink focus:border-lime focus:outline-none"
            />
          </div>
          <Button type="submit" size="lg" busy={busy} disabled={!emailValue || !password}>
            Entrar
          </Button>
          {error && (
            <Notice tone="error">
              <span role="alert">{error}</span>
            </Notice>
          )}
        </form>
      )}
    </main>
  );
}
