"use client";

import { useTranslations } from "next-intl";
import { Magnet } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";

/**
 * "Leads recebidos" with nothing in it yet (plan, Fase 4): where leads
 * come from, and the way to the origins at the top of the page — for
 * whoever may connect one. Everyone else is told who does.
 */
export function LeadsEmptyState({ canManage }: { canManage: boolean }) {
  const t = useTranslations("EmptyState.leads");
  return (
    <div className="flex flex-col items-center gap-3 px-6 py-10 text-center">
      <Magnet className="size-8 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium text-foreground">{t("title")}</p>
      <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{t("body")}</p>
      {canManage ? (
        <a href="#origens" className={buttonVariants({ size: "sm", variant: "outline" })}>
          {t("action")}
        </a>
      ) : (
        <p className="text-xs text-muted-foreground">{t("ask")}</p>
      )}
    </div>
  );
}
