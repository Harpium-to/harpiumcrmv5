"use client";

import { useEffect, useRef } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { NOVO_EVENT, type NovoKind } from "@/lib/busca-global";

/**
 * Opens a page's own "new" form when the top bar's "Novo" asks (C4):
 * by `?novo=<kind>` when the page is reached by a link (the parameter
 * then leaves the address, so a reload does not open it again), or by
 * an event when the person is already on the page. `ready` holds it
 * until the page can open the form (a funnel with its stages loaded).
 */
export function useNovo(kind: NovoKind, open: () => void, ready = true) {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  const wanted = params.get("novo") === kind;
  const handled = useRef(false);
  useEffect(() => {
    if (!wanted || !ready || handled.current) return;
    handled.current = true;
    const next = new URLSearchParams(params.toString());
    next.delete("novo");
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    openRef.current();
  }, [wanted, ready, params, pathname, router]);

  useEffect(() => {
    const onNovo = (e: Event) => {
      if ((e as CustomEvent<{ kind?: string }>).detail?.kind === kind) openRef.current();
    };
    window.addEventListener(NOVO_EVENT, onNovo);
    return () => window.removeEventListener(NOVO_EVENT, onNovo);
  }, [kind]);
}
