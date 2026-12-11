"use client";

import { useCallback, useSyncExternalStore } from "react";

// ------------------------------------------------------------
// Modo simples: for whoever only needs to answer customers and watch
// the agents. The menu keeps the Caixa de entrada and the Agentes, the
// top bar drops the building tools, and the Agentes open on the live
// floor. Nothing is locked: "Mostrar tudo" brings the rest back.
//
// Kept in this browser (localStorage), so each person's computer stays
// the way they left it; every open tab follows the switch at once.
// ------------------------------------------------------------

const KEY = "harpium:modo-simples";
const EVENT = "harpium:modo-simples";

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void) {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(EVENT, onChange);
  };
}

export function setModoSimples(on: boolean) {
  try {
    if (on) window.localStorage.setItem(KEY, "1");
    else window.localStorage.removeItem(KEY);
  } catch {
    // Private mode: the switch just lasts for this page.
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Whether the simple mode is on, and its switch. Off on the server. */
export function useModoSimples(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribe, read, () => false);
  const set = useCallback((next: boolean) => setModoSimples(next), []);
  return [on, set];
}
