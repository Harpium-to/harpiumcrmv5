"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CheckCircle2, Circle, CircleDashed } from "lucide-react";

import type { SetupAction, SetupStep, SetupStepId } from "@/lib/setup/steps";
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
}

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

        return (
          <li
            key={step.id}
            className={cn(
              // A done step is one line on a phone too: its "Feito" sits
              // beside the title instead of taking a row of its own.
              done
                ? "flex items-start gap-4"
                : "flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-4",
              dense ? "py-2.5" : "py-3.5",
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
                    isNext ? "text-primary" : "text-muted-foreground/70",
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

                {canManage && pending && (step.canConfirm || allowLater) ? (
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                    {step.canConfirm ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onAct({ type: "confirm", step: step.id })}
                        className="font-medium text-primary hover:underline disabled:opacity-50"
                      >
                        {t(`steps.${step.id}.confirm`)}
                      </button>
                    ) : null}
                    {allowLater ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onAct({ type: "skip", step: step.id })}
                        className="text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
                      >
                        {t("later")}
                      </button>
                    ) : null}
                  </p>
                ) : null}
              </div>
            </div>

            {pending ? (
              <div className="flex shrink-0 items-center pl-8 sm:pl-0">
                <Link
                  href={step.href}
                  onClick={onNavigate}
                  className={buttonVariants({ size: "sm", variant: isNext ? "default" : "outline" })}
                >
                  {t(`steps.${step.id}.action`)}
                </Link>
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
