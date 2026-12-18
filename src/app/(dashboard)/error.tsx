"use client";

// ============================================================
// When a screen of the logged-in area breaks while it runs.
//
// Without this, an error thrown by any component took the whole page
// down to Next's "This page couldn't load" — menu and all. This sits
// inside the (dashboard) layout, so the menu and the top bar stay: the
// person sees what happened, tries again, or goes somewhere else.
// (It does not cover the layout itself; that one is the root's.)
// ============================================================

import { useEffect } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AlertTriangle, RotateCw } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { claimReload, isChunkError, reportError } from "@/lib/erros/navegador";

export default function DashboardError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useTranslations("AppError");

  useEffect(() => {
    // A piece of an older version (a tab open across a deploy): one
    // reload gets the new one. Anything else goes to the server log.
    let storage: Storage | null = null;
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
    if (isChunkError(error) && claimReload(storage, Date.now())) {
      window.location.reload();
      return;
    }
    console.error("[dashboard] a screen failed:", error);
    reportError(error, "tela");
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div role="alert" className="w-full max-w-md text-center">
        <AlertTriangle className="mx-auto size-10 text-amber-500" aria-hidden />
        <h1 className="mt-4 text-xl font-semibold text-foreground">{t("title")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("body")}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Button onClick={() => retry()}>
            <RotateCw className="size-4" aria-hidden />
            {t("retry")}
          </Button>
          <Link href="/dashboard" className={buttonVariants({ variant: "outline" })}>
            {t("goPanel")}
          </Link>
        </div>
        {error.digest ? (
          <p className="mt-6 text-xs text-muted-foreground">{t("code", { code: error.digest })}</p>
        ) : null}
      </div>
    </div>
  );
}
