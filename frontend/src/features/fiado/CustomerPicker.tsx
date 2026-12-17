"use client";
// Escolha de quem vai pagar depois: 3 recentes, lista completa ou busca.
// Funciona offline: um nome novo só é cadastrado quando a venda é salva.
import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, ChevronUp, Plus, Search } from "lucide-react";
import { formatBRL } from "@/lib/format";
import { newCustomerName, recentCustomers, searchCustomers, type Customer } from "./customers";

function Option({
  name,
  detail,
  selected,
  isNew,
  onSelect,
}: {
  name: string;
  detail: string;
  selected: boolean;
  isNew?: boolean;
  onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={`flex min-h-14 w-full items-center gap-3 rounded-control border px-3 py-1.5 text-left ${
          selected ? "border-lime bg-secondary-bg" : "border-line bg-bg-2 hover:border-outline"
        }`}
      >
        <span
          aria-hidden
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface-2 font-display text-lg font-bold text-lime"
        >
          {isNew ? <Plus className="h-5 w-5" /> : name.charAt(0).toUpperCase()}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{isNew ? `Cadastrar ${name}` : name}</span>
          <span className={`tabular block text-[15px] ${selected ? "text-ink" : "text-muted"}`}>{detail}</span>
        </span>
        <span
          aria-hidden
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 ${
            selected ? "border-lime bg-lime text-on-lime" : "border-outline"
          }`}
        >
          {selected && <Check className="h-4 w-4 stroke-[3]" />}
        </span>
      </button>
    </li>
  );
}

const balance = (c: Customer) =>
  c.balance_cents === null
    ? "Aguardando envio"
    : c.balance_cents > 0
      ? `Deve ${formatBRL(c.balance_cents)}`
      : "Não deve nada";

export function CustomerPicker({
  customers,
  selected,
  onSelect,
  disabled,
}: {
  customers: Customer[];
  /** Nome escolhido, exatamente como será enviado. */
  selected: string | null;
  onSelect: (name: string | null) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [all, setAll] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  const searching = !!text.trim();
  const recents = recentCustomers(customers);
  const fresh = searching ? newCustomerName(customers, text) : null;
  let shown = searching || all ? searchCustomers(customers, text) : recents;
  // O escolhido nunca fica escondido (ex.: "Ver menos" depois de escolher na lista completa).
  const chosen = customers.find((c) => c.name === selected);
  if (chosen && !shown.includes(chosen)) shown = [chosen, ...shown];

  useEffect(() => {
    listRef.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selected, all]);

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <label htmlFor={id} className="mb-2 block text-base font-medium">
        Quem vai pagar depois?
      </label>
      <div className="flex items-center gap-2 rounded-control border border-line bg-bg px-3 focus-within:border-lime">
        <Search aria-hidden className="h-5 w-5 shrink-0 text-muted" />
        <input
          id={id}
          type="text"
          autoComplete="off"
          enterKeyHint="search"
          maxLength={60}
          placeholder="Digite o nome do cliente"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onSelect(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault(); // Enter nunca salva
          }}
          data-testid="fiado-name"
          className="min-h-12 w-full min-w-0 bg-transparent text-base outline-none placeholder:text-muted focus-visible:outline-none!"
        />
      </div>

      {!searching && !all && shown.length > 0 && <p className="mt-3 text-sm text-muted">Clientes recentes</p>}
      {(shown.length > 0 || fresh) && (
        <ul
          ref={listRef}
          className="mt-2 max-h-[min(15rem,34dvh)] space-y-2 overflow-y-auto overscroll-contain"
          data-testid="customer-list"
        >
          {shown.map((c) => (
            <Option
              key={c.name}
              name={c.name}
              detail={balance(c)}
              selected={c.name === selected}
              onSelect={() => onSelect(c.name)}
            />
          ))}
          {fresh && (
            <Option name={fresh} detail="Cliente novo" isNew selected={fresh === selected} onSelect={() => onSelect(fresh)} />
          )}
        </ul>
      )}

      {!searching && customers.length > 0 && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll((v) => !v)}
          className="mx-auto mt-1 flex min-h-12 items-center gap-2 rounded-control px-3 text-base font-semibold text-lime"
        >
          {all ? "Ver menos" : "Ver todos os clientes"}
          {all ? <ChevronUp aria-hidden className="h-5 w-5" /> : <ChevronDown aria-hidden className="h-5 w-5" />}
        </button>
      )}
    </fieldset>
  );
}
