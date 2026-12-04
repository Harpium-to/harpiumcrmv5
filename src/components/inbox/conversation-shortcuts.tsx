"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { Info, LayoutTemplate, Loader2, Zap } from "lucide-react";
import { useTranslations } from "next-intl";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { QUICK_REPLY_VARIABLES } from "@/lib/quick-replies/variables";
import { cn } from "@/lib/utils";
import type { QuickReply } from "@/types";

import { QuickReplyLine } from "./quick-reply-picker";

// ============================================================
// The conversation's keyboard help (the "Atalhos" under the box, or
// ⌘/ / Ctrl+/) and the "/" quick-reply list above the box.
// ============================================================

const noSubscribe = () => () => {};

/** "⌘" on a Mac, "Ctrl" elsewhere (and while rendering on the server). */
export function useModKey(): string {
  return useSyncExternalStore(
    noSubscribe,
    () => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl"),
    () => "Ctrl",
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[1.5rem] items-center justify-center rounded border border-border bg-muted px-1.5 py-0.5 font-sans text-[11px] font-medium text-foreground">
      {children}
    </kbd>
  );
}

export function ConversationShortcuts({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Inbox.composer");
  const mod = useModKey();

  const rows: { keys: ReactNode; label: string }[] = [
    { keys: <Kbd>Enter</Kbd>, label: t("kSend") },
    {
      keys: (
        <>
          <Kbd>Shift</Kbd> + <Kbd>Enter</Kbd>
        </>
      ),
      label: t("kNewLine"),
    },
    {
      keys: (
        <>
          <Kbd>/</Kbd> {t("kSlashWhere")}
        </>
      ),
      label: t("kSlash"),
    },
    { keys: <Kbd>Esc</Kbd>, label: t("kEsc") },
    {
      keys: (
        <>
          <Kbd>{mod}</Kbd> + <Kbd>/</Kbd>
        </>
      ),
      label: t("kList"),
    },
    {
      keys: (
        <>
          <Kbd>{mod}</Kbd> + <Kbd>J</Kbd>
        </>
      ),
      label: t("kHarpi"),
    },
    // Fora da caixa de texto (C2).
    {
      keys: (
        <>
          <Kbd>J</Kbd> / <Kbd>K</Kbd>
        </>
      ),
      label: t("kNextPrev"),
    },
    { keys: <Kbd>P</Kbd>, label: t("kTake") },
    { keys: <Kbd>E</Kbd>, label: t("kClose") },
    { keys: <Kbd>N</Kbd>, label: t("kNote") },
  ];

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        className="inline-flex shrink-0 items-center gap-1 rounded px-1 text-[10px] text-muted-foreground hover:text-foreground"
        title={t("shortcutsOpen", { keys: `${mod} /` })}
      >
        <Info className="h-3 w-3" />
        {t("shortcuts")}
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={8} className="w-80 p-0">
        <div className="border-b border-border px-4 py-3">
          <p className="text-sm font-semibold text-foreground">{t("shortcutsTitle")}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">{t("kOutsideBox")}</p>
        </div>
        <table className="w-full text-xs">
          <tbody>
            {rows.map((row) => (
              <tr key={row.label} className="border-b border-border/60 last:border-0">
                <td className="whitespace-nowrap py-2 pl-4 pr-3 text-muted-foreground">{row.keys}</td>
                <td className="py-2 pr-4 text-foreground">{row.label}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="space-y-2 border-t border-border px-4 py-3">
          <p className="text-xs text-muted-foreground">{t("quickRepliesVars")}</p>
          <div className="flex flex-wrap gap-1">
            {QUICK_REPLY_VARIABLES.map((v) => (
              <code key={v} className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-foreground">
                {`{{${v}}}`}
              </code>
            ))}
          </div>
          <div className="flex flex-col gap-1 pt-1">
            <Link
              href="/settings?tab=quick-replies"
              onClick={() => onOpenChange(false)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
            >
              <Zap className="h-3.5 w-3.5" />
              {t("configureQuickReplies")}
            </Link>
            <Link
              href="/settings?tab=templates"
              onClick={() => onOpenChange(false)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-primary hover:underline"
            >
              <LayoutTemplate className="h-3.5 w-3.5" />
              {t("whatsappTemplates")}
            </Link>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** The "/" search: matching quick replies, right above the box. */
export function SlashQuickReplies({
  query,
  items,
  total,
  loading,
  highlight,
  onHighlight,
  onPick,
}: {
  query: string;
  /** The matches, best first. */
  items: QuickReply[];
  /** How many quick replies the CRM has at all. */
  total: number;
  loading: boolean;
  highlight: number;
  onHighlight: (index: number) => void;
  onPick: (qr: QuickReply) => void;
}) {
  const t = useTranslations("Inbox.composer");

  return (
    <div
      role="listbox"
      aria-label={t("quickReplies")}
      className="absolute inset-x-0 bottom-full z-20 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-lg"
    >
      <div className="flex items-center gap-1.5 border-b border-border px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
        <Zap className="h-3 w-3 text-primary" />
        {t("quickReplies")}
      </div>
      <div className="max-h-72 overflow-y-auto p-1">
        {loading && items.length === 0 ? (
          <div className="flex justify-center py-4">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
          </div>
        ) : items.length === 0 ? (
          <div className="px-3 py-3 text-xs text-muted-foreground">
            {total === 0 ? t("slashNone") : t("slashEmpty", { query })}{" "}
            <Link href="/settings?tab=quick-replies" className="font-medium text-primary hover:underline">
              {t("slashCreate")}
            </Link>
          </div>
        ) : (
          items.map((qr, index) => (
            <button
              key={qr.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              // Keep the box focused: the pick happens on click, the
              // caret stays where the agent was typing.
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHighlight(index)}
              onClick={() => onPick(qr)}
              className={cn(
                "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left",
                index === highlight ? "bg-muted" : "hover:bg-muted/60",
              )}
            >
              <QuickReplyLine qr={qr} />
            </button>
          ))
        )}
      </div>
      <div className="border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground">
        {t("slashHint")}
      </div>
    </div>
  );
}
