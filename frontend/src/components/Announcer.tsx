"use client";
// Região aria-live única para anúncios de status (sem excesso de mensagens).
import { createContext, useCallback, useContext, useRef, useState } from "react";

type Announce = (message: string, assertive?: boolean) => void;
const AnnounceContext = createContext<Announce>(() => {});

export function Announcer({ children }: { children: React.ReactNode }) {
  const [polite, setPolite] = useState("");
  const [assertive, setAssertive] = useState("");
  const last = useRef<{ msg: string; at: number }>({ msg: "", at: 0 });

  const announce = useCallback<Announce>((message, isAssertive = false) => {
    const now = Date.now();
    if (last.current.msg === message && now - last.current.at < 1500) return; // evita repetição
    last.current = { msg: message, at: now };
    const set = isAssertive ? setAssertive : setPolite;
    set("");
    // troca no próximo frame para leitores de tela relerem mensagens iguais
    setTimeout(() => set(message), 50);
  }, []);

  return (
    <AnnounceContext.Provider value={announce}>
      {children}
      <div aria-live="polite" role="status" className="sr-only" data-testid="announcer">
        {polite}
      </div>
      <div aria-live="assertive" role="alert" className="sr-only">
        {assertive}
      </div>
    </AnnounceContext.Provider>
  );
}

export function useAnnounce(): Announce {
  return useContext(AnnounceContext);
}
