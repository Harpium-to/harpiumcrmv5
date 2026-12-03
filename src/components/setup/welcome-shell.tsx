"use client";

import { useTranslations } from "next-intl";

// The full-screen frame both welcomes share: the company's questions
// (/boas-vindas) and each person's three screens (/boas-vindas/equipe).
// No menu, no top bar: a thin row with the way out, and the content in
// the middle.

/** The full screen: a thin top row and the question in the middle. */
export function WelcomeShell({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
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

export function WelcomeMain({ wide = false, children }: { wide?: boolean; children: React.ReactNode }) {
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
