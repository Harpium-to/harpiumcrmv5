"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { ListChecks } from "lucide-react";

import { useSetup } from "@/hooks/use-setup";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

import { nextStepId, SetupProgress, SetupSteps } from "./setup-steps";

/**
 * First steps in the top bar: "2/4" on every screen while the CRM is
 * still being set up, opening the essentials right there. The Painel
 * has the full card; this is the way back to it from anywhere.
 *
 * Shows under the same rule as the card, so hiding one hides both.
 */
export function SetupChip({ className }: { className?: string }) {
  const t = useTranslations("Setup");
  const { setup, saving, act, setOpenStep } = useSetup();
  const [open, setOpen] = useState(false);

  if (!setup?.showCard) return null;

  const essentials = setup.steps.filter((s) => s.group === "essencial" && s.status !== "skipped");
  const close = () => setOpen(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label={t("chipAria", { done: setup.done, total: setup.total })}
        className={cn("chip h-10 px-3.5 text-sm data-popup-open:text-foreground", className)}
      >
        <ListChecks className="size-4 text-primary" />
        <span className="tabular-nums">
          {setup.done}/{setup.total}
        </span>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={10} className="w-[24rem] max-w-[calc(100vw-2rem)] gap-2 p-4">
        <div className="flex items-baseline justify-between gap-3">
          <PopoverTitle className="text-base text-foreground">{t("title")}</PopoverTitle>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t("progress", { done: setup.done, total: setup.total })}
          </span>
        </div>
        <SetupProgress done={setup.done} total={setup.total} />
        <SetupSteps
          steps={essentials}
          nextId={nextStepId(essentials)}
          canManage={setup.canManage}
          saving={saving}
          onAct={act}
          onNavigate={close}
          // No room here to do a step: its button opens it on the Painel.
          onOpen={setOpenStep}
          dense
          help={setup.help}
        />
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3 text-xs">
          <Link
            href="/dashboard#primeiros-passos"
            onClick={close}
            className="font-medium text-primary hover:underline"
          >
            {t("openOnPanel")} →
          </Link>
          <Link
            href="/ajuda#primeiros-passos"
            onClick={close}
            className="text-muted-foreground hover:text-foreground"
          >
            {t("allSteps")}
          </Link>
        </div>
      </PopoverContent>
    </Popover>
  );
}
