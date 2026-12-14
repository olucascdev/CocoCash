// Botões e blocos simples (alvos >= 44px).
import { Loader2 } from "lucide-react";

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  busy?: boolean;
};

const variants = {
  primary: "bg-lime text-on-lime hover:bg-lime-soft disabled:bg-surface-2 disabled:text-muted",
  secondary:
    "border border-line bg-surface-2 text-ink hover:border-lime disabled:text-muted disabled:hover:border-line",
  danger: "bg-danger-bg text-white hover:brightness-110 disabled:bg-surface-2 disabled:text-muted",
  ghost: "text-lime underline-offset-4 hover:underline disabled:text-muted",
};

export function Button({ variant = "primary", busy, className = "", children, disabled, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-card px-4 py-2 text-base font-semibold transition-colors ${variants[variant]} ${className}`}
    >
      {busy && <Loader2 aria-hidden className="h-5 w-5 animate-spin" />}
      {children}
    </button>
  );
}

export function Notice({
  tone = "info",
  children,
  className = "",
}: {
  tone?: "info" | "warn" | "error" | "success";
  children: React.ReactNode;
  className?: string;
}) {
  const tones = {
    info: "border-info",
    warn: "border-warn",
    error: "border-danger",
    success: "border-lime",
  };
  return (
    <div className={`rounded-card border border-l-4 border-line bg-surface px-4 py-3 text-base text-ink ${tones[tone]} ${className}`}>
      {children}
    </div>
  );
}

export function Card({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`rounded-card border border-line/70 bg-surface p-3 ${className}`}>{children}</div>;
}

export function Divider() {
  return <hr className="border-line/70" />;
}
