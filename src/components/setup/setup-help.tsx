"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "lucide-react";

import { useSetup } from "@/hooks/use-setup";
import { PERSON_WELCOME_PATH } from "@/lib/setup/person";
import { Button, buttonVariants } from "@/components/ui/button";

import { LazySetupStepPanel } from "./setup-step-panel-lazy";
import { nextStepId, SetupProgress, SetupSteps } from "./setup-steps";

/**
 * Ajuda › Primeiros passos, alive: the same list as the Painel's card,
 * with every step and where this CRM stands on each. It is where the
 * list lives after the card is hidden or the essentials are done, and
 * where a step left for later is taken up again.
 *
 * Falls back to the written steps when the list is not available
 * (before migration 083, or while it loads).
 */
export function SetupHelp({ fallback }: { fallback: React.ReactNode }) {
  const t = useTranslations("Setup");
  const { setup, saving, act, openStep, setOpenStep } = useSetup();

  if (!setup) return <>{fallback}</>;

  const essentials = setup.steps.filter((s) => s.group === "essencial");
  const more = setup.steps.filter((s) => s.group === "recomendado");
  const open = essentials.filter((s) => s.status !== "skipped");
  const welcome = setup.welcome?.status;
  const person = setup.person?.status;

  return (
    <div className="space-y-4">
      {setup.completedAt ? (
        <p className="flex items-center gap-2 rounded-xl bg-primary/10 px-3.5 py-2.5 text-sm text-foreground">
          <CheckCircle2 className="size-4 shrink-0 text-primary" />
          {t("completedNote")}
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground tabular-nums">
            {t("progress", { done: setup.done, total: setup.total })}
          </p>
          <SetupProgress done={setup.done} total={setup.total} />
        </div>
      )}

      <SetupSteps
        steps={essentials}
        nextId={nextStepId(open)}
        canManage={setup.canManage}
        saving={saving}
        onAct={act}
        allowLater
        openId={openStep}
        onOpen={setOpenStep}
        panel={(step) => <LazySetupStepPanel step={step} />}
        help={setup.help}
      />

      {more.length > 0 ? (
        <div>
          <h3 className="text-sm font-semibold text-foreground">{t("groupRecommended")}</h3>
          <SetupSteps steps={more} canManage={setup.canManage} saving={saving} onAct={act} help={setup.help} />
        </div>
      ) : null}

      {setup.hidden && setup.canManage && !setup.completedAt ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-foreground/5 px-3.5 py-2.5 text-sm text-muted-foreground">
          <span className="min-w-0 flex-1">{t("hiddenNote")}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={saving === "list"}
            onClick={() => act({ type: "show" })}
          >
            {t("show")}
          </Button>
        </div>
      ) : null}

      {/* The welcome questions, for whoever may answer them and does not
          have them as a step: answered already (to change the hours, say)
          or a CRM from before the welcome, which never had the step. */}
      {setup.canManage && (welcome === "done" || welcome === "exempt") ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-foreground/5 px-3.5 py-2.5 text-sm text-muted-foreground">
          <span className="min-w-0 flex-1">
            {welcome === "done" ? t("welcomeRedo") : t("welcomeExempt")}
          </span>
          <Link href="/boas-vindas" className={buttonVariants({ size: "sm", variant: "outline" })}>
            {welcome === "done" ? t("welcomeRedoAction") : t("welcomeExemptAction")}
          </Link>
        </div>
      ) : null}

      {/* Each person's own welcome (Fase 4), to see again: for the people
          it is made for, once there is one for them here. */}
      {!setup.canManage && (person === "seen" || person === "exempt" || person === "open") ? (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-foreground/5 px-3.5 py-2.5 text-sm text-muted-foreground">
          <span className="min-w-0 flex-1">{t("personWelcome")}</span>
          <Link
            href={PERSON_WELCOME_PATH}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            {t("personWelcomeAction")}
          </Link>
        </div>
      ) : null}

      {!setup.canManage ? <p className="text-xs text-muted-foreground">{t("readOnly")}</p> : null}
    </div>
  );
}
