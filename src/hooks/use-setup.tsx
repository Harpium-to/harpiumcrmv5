"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import type { SetupAction, SetupStepId, SetupSummary } from "@/lib/setup/steps";

// ============================================================
// The first-steps list, shared by the three places that show it: the
// card on the Painel, the chip in the top bar and Ajuda › Primeiros
// passos. One fetch feeds all three, so they never disagree.
//
// The list ticks itself, so it has to be read again when the person
// comes back from doing a step: on arriving at the Painel or at Ajuda,
// and when the tab regains focus (they connected WhatsApp on the
// phone, say). Once there is nothing left to watch it stops asking.
//
// It is also what takes the owner of a new CRM to the welcome
// questions on the first entry (Fase 2): the list knows where the
// welcome stands, and says when it should open by itself.
// ============================================================

export interface SetupContextValue {
  /** null while loading, or when the list is not available (083). */
  setup: SetupSummary | null;
  /** The essentials were just finished by someone who saw them pending. */
  celebrating: boolean;
  dismissCelebration: () => void;
  /** What is being saved right now, to disable its button. */
  saving: SetupStepId | "list" | null;
  act: (action: SetupAction) => Promise<void>;
}

/** Exported so a test can hand the screens a list without a server. */
export const SetupContext = createContext<SetupContextValue | null>(null);

/** Don't ask again within this long of the last answer. */
const MIN_GAP_MS = 4_000;

const pendingKey = (accountId: string) => `harpium:setup-pending:${accountId}`;

function remember(key: string, on: boolean) {
  try {
    if (on) window.localStorage.setItem(key, "1");
    else window.localStorage.removeItem(key);
  } catch {
    // Private mode: the celebration is a nicety, not a feature.
  }
}

function remembered(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function SetupProvider({
  accountId,
  children,
}: {
  accountId: string | null;
  children: React.ReactNode;
}) {
  const t = useTranslations("Setup");
  const pathname = usePathname();
  const router = useRouter();
  const [setup, setSetup] = useState<SetupSummary | null>(null);
  const [celebrating, setCelebrating] = useState(false);
  const [saving, setSaving] = useState<SetupStepId | "list" | null>(null);

  const latest = useRef<SetupSummary | null>(null);
  const loaded = useRef(false);
  const lastAnswer = useRef(0);

  const accept = useCallback(
    (next: SetupSummary | null) => {
      const wasOnPanel = latest.current?.showCard === true;
      latest.current = next;
      loaded.current = true;
      lastAnswer.current = Date.now();
      setSetup(next);
      if (!next || !accountId) return;
      // The owner's first entry in a new CRM: the questions come before
      // anything else. Answering them, or "Configurar depois", ends
      // this for good — the server stops saying so.
      if (next.welcome?.autoOpen) {
        router.replace("/boas-vindas");
        return;
      }
      // The card leaving the Painel with steps still open (the last one
      // left for later, the list hidden) must not look like the list is
      // gone: say where it went.
      if (wasOnPanel && !next.showCard && !next.completedAt) toast(t("stillInHelp"));
      // Celebrate only with someone who saw the list pending on this
      // device: a CRM that was ready all along gets no party.
      const key = pendingKey(accountId);
      if (next.showCard) {
        remember(key, true);
      } else if (next.completedAt && remembered(key)) {
        remember(key, false);
        setCelebrating(true);
      }
    },
    [accountId, router, t],
  );

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/setup", { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as { available: boolean; setup?: SetupSummary };
      accept(json.available && json.setup ? json.setup : null);
    } catch {
      // Offline or mid-deploy: keep what we have.
    }
  }, [accept]);

  // First read, then again whenever the person lands where the list is
  // shown — as long as there is still something to tick.
  useEffect(() => {
    if (!accountId) return;
    const onHelp = pathname === "/ajuda";
    const watching = !loaded.current || onHelp || latest.current?.showCard === true;
    if (!watching) return;
    if (loaded.current && Date.now() - lastAnswer.current < MIN_GAP_MS) return;
    void load();
  }, [accountId, pathname, load]);

  useEffect(() => {
    if (!accountId) return;
    const onBack = () => {
      if (document.visibilityState !== "visible") return;
      if (latest.current?.showCard !== true && window.location.pathname !== "/ajuda") return;
      if (Date.now() - lastAnswer.current < MIN_GAP_MS) return;
      void load();
    };
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [accountId, load]);

  const act = useCallback(
    async (action: SetupAction) => {
      setSaving("step" in action ? action.step : "list");
      try {
        const res = await fetch("/api/setup", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: action.type,
            ...("step" in action ? { step: action.step } : {}),
          }),
        });
        const json = (await res.json().catch(() => null)) as {
          setup?: SetupSummary;
          error?: string;
        } | null;
        if (!res.ok || !json?.setup) throw new Error(json?.error ?? t("saveError"));
        accept(json.setup);
      } catch (err) {
        toast.error(err instanceof Error && err.message ? err.message : t("saveError"));
      } finally {
        setSaving(null);
      }
    },
    [accept, t],
  );

  const dismissCelebration = useCallback(() => setCelebrating(false), []);

  const value = useMemo(
    () => ({ setup, celebrating, dismissCelebration, saving, act }),
    [setup, celebrating, dismissCelebration, saving, act],
  );

  return <SetupContext.Provider value={value}>{children}</SetupContext.Provider>;
}

/**
 * The first-steps list. Outside the provider (a screen rendered on its
 * own, a test) it reads as "no list", so every consumer renders nothing.
 */
export function useSetup(): SetupContextValue {
  return (
    useContext(SetupContext) ?? {
      setup: null,
      celebrating: false,
      dismissCelebration: () => {},
      saving: null,
      act: async () => {},
    }
  );
}
