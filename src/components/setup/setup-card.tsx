"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ListChecks, PartyPopper } from "lucide-react";

import { useSetup } from "@/hooks/use-setup";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { LazySetupStepPanel } from "./setup-step-panel-lazy";
import { nextStepId, SetupProgress, SetupSteps } from "./setup-steps";

/**
 * First steps, at the top of the Painel: what is left for the CRM to
 * work, one button per step. It ticks itself from the CRM, goes away
 * when the essentials are done or declined, and can be hidden — the
 * list stays in Ajuda › Primeiros passos either way.
 *
 * Since Fase 3 the essentials are done right here: a step opens in
 * place (the QR code, the invite, the funnel, the first message). While
 * one is open the card stays, even after the CRM ticks its last step:
 * what the step is showing is not taken from under the person.
 *
 * Renders nothing for a CRM that never needed it (and before
 * migration 083), so an established CRM's Painel is unchanged.
 */
export function SetupCard() {
  const t = useTranslations("Setup");
  const { setup, celebrating, dismissCelebration, saving, act, openStep, setOpenStep } = useSetup();
  const [moreOpen, setMoreOpen] = useState(false);
  const [laterOpen, setLaterOpen] = useState(false);

  // A step open in place holds the card: the party waits for it.
  const holding = setup?.steps.some((s) => s.id === openStep && s.inline) === true;

  if (celebrating && !holding) {
    return (
      <section
        aria-live="polite"
        className="flex flex-col gap-3 rounded-2xl border border-primary/30 bg-primary/10 p-5 sm:flex-row sm:items-center sm:gap-4"
      >
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
          <PartyPopper className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-foreground">{t("celebrateTitle")}</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("celebrateBody")}</p>
        </div>
        <Button size="sm" variant="outline" onClick={dismissCelebration}>
          {t("celebrateClose")}
        </Button>
      </section>
    );
  }

  if (!setup || (!setup.showCard && !holding)) return null;

  const essentials = setup.steps.filter((s) => s.group === "essencial" && s.status !== "skipped");
  const later = setup.steps.filter((s) => s.group === "essencial" && s.status === "skipped");
  const more = setup.steps.filter((s) => s.group === "recomendado" && s.status !== "done");
  const nextId = nextStepId(essentials);

  return (
    <section
      id="primeiros-passos"
      aria-labelledby="primeiros-passos-titulo"
      className="scroll-mt-24 rounded-2xl border border-border bg-card p-5 sm:p-6"
    >
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
          <ListChecks className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="primeiros-passos-titulo" className="text-base font-semibold text-foreground">
            {t("title")}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">{t("lead")}</p>
        </div>
        <p className="shrink-0 text-sm text-muted-foreground sm:text-right">
          <span className="font-medium text-foreground tabular-nums">
            {t("progress", { done: setup.done, total: setup.total })}
          </span>
          {setup.minutesLeft > 0 ? (
            <span className="block text-xs">{t("minutesLeft", { minutes: setup.minutesLeft })}</span>
          ) : null}
        </p>
      </header>

      <SetupProgress done={setup.done} total={setup.total} className="mt-4" />

      <div className="mt-2">
        <SetupSteps
          steps={essentials}
          nextId={nextId}
          canManage={setup.canManage}
          saving={saving}
          onAct={act}
          allowLater
          openId={openStep}
          onOpen={setOpenStep}
          panel={(step) => <LazySetupStepPanel step={step} />}
          help={setup.help}
        />
      </div>

      {later.length > 0 ? (
        <Fold
          label={t("groupSkipped")}
          count={later.length}
          open={laterOpen}
          onToggle={() => setLaterOpen((o) => !o)}
        >
          <SetupSteps steps={later} canManage={setup.canManage} saving={saving} onAct={act} help={setup.help} />
        </Fold>
      ) : null}

      {more.length > 0 ? (
        <Fold
          label={t("groupRecommended")}
          count={more.length}
          open={moreOpen}
          onToggle={() => setMoreOpen((o) => !o)}
        >
          <SetupSteps steps={more} canManage={setup.canManage} saving={saving} onAct={act} help={setup.help} />
        </Fold>
      ) : null}

      <footer className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
        {setup.canManage ? (
          <>
            <button
              type="button"
              disabled={saving === "list"}
              onClick={() => act({ type: "hide" })}
              className="font-medium hover:text-foreground hover:underline disabled:opacity-50"
            >
              {t("hide")}
            </button>
            <span>{t("hideHint")}</span>
          </>
        ) : (
          <span>{t("readOnly")}</span>
        )}
      </footer>
    </section>
  );
}

function Fold({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="border-t border-border/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-2 py-3 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ChevronDown className={cn("size-4 transition-transform", open && "rotate-180")} />
        {label}
        <span className="text-xs tabular-nums">({count})</span>
      </button>
      {open ? <div className="pb-1">{children}</div> : null}
    </div>
  );
}
