"use client";
// Lançamento manual (D-18): folha inferior com entrada "de maquininha" — os
// dígitos entram pelos centavos (1 → R$ 0,01; 1500 → R$ 15,00). Só centavos
// inteiros, nunca float. Componente puro: quem envia é o onSubmit do chamador.
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { MAX_SALE_CENTS, formatBRL } from "@/lib/format";

/** Mais dígitos que isso não cabem em nada útil (R$ 9.999.999,99). */
export const MAX_DIGITS = 9;

/**
 * Converte o texto atual do campo (ex.: "R$ 15,001" depois de digitar "1", ou
 * "R$ 15,0" depois de apagar) no novo valor em centavos. Ignora tudo que não é
 * dígito. Retorna null se a entrada passou do número máximo de dígitos (a
 * digitação é recusada e o valor anterior fica).
 */
export function centsFromTyped(text: string): number | null {
  const digits = text.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length > MAX_DIGITS) return null;
  return digits ? Number(digits) : 0;
}

/** Mensagem de validação para um valor em centavos; null quando válido. */
export function manualAmountError(cents: number): string | null {
  if (cents <= 0) return "Digite um valor maior que R$ 0,00.";
  if (cents > MAX_SALE_CENTS) return `O valor máximo de uma venda é ${formatBRL(MAX_SALE_CENTS)}.`;
  return null;
}

export function ManualEntry({
  open,
  onClose,
  onSubmit,
  names = [],
}: {
  open: boolean;
  onClose(): void;
  /** Com `debtorName` a venda é fiado. */
  onSubmit(amountCents: number, debtorName?: string): Promise<void>;
  /** Nomes já usados no fiado. */
  names?: string[];
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      inputRef.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);

  function requestClose() {
    // Durante o envio não fecha: o resultado (ok/erro) precisa aparecer aqui.
    if (busyRef.current) return;
    onClose();
  }

  function setBusyBoth(v: boolean) {
    busyRef.current = v;
    setBusy(v);
  }

  return (
    <dialog
      ref={ref}
      onClose={() => {
        if (open) onClose();
      }}
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onClick={(e) => {
        // Clique no fundo (fora da folha) fecha.
        if (e.target === e.currentTarget) requestClose();
      }}
      aria-labelledby="manual-entry-title"
      data-testid="manual-entry"
      className="mx-auto mt-auto mb-0 w-full max-w-md rounded-t-xl border border-b-0 border-line bg-surface p-0 text-ink shadow-2xl"
    >
      {open && (
        <ManualEntryForm
          inputRef={inputRef}
          busy={busy}
          setBusy={setBusyBoth}
          onCancel={requestClose}
          onSubmit={onSubmit}
          names={names}
          onDone={onClose}
        />
      )}
    </dialog>
  );
}

