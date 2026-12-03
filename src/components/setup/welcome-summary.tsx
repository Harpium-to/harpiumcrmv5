"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CalendarDays, ChevronRight, Clock, Filter, MessageSquareText, ShieldCheck, Zap } from "lucide-react";

import { AGENCY_ACCESS_LABEL, isAgencyAccessLevel } from "@/lib/agencia/crm";
import type { BusinessHours } from "@/lib/setup/hours";
import type { WelcomeResult } from "@/lib/setup/welcome";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { AiWarning, zoneLabel } from "./welcome-questions";

// ============================================================
// "Montei seu CRM assim" — the CRM as it stands after the welcome.
//
// It shows what is really there, read back from the database, not
// what the answers asked for: where the agency had already prepared
// the CRM this is the agency's work, and the screen says so.
// ============================================================

/** How many quick replies are named before "e mais N". */
const REPLIES_SHOWN = 4;

function Section({
  icon: Icon,
  title,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex gap-3.5 py-4">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {children}
      </div>
    </section>
  );
}

export function WelcomeSummary({ result, onStart }: { result: WelcomeResult; onStart: () => void }) {
  const t = useTranslations("Welcome");
  const { overview } = result;

  const days = (hours: BusinessHours): string => {
    const d = hours.days;
    if (d.length === 7) return t("summary.everyDay");
    const run = d.length >= 3 && d.every((day, i) => i === 0 || day === d[i - 1] + 1);
    if (run) {
      return t("summary.dayRange", {
        from: t(`hours.day.${d[0]}`),
        to: t(`hours.day.${d[d.length - 1]}`),
      });
    }
    return d.map((day) => t(`hours.day.${day}`)).join(", ");
  };

  const empty =
    overview.pipelines.length === 0 &&
    overview.quickReplies.length === 0 &&
    overview.automations.length === 0 &&
    overview.calendars.length === 0 &&
    !overview.hours;

  const level = isAgencyAccessLevel(result.agencyLevel) ? result.agencyLevel : null;
  const moreReplies = overview.quickReplies.length - REPLIES_SHOWN;

  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
        {t("summary.title")}
      </h1>
      <p className="mt-2 text-base leading-relaxed text-muted-foreground">
        {result.prepared ? t("summary.leadPrepared") : t("summary.lead")}
      </p>

      <div className="mt-5 divide-y divide-border/60 rounded-2xl border border-border bg-card px-4 sm:px-5">
        {empty ? <p className="py-5 text-sm text-muted-foreground">{t("summary.empty")}</p> : null}

        {overview.pipelines.length > 0 ? (
          <Section icon={Filter} title={t("summary.funnel")}>
            {overview.pipelines.map((p) => (
              <div key={p.name} className="space-y-1.5">
                {overview.pipelines.length > 1 ? (
                  <p className="text-sm text-muted-foreground">{p.name}</p>
                ) : null}
                <ol className="flex flex-wrap items-center gap-x-1 gap-y-1.5">
                  {p.stages.map((stage, i) => (
                    <li key={`${stage}-${i}`} className="flex items-center gap-1">
                      {i > 0 ? (
                        <ChevronRight className="size-3.5 text-muted-foreground/60" aria-hidden />
                      ) : null}
                      <span className="rounded-full bg-foreground/8 px-2.5 py-1 text-xs font-medium text-foreground">
                        {stage}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ))}
          </Section>
        ) : null}

        {overview.automations.length > 0 ? (
          <Section icon={Zap} title={t("summary.automations")}>
            <ul className="space-y-1.5">
              {overview.automations.map((a, i) => (
                <li key={`${a.name}-${i}`} className="flex items-center justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate text-foreground">{a.name}</span>
                  <span
                    className={cn(
                      "shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
                      a.active ? "bg-primary/15 text-primary" : "bg-foreground/8 text-muted-foreground",
                    )}
                  >
                    {a.active ? t("summary.on") : t("summary.off")}
                  </span>
                </li>
              ))}
            </ul>
            {overview.automations.some((a) => !a.active) ? (
              <p className="text-xs leading-relaxed text-muted-foreground">{t("summary.automationsNote")}</p>
            ) : null}
          </Section>
        ) : null}

        {overview.quickReplies.length > 0 ? (
          <Section icon={MessageSquareText} title={t("summary.quickReplies")}>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {overview.quickReplies.slice(0, REPLIES_SHOWN).join(", ")}
              {moreReplies > 0 ? ` ${t("summary.more", { count: moreReplies })}` : ""}
            </p>
          </Section>
        ) : null}

        {overview.calendars.length > 0 ? (
          <Section icon={CalendarDays} title={t("summary.calendars")}>
            <p className="text-sm leading-relaxed text-muted-foreground">{overview.calendars.join(", ")}</p>
          </Section>
        ) : null}

        {overview.hours ? (
          <Section icon={Clock} title={t("summary.hours")}>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t("summary.hoursValue", {
                days: days(overview.hours),
                opens: overview.hours.opens,
                closes: overview.hours.closes,
              })}
              {overview.timezone ? ` · ${zoneLabel(overview.timezone)}` : ""}
            </p>
          </Section>
        ) : null}
      </div>

      {result.aiWarning ? (
        <div className="mt-4">
          <AiWarning>{t("wants.aiWarning")}</AiWarning>
        </div>
      ) : null}

      {level ? (
        <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <ShieldCheck className="size-4 shrink-0 text-primary" aria-hidden />
          <span>{t("summary.privacy", { level: AGENCY_ACCESS_LABEL[level] })}</span>
          <Link href="/settings?tab=agencia" className="font-medium text-primary hover:underline">
            {t("summary.privacyChange")}
          </Link>
        </p>
      ) : null}

      <div className="mt-8">
        <Button size="lg" onClick={onStart} className="w-full sm:w-auto sm:min-w-44">
          {t("summary.start")}
        </Button>
      </div>
    </div>
  );
}
