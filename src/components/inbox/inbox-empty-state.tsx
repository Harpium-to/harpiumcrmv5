"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { MessageCircle, PlugZap } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { useCan } from "@/hooks/use-can";

/**
 * The Caixa de entrada with no conversation at all (plan, Fase 4): one
 * sentence and one thing to do, instead of a blank list.
 *
 *   no WhatsApp yet  → connect it (or, for who cannot, who to ask)
 *   connected        → conversations arrive by themselves; "Nova
 *                      conversa" talks first
 *
 * A list that only looks empty because of a search or a filter keeps
 * its plain "nothing found" — that is the list's own business.
 */
export function InboxEmptyState({
  connected,
  action,
}: {
  /** null while it is still being checked. */
  connected: boolean | null;
  /** "Nova conversa", for when the number is connected. */
  action?: React.ReactNode;
}) {
  const t = useTranslations("EmptyState.inbox");
  const canConnect = useCan("edit-settings");

  if (connected === false) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <PlugZap className="size-8 text-muted-foreground" aria-hidden />
        <p className="text-sm font-medium text-foreground">{t("connectTitle")}</p>
        {canConnect ? (
          <Link href="/settings?tab=whatsapp" className={buttonVariants({ size: "sm" })}>
            {t("connectAction")}
          </Link>
        ) : (
          <p className="text-xs text-muted-foreground">{t("connectAsk")}</p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 px-6 py-12 text-center">
      <MessageCircle className="size-8 text-muted-foreground" aria-hidden />
      <p className="text-sm font-medium text-foreground">{t("emptyTitle")}</p>
      <p className="text-xs leading-relaxed text-muted-foreground">{t("emptyBody")}</p>
      {connected === true && action ? <div>{action}</div> : null}
    </div>
  );
}
