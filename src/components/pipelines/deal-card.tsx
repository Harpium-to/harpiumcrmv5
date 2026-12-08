"use client";

import Link from "next/link";
import type { Deal, PipelineStage } from "@/types";
import { Calendar, Check, Hourglass, ListTodo, MessageSquare, X } from "lucide-react";
import { formatCurrency } from "@/lib/currency";
import { useTranslations } from "next-intl";
import { useChanceVisible } from "@/hooks/use-radar";
import { daysLabel, type StageAge } from "@/lib/funil/cartao";
import { describeDue } from "@/lib/tasks/due";
import { cn } from "@/lib/utils";

interface DealCardProps {
  deal: Deal;
  stage: PipelineStage | null;
  onEdit: (deal: Deal) => void;
  isOverlay?: boolean;
  /** Days in this stage against its limit (C5). */
  age?: StageAge | null;
  /** The deal's soonest open task (C5). */
  nextTask?: { title: string; due_at: string | null } | null;
  /** The contact's conversation, to open from the card (C5). */
  conversationId?: string | null;
}

function formatDate(dateStr: string) {
  return new Date(dateStr).toLocaleDateString("pt-BR", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function initials(name?: string, fallback?: string) {
  const source = (name || fallback || "?").trim();
  if (!source) return "?";
  return source.charAt(0).toUpperCase();
}

export function DealCard({ deal, stage, onEdit, isOverlay, age, nextTask, conversationId }: DealCardProps) {
  const t = useTranslations("Pipelines.card");
  const contactLabel = deal.contact?.name || deal.contact?.phone || t("noContact");
  const assigneeLabel = deal.assignee?.full_name || null;
  // The Radar's chance of closing (080), only once the history backs it.
  const showChance = useChanceVisible();
  const chance =
    showChance && deal.status !== "won" && deal.status !== "lost" &&
    deal.win_probability_basis === "historico" && typeof deal.win_probability === "number"
      ? Math.round(Number(deal.win_probability) * 100)
      : null;

  const due = nextTask ? describeDue(nextTask.due_at) : null;

  return (
    // A div acting as a button (not a <button>): the card holds a link
    // to the conversation, and a button cannot hold another control.
    <div
      role="button"
      tabIndex={isOverlay ? -1 : 0}
      onClick={(e) => {
        // `onClick` still fires after a non-drag tap because the PointerSensor
        // requires 5px movement before it counts as a drag.
        if (isOverlay) return;
        e.stopPropagation();
        onEdit(deal);
      }}
      onKeyDown={(e) => {
        if (isOverlay || e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onEdit(deal);
        }
      }}
      className={`group relative w-full cursor-pointer rounded-xl border border-border/50 bg-muted/70 pl-4 pr-3 py-3 text-left shadow-sm transition-all ${
        isOverlay
          ? "shadow-xl"
          : "hover:-translate-y-0.5 hover:border-border hover:bg-muted hover:shadow-lg"
      }`}
    >
      {/* 4px left accent bar using stage color */}
      <span
        aria-hidden
        className="absolute left-0 top-0 h-full w-1 rounded-l-xl"
        style={{ backgroundColor: stage?.color ?? "#94a3b8" }}
      />

      <div className="flex items-start justify-between gap-2">
        <h4 className="flex-1 text-sm font-semibold leading-snug text-foreground break-words">
          {deal.title}
        </h4>
        {deal.status === "won" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
            <Check className="h-3 w-3" />
            {t("won")}
          </span>
        )}
        {deal.status === "lost" && (
          <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-semibold text-red-400">
            <X className="h-3 w-3" />
            {t("lost")}
          </span>
        )}
      </div>

      {/* Contact row */}
      <div className="mt-2 flex items-center gap-2">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-[10px] font-semibold text-foreground">
          {/* The contact's WhatsApp picture, when the CRM has it (087). */}
          {deal.contact?.avatar_url ? (
            // A 20px picture from our own bucket: next/image would only add
            // a paid trip through the host's image CDN.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={deal.contact.avatar_url}
              alt=""
              loading="lazy"
              className="h-5 w-5 object-cover"
            />
          ) : (
            initials(deal.contact?.name, deal.contact?.phone)
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{contactLabel}</span>
        {conversationId && !isOverlay ? (
          <Link
            href={`/inbox?c=${conversationId}`}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            title="Abrir a conversa"
            aria-label={`Abrir a conversa com ${contactLabel}`}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-card hover:text-primary focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0"
          >
            <MessageSquare className="h-3.5 w-3.5" />
          </Link>
        ) : null}
      </div>

      {nextTask ? (
        <div
          className={cn(
            "mt-1.5 flex items-center gap-1.5 text-[11px]",
            due?.tone === "overdue" ? "text-red-500" : "text-muted-foreground",
          )}
          title="Próxima tarefa deste negócio"
        >
          <ListTodo className="h-3 w-3 shrink-0" />
          <span className="min-w-0 truncate">{nextTask.title}</span>
          {due ? <span className="shrink-0 opacity-80">· {due.label}</span> : null}
        </div>
      ) : null}

      <div className="mt-2 flex items-center justify-between">
        <span className="flex items-center gap-1.5">
          <span className="text-sm font-bold text-primary">
            {formatCurrency(deal.value, deal.currency)}
          </span>
          {chance !== null && (
            <span
              title="Chance de fechar, pelo histórico deste CRM (Radar)"
              className={`rounded-full px-1.5 py-px text-[10px] font-semibold ${
                chance >= 60
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : chance >= 30
                    ? "bg-amber-400/15 text-amber-700 dark:text-amber-300"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              {chance}%
            </span>
          )}
        </span>
        {deal.expected_close_date && (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            <Calendar className="h-3 w-3" />
            {formatDate(deal.expected_close_date)}
          </span>
        )}
      </div>

      {/* How long in the stage and who owns it: on hover, unless the deal
          is stuck (Fase 3b — the card shows what matters first). */}
      {age || assigneeLabel ? (
        <div
          className={cn(
            "mt-2 flex items-center justify-between gap-2",
            !age?.stale && !isOverlay && "[@media(hover:hover)]:hidden group-hover:flex group-focus-visible:flex",
          )}
        >
          {age ? (
            <span
              title={
                age.stale
                  ? `Parado: está nesta etapa há ${age.days} dias, o limite é ${age.limit}`
                  : `Nesta etapa ${daysLabel(age.days)} (limite: ${age.limit} dias)`
              }
              className={cn(
                "inline-flex items-center gap-1 rounded-full px-1.5 py-px text-[10px] font-medium",
                age.stale
                  ? "bg-red-500/15 text-red-600 dark:text-red-400"
                  : "text-muted-foreground",
              )}
            >
              <Hourglass className="h-3 w-3" />
              {daysLabel(age.days)}
            </span>
          ) : (
            <span />
          )}
          {assigneeLabel ? (
            <span
              title={assigneeLabel}
              className="flex h-5 w-5 items-center justify-center rounded-full bg-primary/15 text-[10px] font-semibold text-primary"
            >
              {initials(assigneeLabel)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
