"use client";

import { useMemo } from "react";
import type { Deal, PipelineStage } from "@/types";
import {
  ChevronRight,
  DollarSign,
  TrendingUp,
  Target,
  BarChart3,
  Trophy,
  XCircle,
  Info,
  MessageCircleX,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAuth } from "@/hooks/use-auth";
import { useLembrarAberto } from "@/hooks/use-lembrar-aberto";
import { formatCurrency } from "@/lib/currency";
import { lostReasonReport } from "@/lib/funil/cartao";
import { useTranslations } from "next-intl";

interface PipelineAnalyticsProps {
  stages: PipelineStage[];
  deals: Deal[];
}

/**
 * Weighted pipeline value: value × per-stage probability.
 * First stage ≈ 10%, stages interpolate up to 90% before the final stage,
 * final stage (Won) = 100%. Lost deals excluded.
 */
function computeStageProbability(
  stage: PipelineStage,
  sortedStages: PipelineStage[],
): number {
  const n = sortedStages.length;
  if (n <= 1) return 1;
  const index = sortedStages.findIndex((s) => s.id === stage.id);
  if (index < 0) return 0;
  if (index === n - 1) return 1;
  const slots = n - 1;
  if (slots <= 1) return 0.1;
  const t = index / (slots - 1);
  return 0.1 + t * (0.9 - 0.1);
}

export function PipelineAnalytics({ stages, deals }: PipelineAnalyticsProps) {
  const t = useTranslations("Pipelines.analytics");
  const { defaultCurrency } = useAuth();
  const sortedStages = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  const stats = useMemo(() => {
    const active = deals.filter((d) => d.status !== "lost");
    const openDeals = active.filter((d) => d.status !== "won");

    const totalCount = active.length;
    const totalValue = active.reduce((sum, d) => sum + Number(d.value || 0), 0);
    const avgValue = totalCount > 0 ? totalValue / totalCount : 0;

    const stageById = new Map(sortedStages.map((s) => [s.id, s]));
    const weightedValue = openDeals.reduce((sum, d) => {
      const stage = stageById.get(d.stage_id);
      if (!stage) return sum;
      const prob = computeStageProbability(stage, sortedStages);
      return sum + Number(d.value || 0) * prob;
    }, 0);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const thisMonth = (d: Deal) => {
      const ts = d.updated_at ?? d.created_at;
      return ts ? new Date(ts) >= monthStart : false;
    };
    const wonThisMonth = deals.filter(
      (d) => d.status === "won" && thisMonth(d),
    ).length;
    const lostThisMonth = deals.filter(
      (d) => d.status === "lost" && thisMonth(d),
    ).length;

    return {
      totalCount,
      totalValue,
      avgValue,
      weightedValue,
      wonThisMonth,
      lostThisMonth,
    };
  }, [deals, sortedStages]);

  const lostReasons = useMemo(() => lostReasonReport(deals), [deals]);
  // One line until someone asks for the rest (Fase 3b): the board is
  // the main thing on this screen.
  const [aberto, alternar] = useLembrarAberto("funil.numeros");

  return (
    <TooltipProvider>
      <div className="rounded-xl border border-border bg-card/60">
        <button
          type="button"
          onClick={alternar}
          aria-expanded={aberto}
          className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-left text-sm transition-colors hover:bg-foreground/5"
        >
          <ChevronRight
            className={`h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 ${aberto ? "rotate-90" : ""}`}
          />
          <span className="font-medium text-foreground">
            {t("summaryDeals", { count: stats.totalCount })}
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="font-semibold text-primary">
            {formatCurrency(stats.totalValue, defaultCurrency)}
          </span>
          <span className="text-muted-foreground">·</span>
          <span className="text-muted-foreground">
            {t("summaryWon", { count: stats.wonThisMonth })}
          </span>
          <span className="ml-auto text-xs text-muted-foreground">
            {aberto ? t("hideDetails") : t("showDetails")}
          </span>
        </button>
        {aberto ? (
          <div className="motion-enter space-y-3 border-t border-border p-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
              <Metric
                icon={<BarChart3 className="h-4 w-4 text-muted-foreground" />}
                label={t("totalDeals")}
                value={String(stats.totalCount)}
                tooltip={t("totalDealsTooltip")}
                t={t}
              />
              <Metric
                icon={<DollarSign className="h-4 w-4 text-primary" />}
                label={t("pipelineValue")}
                value={formatCurrency(stats.totalValue, defaultCurrency)}
                tooltip={t("pipelineValueTooltip")}
                t={t}
              />
              <Metric
                icon={<Target className="h-4 w-4 text-blue-400" />}
                label={t("avgDealSize")}
                value={formatCurrency(stats.avgValue, defaultCurrency)}
                tooltip={t("avgDealSizeTooltip")}
                t={t}
              />
              <Metric
                icon={<TrendingUp className="h-4 w-4 text-purple-400" />}
                label={t("weightedValue")}
                value={formatCurrency(stats.weightedValue, defaultCurrency)}
                tooltip={t("weightedValueTooltip")}
                t={t}
              />
              <Metric
                icon={<Trophy className="h-4 w-4 text-primary" />}
                label={t("wonThisMonth")}
                value={String(stats.wonThisMonth)}
                tooltip={t("wonThisMonthTooltip")}
                t={t}
              />
              <Metric
                icon={<XCircle className="h-4 w-4 text-red-400" />}
                label={t("lostThisMonth")}
                value={String(stats.lostThisMonth)}
                tooltip={t("lostThisMonthTooltip")}
                t={t}
              />
            </div>
            {lostReasons.length > 0 ? (
              <LostReasons reasons={lostReasons} currency={defaultCurrency} />
            ) : null}
          </div>
        ) : null}
      </div>
    </TooltipProvider>
  );
}

/** "Por que perdemos" (C5): the lost deals by reason, most frequent first. */
function LostReasons({
  reasons,
  currency,
}: {
  reasons: ReturnType<typeof lostReasonReport>;
  currency: string;
}) {
  const top = reasons.slice(0, 6);
  const max = Math.max(...top.map((r) => r.count), 1);
  const total = reasons.reduce((sum, r) => sum + r.count, 0);
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        <MessageCircleX className="h-4 w-4 text-red-400" />
        <span>Por que perdemos</span>
        <span className="ml-auto normal-case tracking-normal">
          {total} {total === 1 ? "negócio perdido" : "negócios perdidos"}
        </span>
      </div>
      <ul className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {top.map((r) => (
          <li key={r.reason} className="min-w-0">
            <div className="flex items-baseline gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate text-foreground" title={r.reason}>
                {r.reason}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {r.count} · {formatCurrency(r.value, currency)}
              </span>
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-border">
              <div
                className="h-full rounded-full bg-red-400/70"
                style={{ width: `${Math.round((r.count / max) * 100)}%` }}
              />
            </div>
          </li>
        ))}
      </ul>
      {reasons.length > top.length ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          E mais {reasons.length - top.length} {reasons.length - top.length === 1 ? "motivo" : "motivos"}.
        </p>
      ) : null}
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
  tooltip,
  t,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tooltip: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  t: any;
}) {
  return (
    <div className="rounded-lg bg-muted/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon}
        <span>{label}</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                aria-label={t("howCalculated", { label })}
                className="ml-auto text-muted-foreground hover:text-foreground focus:outline-none"
              />
            }
          >
            <Info className="h-3 w-3" />
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-xs text-left">
            {tooltip}
          </TooltipContent>
        </Tooltip>
      </div>
      <p className="mt-1 text-base font-semibold text-foreground">{value}</p>
    </div>
  );
}
