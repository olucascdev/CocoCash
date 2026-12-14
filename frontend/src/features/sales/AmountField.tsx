"use client";
import { useId } from "react";

export function AmountField({
  value,
  onChange,
  label = "Valor da venda",
  invalid,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
  invalid?: string | null;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-base font-semibold">
        {label}
      </label>
      <div className="flex items-center rounded-xl border-2 border-gray-500 focus-within:border-coco-700">
        <span className="pl-3 text-xl font-semibold text-gray-700" aria-hidden>
          R$
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${id}-err` : undefined}
          placeholder="0,00"
          className="tabular min-h-12 w-full rounded-xl bg-transparent px-2 text-2xl font-bold outline-none"
        />
      </div>
      {invalid && (
        <p id={`${id}-err`} className="mt-1 text-base text-red-800">
          {invalid}
        </p>
      )}
    </div>
  );
}
