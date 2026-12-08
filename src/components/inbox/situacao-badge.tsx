"use client";

import { useTranslations } from "next-intl";

import type { Situacao } from "@/lib/contexto/situacao";
import { cn } from "@/lib/utils";

/** One colour per situation; "Sem histórico" is never drawn. */
const COLORS: Record<Situacao, string> = {
  cliente: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  negociacao: "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  quer_ser_cliente: "border-violet-500/40 bg-violet-500/10 text-violet-700 dark:text-violet-300",
  nao_fechou: "border-zinc-400/50 bg-zinc-400/10 text-zinc-600 dark:text-zinc-300",
  outro_assunto: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  sem_historico: "",
};

/** The same colours, solid, for the list's dot. */
const DOTS: Record<Situacao, string> = {
  cliente: "bg-emerald-500",
  negociacao: "bg-sky-500",
  quer_ser_cliente: "bg-violet-500",
  nao_fechou: "bg-zinc-400",
  outro_assunto: "bg-amber-500",
  sem_historico: "",
};

/**
 * Who the person is, as a small pill: Cliente, Em negociação, Quer ser
 * cliente, Não fechou or Outro assunto (088). Nothing for "Sem
 * histórico" — a pill on every new number would be noise.
 */
export function SituacaoBadge({
  situacao,
  className,
  compact = false,
}: {
  situacao: Situacao | null | undefined;
  className?: string;
  /** A dot with the name on hover, for the conversation list (Fase 3). */
  compact?: boolean;
}) {
  const t = useTranslations("Inbox.context");
  if (!situacao || situacao === "sem_historico") return null;
  if (compact) {
    return (
      <span
        className={cn("size-2 shrink-0 rounded-full", DOTS[situacao], className)}
        title={`${t(`situacao.${situacao}`)} — ${t(`situacaoHint.${situacao}`)}`}
        aria-label={t(`situacao.${situacao}`)}
      />
    );
  }
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border px-1.5 py-px text-[10px] font-medium leading-4",
        COLORS[situacao],
        className,
      )}
      title={t(`situacaoHint.${situacao}`)}
    >
      {t(`situacao.${situacao}`)}
    </span>
  );
}
