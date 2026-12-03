"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import type { WelcomeData, WelcomeResult } from "@/lib/setup/welcome";
import {
  formFromData,
  NOTHING_ANSWERED,
  stepProblem,
  toSubmission,
  WELCOME_STEPS,
  type WelcomeAnswered,
  type WelcomeForm,
} from "@/lib/setup/welcome-form";
import { Button, buttonVariants } from "@/components/ui/button";

import { SetupProgress } from "./setup-steps";
import { WelcomeQuestion } from "./welcome-questions";
import { WelcomeSummary } from "./welcome-summary";

// ============================================================
// /boas-vindas — the welcome questions, full screen (plan, Fase 2).
//
// One question at a time, a progress bar, "Pular" on every one and
// "Configurar depois" always at the top. Nothing is saved until the
// last question: leaving half-way leaves the CRM untouched. After the
// last one the CRM is built and the screen shows it ("Montei seu CRM
// assim"); "Começar" goes to the Painel.
// ============================================================

type Phase =
  | { kind: "loading" }
  /** Refused or failed: a message and the way back. */
  | { kind: "error"; message: string; retry: boolean }
  | { kind: "asking"; data: WelcomeData }
  | { kind: "done"; result: WelcomeResult };

const PANEL = "/dashboard";

function detectedZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

