"use client";
// Dica simples de instalação (spec §10.1): não depende de beforeinstallprompt.
import { useSyncExternalStore } from "react";

function detect(): "installed" | "ios" | "android" | "other" {
  if (typeof window === "undefined") return "other";
  const standalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  if (standalone) return "installed";
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}

const noop = () => () => {};

export function InstallHint() {
  const kind = useSyncExternalStore(noop, detect, () => "installed" as const);
  if (kind === "installed") return null;
  return (
    <div className="rounded-card border border-line bg-surface-2 p-3 text-sm">
      <p className="font-semibold text-lime">Instale o CocoCash na tela inicial</p>
      {kind === "ios" ? (
        <p>No Safari, toque em Compartilhar (quadrado com seta) e depois em “Adicionar à Tela de Início”.</p>
      ) : kind === "android" ? (
        <p>No Chrome, toque no menu ⋮ e depois em “Instalar app” ou “Adicionar à tela inicial”.</p>
      ) : (
        <p>No celular, use o menu do navegador e escolha “Adicionar à tela inicial”.</p>
      )}
    </div>
  );
}
