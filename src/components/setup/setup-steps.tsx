"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CheckCircle2, Circle, CircleDashed, LifeBuoy } from "lucide-react";

import type { SetupAction, SetupStep, SetupStepId, SetupSummary } from "@/lib/setup/steps";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The step that gets the filled button: the first one a person can
 * act on right now. A step waiting for another (the test, before
 * WhatsApp is connected) only gets it when nothing else is left.
 */
export function nextStepId(steps: SetupStep[]): SetupStepId | null {
  const pending = steps.filter((s) => s.status === "pending");
  return (pending.find((s) => s.waitsFor === null) ?? pending[0])?.id ?? null;
}

interface SetupStepsProps {
  steps: SetupStep[];
  /** Highlighted as the thing to do now. */
  nextId?: SetupStepId | null;
  canManage: boolean;
  saving: SetupStepId | "list" | null;
  onAct: (action: SetupAction) => void;
  /** Called when a step's link is followed (closes the popover). */
  onNavigate?: () => void;
  /** One line per step, the reason only on the next one. */
  dense?: boolean;
  /** Offer "Deixar para depois" (essentials only: the rest is optional already). */
  allowLater?: boolean;
  /** The step open in place (Fase 3), and how one is opened or closed. */
  openId?: SetupStepId | null;
  onOpen?: (id: SetupStepId | null) => void;
  /**
   * What an open step shows. A list without it (the chip's popover) has
   * no room to do a step: there the button opens it on the Painel.
   */
  panel?: (step: SetupStep) => React.ReactNode;
  /**
   * "Pedir ajuda da agência" (Fase 5): offered on a pending step to the
   * CRM's owner and administrators; a step already asked about says so.
   */
  help?: SetupSummary["help"];
}

/** Where a step is done in place when the list at hand has no room for it. */
const PANEL_HREF = "/dashboard#primeiros-passos";

/**
 * The rows of the first-steps list. Used by the card on the Painel,
 * the chip's popover and the help page, so a step reads the same
 * wherever it is met.
 */
export function SetupSteps({
  steps,
  nextId = null,
  canManage,
  saving,
  onAct,
  onNavigate,
  dense = false,
  allowLater = false,
  openId = null,
  onOpen,
  panel,
  help,
}: SetupStepsProps) {
  const t = useTranslations("Setup");

  return (
    <ul className="divide-y divide-border/60">
      {steps.map((step) => {
        const done = step.status === "done";
        const skipped = step.status === "skipped";
        const pending = step.status === "pending";
        const isNext = step.id === nextId;
        const busy = saving === step.id;
        const title = t(`steps.${step.id}.title`);
        // Done here, in the list, instead of on the screen it links to.
        const inPlace = step.inline && !!onOpen;
        const open = inPlace && !!panel && openId === step.id;
        const panelId = `passo-${step.id}`;
        const action = t(`steps.${step.id}.${inPlace ? "actionHere" : "action"}`);
        const asked = pending && !!help?.asked.includes(step.id);
        const canAsk = pending && !asked && !!help?.canAsk;
        const canLater = canManage && pending && allowLater;
        const canAccept = canManage && pending && step.canConfirm && !inPlace;

        return (
          <li key={step.id} className={dense ? "py-2.5" : "py-3.5"}>
            <div
              className={cn(
                // A done step is one line on a phone too: its "Feito" sits
                // beside the title instead of taking a row of its own.
                done
                  ? "flex items-start gap-4"
                  : "flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4",
              )}
            >
              <div className="flex min-w-0 flex-1 gap-3">
                {done ? (
                  <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                ) : skipped ? (
                  <CircleDashed className="mt-0.5 size-5 shrink-0 text-muted-foreground/70" aria-hidden />
                ) : (
                  <Circle
                    className={cn(
                      "mt-0.5 size-5 shrink-0",
                      isNext || open ? "text-primary" : "text-muted-foreground/70",
                    )}
                    aria-hidden
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                    <span
                      className={cn(
                        "text-sm font-medium",
                        pending ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {title}
                    </span>
                    {pending ? (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {t("minutes", { minutes: step.minutes })}
                      </span>
                    ) : null}
                    {done ? <span className="sr-only">{t("done")}</span> : null}
                  </p>

                  {!done && (!dense || isNext) ? (
                    <p className="mt-0.5 text-sm leading-relaxed text-muted-foreground">
                      {t(`steps.${step.id}.why`)}
                    </p>
                  ) : null}

                  {step.waitsFor ? (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {t("waitsFor", { step: t(`steps.${step.waitsFor}.title`) })}
                    </p>
                  ) : null}

                  {canAccept || canLater || asked || canAsk ? (
                    <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                      {/* Done in place, accepting is in the step itself. */}
                      {canAccept ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onAct({ type: "confirm", step: step.id })}
                          className="font-medium text-primary hover:underline disabled:opacity-50"
                        >
                          {t(`steps.${step.id}.confirm`)}
                        </button>
                      ) : null}
                      {canLater ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onAct({ type: "skip", step: step.id })}
                          className="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
                        >
                          {t("later")}
                        </button>
                      ) : null}
                      {asked ? (
                        <span className="inline-flex items-center gap-1 text-muted-foreground">
                          <LifeBuoy className="size-3.5" aria-hidden />
                          {t("helpAsked")}
                        </span>
                      ) : canAsk ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onAct({ type: "help", step: step.id })}
                          className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
                        >
                          <LifeBuoy className="size-3.5" aria-hidden />
                          {t("helpAsk")}
                        </button>
                      ) : null}
                    </p>
                  ) : null}
                </div>
              </div>

              {pending ? (
                <div className="flex shrink-0 items-center pl-8 sm:pl-0">
                  {inPlace && panel ? (
                    <Button
                      size="sm"
                      variant={open ? "ghost" : isNext ? "default" : "outline"}
                      aria-expanded={open}
                      aria-controls={panelId}
                      onClick={() => onOpen?.(open ? null : step.id)}
                    >
                      {open ? t("close") : action}
                    </Button>
                  ) : (
                    <Link
                      href={inPlace ? PANEL_HREF : step.href}
                      onClick={() => {
                        if (inPlace) onOpen?.(step.id);
                        onNavigate?.();
                      }}
                      className={buttonVariants({ size: "sm", variant: isNext ? "default" : "outline" })}
                    >
                      {action}
                    </Link>
                  )}
                </div>
              ) : skipped && canManage ? (
                <div className="flex shrink-0 items-center pl-8 sm:pl-0">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => onAct({ type: "resume", step: step.id })}
                  >
                    {t("resume")}
                  </Button>
                </div>
              ) : done ? (
                <span className="mt-0.5 shrink-0 text-xs font-medium text-primary" aria-hidden>
                  {t("done")}
                </span>
              ) : null}
            </div>

            {/* An open step stays open until it says it is finished, even
                after the CRM ticks it: what it shows (an invite link, the
                conversation that arrived) is not to vanish under the person. */}
            {open ? (
              <div id={panelId} role="region" aria-label={title} className="mt-3 sm:pl-8">
                {panel(step)}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** "2 de 4 prontos" as a bar. */
export function SetupProgress({
  done,
  total,
  className,
}: {
  done: number;
  total: number;
  className?: string;
}) {
  const pct = total > 0 ? Math.round((Math.min(done, total) / total) * 100) : 0;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={total}
      aria-valuenow={Math.min(done, total)}
      className={cn("h-1.5 overflow-hidden rounded-full bg-foreground/10", className)}
    >
      <div
        className="h-full rounded-full bg-primary transition-[width] duration-500"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