export function WelcomeWizard() {
  const t = useTranslations("Welcome");
  const router = useRouter();

  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [form, setForm] = useState<WelcomeForm | null>(null);
  const [answered, setAnswered] = useState<WelcomeAnswered>(NOTHING_ANSWERED);
  const [index, setIndex] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<"build" | "later" | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const load = useCallback(async () => {
    setPhase({ kind: "loading" });
    try {
      const res = await fetch("/api/setup/welcome", { cache: "no-store" });
      if (res.status === 401) {
        router.replace("/login");
        return;
      }
      const json = (await res.json().catch(() => null)) as {
        available?: boolean;
        welcome?: WelcomeData;
        error?: string;
      } | null;
      if (!res.ok) {
        // An attendant, or a suspended CRM: say why, in the server's words.
        setPhase({ kind: "error", message: json?.error ?? t("loadError"), retry: false });
        return;
      }
      if (!json?.available || !json.welcome) {
        // Migration 084 is not applied: there is no welcome to show.
        router.replace(PANEL);
        return;
      }
      setForm(formFromData(json.welcome, detectedZone()));
      setAnswered(NOTHING_ANSWERED);
      setIndex(0);
      setPhase({ kind: "asking", data: json.welcome });
    } catch {
      setPhase({ kind: "error", message: t("loadError"), retry: true });
    }
  }, [router, t]);

  useEffect(() => {
    void load();
  }, [load]);

  // Each question is a new screen: back to the top (the last one was
  // scrolled on a phone), and announced to someone listening to it.
  useEffect(() => {
    window.scrollTo({ top: 0 });
    heading.current?.focus({ preventScroll: true });
  }, [index, phase.kind]);

  const submit = useCallback(
    async (finalAnswered: WelcomeAnswered) => {
      if (!form) return;
      setBusy("build");
      try {
        const res = await fetch("/api/setup/welcome", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(toSubmission(form, finalAnswered)),
        });
        const json = (await res.json().catch(() => null)) as {
          result?: WelcomeResult;
          error?: string;
        } | null;
        if (!res.ok || !json?.result) throw new Error(json?.error ?? t("saveError"));
        setPhase({ kind: "done", result: json.result });
      } catch (err) {
        toast.error(err instanceof Error && err.message ? err.message : t("saveError"));
      } finally {
        setBusy(null);
      }
    },
    [form, t],
  );

  if (phase.kind === "loading") {
    return (
      <Shell>
        <div className="flex flex-1 items-center justify-center" role="status">
          <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">{t("loading")}</span>
        </div>
      </Shell>
    );
  }

  if (phase.kind === "error") {
    return (
      <Shell>
        <Main>
          <p className="text-base leading-relaxed text-foreground">{phase.message}</p>
          <div className="mt-6 flex flex-wrap gap-3">
            {phase.retry ? <Button onClick={() => void load()}>{t("retry")}</Button> : null}
            <Link href={PANEL} className={buttonVariants({ variant: phase.retry ? "outline" : "default" })}>
              {t("goPanel")}
            </Link>
          </div>
        </Main>
      </Shell>
    );
  }

  if (phase.kind === "done") {
    return (
      <Shell>
        <Main wide>
          <WelcomeSummary result={phase.result} onStart={() => router.replace(PANEL)} />
        </Main>
      </Shell>
    );
  }

  if (!form) return null;

  const step = WELCOME_STEPS[index];
  const last = index === WELCOME_STEPS.length - 1;
  const total = WELCOME_STEPS.length;
  // Only a welcome still waiting needs writing down that it was left
  // for later; an answered one (or a CRM from before it) is just closed.
  const waiting = phase.data.status === "open";

  const change = (patch: Partial<WelcomeForm>) => {
    setForm((f) => (f ? { ...f, ...patch } : f));
    setProblem(null);
  };

  const advance = (isAnswer: boolean) => {
    if (isAnswer) {
      const key = stepProblem(step, form);
      if (key) {
        setProblem(key);
        return;
      }
    }
    const next = { ...answered, [step]: isAnswer };
    setAnswered(next);
    setProblem(null);
    if (last) void submit(next);
    else setIndex(index + 1);
  };

  const later = async () => {
    if (!waiting) {
      router.replace(PANEL);
      return;
    }
    setBusy("later");
    try {
      const res = await fetch("/api/setup/welcome", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "later" }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error ?? t("saveError"));
      }
      router.replace(PANEL);
    } catch (err) {
      // Stay: going to the Painel without this saved would only bring
      // the person straight back here.
      toast.error(err instanceof Error && err.message ? err.message : t("saveError"));
      setBusy(null);
    }
  };

  return (
    <Shell
      action={
        <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => void later()}>
          {waiting || phase.data.status === "later" ? t("later") : t("close")}
        </Button>
      }
    >
      <div className="mx-auto w-full max-w-xl px-5">
        <SetupProgress done={index} total={total} />
      </div>
      <Main>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (busy === null) advance(true);
          }}
        >
          <p className="text-sm font-medium text-muted-foreground tabular-nums">
            {t("progress", { step: index + 1, total })}
          </p>
          <h1
            ref={heading}
            tabIndex={-1}
            className="mt-1 text-2xl font-semibold tracking-tight text-foreground outline-none sm:text-3xl"
          >
            {t(`${step}.title`)}
          </h1>
          <p className="mt-2 text-base leading-relaxed text-muted-foreground">{t(`${step}.lead`)}</p>

          <div className="mt-6">
            <WelcomeQuestion
              step={step}
              form={form}
              currency={phase.data.company.currency}
              onChange={change}
            />
          </div>

          {problem ? (
            <p role="alert" className="mt-4 text-sm font-medium text-destructive">
              {t(problem)}
            </p>
          ) : null}

          <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              disabled={index === 0 || busy !== null}
              onClick={() => {
                setProblem(null);
                setIndex(index - 1);
              }}
              className={index === 0 ? "invisible" : undefined}
            >
              {t("back")}
            </Button>
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" disabled={busy !== null} onClick={() => advance(false)}>
                {t("skip")}
              </Button>
              <Button type="submit" size="lg" disabled={busy !== null}>
                {busy === "build" ? (
                  <>
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    {t("building")}
                  </>
                ) : last ? (
                  t("build")
                ) : (
                  t("next")
                )}
              </Button>
            </div>
          </div>
        </form>
      </Main>
    </Shell>
  );
}

/** The full screen: a thin top row and the question in the middle. */
function Shell({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
  const t = useTranslations("Welcome");
  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-5">
        <span className="text-sm font-medium text-muted-foreground">{t("eyebrow")}</span>
        {action}
      </header>
      {children}
    </div>
  );
}

function Main({ wide = false, children }: { wide?: boolean; children: React.ReactNode }) {
  return (
    <main
      className={`mx-auto flex w-full flex-1 flex-col justify-center px-5 py-8 sm:py-12 ${
        wide ? "max-w-2xl" : "max-w-xl"
      }`}
    >
      {children}
    </main>
  );
}
