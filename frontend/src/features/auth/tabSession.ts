// Os cookies valem para o navegador inteiro: se outra aba troca de conta, esta não
// pode enviar a fila do usuário anterior. A marca no localStorage é síncrona (vale
// antes de cada envio); o canal só avisa a outra aba para reler `me`.
const KEY = "cococash-owner";
const CHANNEL = "cococash-session";

export function getTabOwner(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** "" = ninguém (saindo, ou login em andamento). */
export function setTabOwner(id: string): void {
  try {
    localStorage.setItem(KEY, id);
  } catch {
    /* sem localStorage: segue só com o canal */
  }
}

/** Sem marca (antes desta versão) vale o dono da própria aba. */
export function isTabOwner(id: string): boolean {
  const v = getTabOwner();
  return v === null || v === id;
}

export function announceSessionChange(): void {
  if (typeof BroadcastChannel === "undefined") return;
  const ch = new BroadcastChannel(CHANNEL);
  ch.postMessage("changed");
  ch.close();
}

export function onSessionChange(l: () => void): () => void {
  if (typeof BroadcastChannel === "undefined") return () => undefined;
  const ch = new BroadcastChannel(CHANNEL);
  ch.onmessage = () => l();
  return () => ch.close();
}
