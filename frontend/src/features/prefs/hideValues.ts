"use client";
// Preferência de UI "ocultar valores" dos cartões de resumo do Início.
// Guardada no aparelho (localStorage): não é credencial nem dado de venda.
import { useCallback, useSyncExternalStore } from "react";

export const HIDE_VALUES_KEY = "cococash:hide-values";

const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null; // modo privado/bloqueado: cai no padrão (visível)
  }
}

export function readHideValues(): boolean {
  try {
    return storage()?.getItem(HIDE_VALUES_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeHideValues(hidden: boolean): void {
  try {
    const s = storage();
    if (hidden) s?.setItem(HIDE_VALUES_KEY, "1");
    else s?.removeItem(HIDE_VALUES_KEY);
  } catch {
    /* sem persistência: vale só nesta tela */
  }
  listeners.forEach((l) => l());
}

export function subscribeHideValues(cb: () => void): () => void {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === HIDE_VALUES_KEY) cb();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/**
 * [oculto, alternar]. No HTML estático/hidratação o estado é OCULTO, para o valor
 * real nunca "piscar" antes de a preferência ser lida; o padrão do aparelho é visível.
 */
export function useHideValues(): [boolean, () => void] {
  const hidden = useSyncExternalStore(subscribeHideValues, readHideValues, () => true);
  const toggle = useCallback(() => writeHideValues(!readHideValues()), []);
  return [hidden, toggle];
}