function ManualEntryForm({
  inputRef,
  busy,
  setBusy,
  onCancel,
  onSubmit,
  onDone,
  names,
}: {
  names: string[];
  inputRef: React.RefObject<HTMLInputElement | null>;
  busy: boolean;
  setBusy: (v: boolean) => void;
  onCancel: () => void;
  onSubmit: (amountCents: number, debtorName?: string) => Promise<void>;
  onDone: () => void;
}) {
  const id = useId();
  const [cents, setCents] = useState(0);
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invalid = manualAmountError(cents);
  const [fiado, setFiado] = useState(false);
  const [name, setName] = useState("");
  const typed = name.trim().toLowerCase();
  const suggestions = names.filter((n) => n.toLowerCase().includes(typed) && n !== name).slice(0, 6);
  const display = formatBRL(cents);

  // O cursor fica sempre no fim: dígitos entram pela direita, backspace apaga a direita.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (el && document.activeElement === el) el.setSelectionRange(el.value.length, el.value.length);
  }, [display, inputRef]);

  function caretToEnd(e: React.SyntheticEvent<HTMLInputElement>) {
    const el = e.currentTarget;
    el.setSelectionRange(el.value.length, el.value.length);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (invalid || busy || (fiado && !name.trim())) return;
    setBusy(true);
    setError(null);
    try {
      await (fiado ? onSubmit(cents, name.trim().replace(/\s+/g, " ")) : onSubmit(cents));
      setBusy(false);
      onDone();
    } catch (err) {
      setBusy(false);
      const msg = err instanceof Error && err.message ? err.message : "tente de novo.";
      setError(`Não foi possível registrar: ${msg}`);
    }
  }

  // Zero só vira "erro" depois que a pessoa mexeu no campo; antes é só dica.
  const showInvalid = invalid && (touched || cents > 0);
  const hintId = `${id}-hint`;

  return (
    <form onSubmit={submit} className="p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
      <div className="mb-4 flex items-start justify-between gap-3">
        <h2 id="manual-entry-title" className="text-xl font-bold">
          {fiado ? `Fiado de ${display}` : "Digitar valor da venda"}
        </h2>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="-m-2 flex h-12 w-12 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-ink"
          aria-label="Fechar"
        >
          <X aria-hidden className="h-6 w-6" />
        </button>
      </div>

      {!fiado ? (
        <>
      <label htmlFor={id} className="sr-only">
        Valor da venda em reais
      </label>
      <input
        id={id}
        ref={inputRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        enterKeyHint="done"
        value={display}
        readOnly={busy}
        onChange={(e) => {
          const next = centsFromTyped(e.target.value);
          if (next === null) return;
          setCents(next);
          setTouched(true);
          setError(null);
        }}
        onFocus={caretToEnd}
        onClick={caretToEnd}
        aria-invalid={showInvalid ? true : undefined}
        aria-describedby={hintId}
        data-testid="manual-amount"
        className="tabular block min-h-20 w-full rounded-card border border-line bg-bg px-4 text-center text-4xl font-bold caret-lime outline-none focus:border-lime"
      />
      <p
        id={hintId}
        role={showInvalid && cents > MAX_SALE_CENTS ? "alert" : undefined}
        className={`mt-2 min-h-6 text-center text-base ${showInvalid ? "text-danger" : "text-muted"}`}
      >
        {showInvalid ? invalid : "Digite só os números: 1500 vira R$ 15,00."}
      </p>
        </>
      ) : (
        <div>
          <label htmlFor={`${id}-name`} className="mb-1 block text-sm text-muted">
            Nome de quem vai pagar depois
          </label>
          <input
            id={`${id}-name`}
            autoFocus
            autoComplete="off"
            maxLength={60}
            value={name}
            readOnly={busy}
            onChange={(e) => setName(e.target.value)}
            data-testid="fiado-name"
            className="min-h-12 w-full rounded-control border border-line bg-bg px-3 text-lg outline-none focus:border-lime"
          />
          <div className="mt-2 flex flex-wrap gap-2" data-testid="fiado-suggestions">
            {suggestions.map((n) => (
              <Button key={n} variant="secondary" onClick={() => setName(n)}>
                {n}
              </Button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <Notice tone="error" className="mt-2">
          <p role="alert">{error}</p>
        </Notice>
      )}

      <div className="mt-4 flex flex-col gap-2">
        <Button type="submit" size="lg" busy={busy} disabled={!!invalid || (fiado && !name.trim())} data-testid="manual-submit">
          {busy ? "Registrando…" : fiado ? "Salvar fiado" : `Recebido ${display}`}
        </Button>
        {!fiado && (
          <Button variant="secondary" className="w-full" onClick={() => setFiado(true)} disabled={busy || !!invalid} data-testid="manual-fiado">
            Fiado
          </Button>
        )}
        <Button variant="ghost" className="w-full" onClick={fiado ? () => setFiado(false) : onCancel} disabled={busy}>
          {fiado ? "Voltar" : "Cancelar"}
        </Button>
      </div>
    </form>
  );
}
