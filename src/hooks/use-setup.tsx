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

import { PERSON_WELCOME_PATH } from "@/lib/setup/person";
import {
  nextInlineStepId,
  type SetupAction,
  type SetupStepId,
  type SetupSummary,
} from "@/lib/setup/steps";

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
// questions on the first entry (Fase 2), and a new attendant to their
// own three screens (Fase 4): the list knows where each welcome stands,
// and says when one should open by itself.
//
// Since Fase 3 a step can be done without leaving the list: it opens
// in place. Which one is open lives here, so the chip in the top bar
// can open a step on the Painel, and finishing one moves to the next.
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
  /** The step open in place, wherever the list is shown. */
  openStep: SetupStepId | null;
  setOpenStep: (id: SetupStepId | null) => void;
  /**
   * A step's panel did something that may have ticked it (the phone was
   * paired, an invite went out): read the CRM again, now.
   */
  refresh: () => Promise<void>;
  /**
   * "Continuar" on a step done in place: read the CRM again and open
   * the next essential that can be done here, or close.
   */
  advance: () => Promise<void>;
}

/** Exported so a test can hand the screens a list without a server. */
export const SetupContext = createContext<SetupContextValue | null>(null);

/** Don't ask again within this long of the last answer. */
const MIN_GAP_MS = 4_000;

/** Where the list is shown with its steps open in place. */
const LIST_PATHS = new Set(["/dashboard", "/ajuda"]);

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
  const [openStep, setOpenStep] = useState<SetupStepId | null>(null);

  // A step opened on the Painel does not wait, still open, for the next
  // visit: leaving the list closes it. (The chip opens one from another
  // screen and then goes to the Painel, which keeps it.)
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    if (!LIST_PATHS.has(pathname)) setOpenStep(null);
  }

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
      // An attendant's (or a viewer's) first visit: three short screens
      // about them and where things are (Fase 4). Once, per person.
      if (next.person?.autoOpen) {
        router.replace(PERSON_WELCOME_PATH);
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

  /** Reads the list again. Null when it could not be read (or there is none). */
  const load = useCallback(async (): Promise<SetupSummary | null> => {
    try {
      const res = await fetch("/api/setup", { cache: "no-store" });
      if (!res.ok) return null;
      const json = (await res.json()) as { available: boolean; setup?: SetupSummary };
      const next = json.available && json.setup ? json.setup : null;
      accept(next);
      return next;
    } catch {
      // Offline or mid-deploy: keep what we have.
      return null;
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
        const next = json.setup;
        accept(next);
        // Asking the agency for help leaves the step as it was, open or
        // not: the person may still try it while the agency answers.
        if (action.type === "help") {
          toast.success(t("helpSent"));
          return;
        }
        // Acted on the step that was open: accepting it goes on to the
        // next one, leaving it for later just closes it. Hiding the
        // list closes whatever was open in it.
        if ("step" in action) {
          const id = action.step;
          setOpenStep((open) =>
            open !== id ? open : action.type === "confirm" ? nextInlineStepId(next.steps) : null,
          );
        } else if (action.type === "hide") {
          setOpenStep(null);
        }
      } catch (err) {
        toast.error(err instanceof Error && err.message ? err.message : t("saveError"));
      } finally {
        setSaving(null);
      }
    },
    [accept, t],
  );

  const refresh = useCallback(async () => {
    await load();
  }, [load]);

  const advance = useCallback(async () => {
    // Offline: go on from what was last known rather than get stuck.
    const next = (await load()) ?? latest.current;
    setOpenStep(next ? nextInlineStepId(next.steps) : null);
  }, [load]);

  const dismissCelebration = useCallback(() => setCelebrating(false), []);

  const value = useMemo(
    () => ({
      setup,
      celebrating,
      dismissCelebration,
      saving,
      act,
      openStep,
      setOpenStep,
      refresh,
      advance,
    }),
    [setup, celebrating, dismissCelebration, saving, act, openStep, refresh, advance],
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
      openStep: null,
      setOpenStep: () => {},
      refresh: async () => {},
      advance: async () => {},
    }
  );
}
