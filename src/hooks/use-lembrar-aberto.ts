"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

const chave = (id: string) => `harpium.aberto.${id}`;
const EVENTO = "harpium:aberto";

function ler(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * Open or closed, remembered per person in this browser
 * (docs/plano-agente-autonomo.md, Fase 3: what is not the main thing
 * stays closed until someone asks). Read after hydration — the server
 * renders the default — and kept in step across tabs.
 */
export function useLembrarAberto(id: string, padrao = false): [boolean, () => void] {
  const key = chave(id);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const own = (e: Event) => {
        if ((e as CustomEvent<string>).detail === key) onChange();
      };
      window.addEventListener(EVENTO, own);
      window.addEventListener("storage", onChange);
      return () => {
        window.removeEventListener(EVENTO, own);
        window.removeEventListener("storage", onChange);
      };
    },
    [key],
  );
  const stored = useSyncExternalStore(subscribe, () => ler(key), () => null);
  // Where the browser keeps nothing (private mode), it still toggles.
  const [local, setLocal] = useState<boolean | null>(null);
  const aberto = local ?? (stored === "1" ? true : stored === "0" ? false : padrao);

  const alternar = useCallback(() => {
    try {
      window.localStorage.setItem(key, aberto ? "0" : "1");
      window.dispatchEvent(new CustomEvent(EVENTO, { detail: key }));
    } catch {
      setLocal(!aberto);
    }
  }, [key, aberto]);

  return [aberto, alternar];
}
