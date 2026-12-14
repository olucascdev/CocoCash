// Botões e blocos simples (alvos >= 44px).
import { Loader2 } from "lucide-react";

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  busy?: boolean;
};

const variants = {
  primary: "bg-coco-700 text-white hover:bg-coco-800 disabled:bg-gray-400",
  secondary: "border-2 border-coco-700 bg-white text-coco-800 hover:bg-coco-50 disabled:border-gray-300 disabled:text-gray-500",
  danger: "bg-red-700 text-white hover:bg-red-800 disabled:bg-gray-400",
  ghost: "text-coco-800 underline-offset-2 hover:underline disabled:text-gray-500",
};

export function Button({ variant = "primary", busy, className = "", children, disabled, ...rest }: BtnProps) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-base font-semibold ${variants[variant]} ${className}`}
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
    info: "border-sky-700 bg-sky-50 text-sky-950",
    warn: "border-amber-700 bg-amber-50 text-amber-950",
    error: "border-red-700 bg-red-50 text-red-950",
    success: "border-coco-700 bg-coco-50 text-coco-900",
  };
  return <div className={`rounded-xl border-l-4 px-4 py-3 text-base ${tones[tone]} ${className}`}>{children}</div>;
}
