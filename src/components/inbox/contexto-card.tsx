"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, RefreshCw, Sparkles } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useLocale, useTranslations } from "next-intl";

import { isSituacao, VOLTA_MS, type Situacao } from "@/lib/contexto/situacao";

import { SituacaoBadge } from "./situacao-badge";

// ============================================================
// "Contexto" at the top of a conversation (088): who the person is
// (Cliente, Em negociação, Quer ser cliente…) and, when the CRM has
// its AI on, what they want now, their history and how to treat them.
//
// Opening the conversation shows what is stored (spends nothing). The
// AI reads it by itself only when it was never read, the deals changed
// since, or the customer came back after 6 hours — the server decides
// (`ler`). "Atualizar" reads it again on demand.
// ============================================================

interface ContextoDaIa {
  situacao: Situacao;
  assunto: string | null;
  historico: string | null;
  como_tratar: string | null;
  gerado_em: string;
}

export interface ContextoResposta {
  situacao: Situacao;
  dados: Situacao;
  contexto: ContextoDaIa | null;
  pode_ler: boolean;
  ler: boolean;
}

function valida(v: unknown): ContextoResposta | null {
  const r = v as Partial<ContextoResposta> | null;
  if (!r || !isSituacao(r.situacao) || !isSituacao(r.dados)) return null;
  return {
    situacao: r.situacao,
    dados: r.dados,
    contexto: r.contexto ?? null,
    pode_ler: Boolean(r.pode_ler),
    ler: Boolean(r.ler),
  };
}

const OPEN_KEY = "harpium.inbox.contexto.aberto";

function readOpen(): boolean {
  try {
    return typeof window === "undefined" || window.localStorage.getItem(OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeOpen(value: boolean) {
  try {
    window.localStorage.setItem(OPEN_KEY, value ? "1" : "0");
  } catch {
    // private window / blocked storage: the choice just isn't remembered
  }
}

export function ContextoCard({
  conversationId,
  lastMessageAt,
  onSituacao,
}: {
  conversationId: string;
  /** The conversation's newest message: a jump of 6 hours means the customer came back. */
  lastMessageAt?: string | null;
  /** The list's pill follows what this card learns. */
  onSituacao?: (conversationId: string, situacao: Situacao) => void;
}) {
  const t = useTranslations("Inbox.context");
  const locale = useLocale();
  const [data, setData] = useState<ContextoResposta | null>(null);
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  // Open by default: "Como tratar" is the part that changes the answer.
  // Whoever closes it keeps it closed on this device.
  const [open, setOpen] = useState(() => readOpen());
  const report = useRef(onSituacao);
  useEffect(() => {
    report.current = onSituacao;
  }, [onSituacao]);

  const show = useCallback(
    (next: ContextoResposta) => {
      setData(next);
      report.current?.(conversationId, next.situacao);
    },
    [conversationId],
  );

  const read = useCallback(
    async (force: boolean) => {
      setReading(true);
      setFailed(false);
      try {
        const res = await fetch(`/api/conversations/${conversationId}/contexto`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ force }),
        });
        const next = res.ok ? valida(await res.json()) : null;
        if (next) show(next);
        else setFailed(true);
      } catch {
        setFailed(true);
      } finally {
        setReading(false);
      }
    },
    [conversationId, show],
  );

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/conversations/${conversationId}/contexto`, { cache: "no-store" });
      const next = res.ok ? valida(await res.json()) : null;
      if (!next) return;
      show(next);
      if (next.ler) void read(false);
    } catch {
      // No card is better than a broken one.
    }
  }, [conversationId, read, show]);

  useEffect(() => {
    void load();
  }, [load]);

  // The customer came back after a long pause while the conversation is
  // open: ask the server again (it decides whether to read).
  const seen = useRef(lastMessageAt ?? null);
  useEffect(() => {
    const before = seen.current;
    seen.current = lastMessageAt ?? null;
    if (!before || !lastMessageAt) return;
    if (Date.parse(lastMessageAt) - Date.parse(before) >= VOLTA_MS) void load();
  }, [lastMessageAt, load]);

  if (!data) return null;
  const ctx = data.contexto;
  const showsSomething =
    reading || failed || ctx || data.situacao !== "sem_historico" || data.pode_ler;
  if (!showsSomething) return null;

  const more = Boolean(ctx?.historico || ctx?.como_tratar);
  const ago = ctx
    ? formatDistanceToNow(new Date(ctx.gerado_em), {
        addSuffix: true,
        locale: locale.startsWith("pt") ? ptBR : undefined,
      })
    : null;
  return (
    <div className="border-b border-border bg-card/95 px-3 py-2 text-xs sm:px-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="shrink-0 font-medium text-foreground">{t("title")}</span>
        <SituacaoBadge situacao={data.situacao} />
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {reading ? (
            <span className="inline-flex items-center gap-1">
              <Loader2 className="h-3 w-3 animate-spin" />
              {t("reading")}
            </span>
          ) : failed ? (
            t("error")
          ) : ctx?.assunto ? (
            <span className="text-foreground">{ctx.assunto}</span>
          ) : !ctx && data.situacao !== "sem_historico" ? (
            t("fromData")
          ) : null}
        </span>
        {data.pode_ler && !reading && (
          <button
            type="button"
            onClick={() => void read(true)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={ctx ? t("refreshHint") : t("readHint")}
          >
            <RefreshCw className="h-3 w-3" />
            <span className="hidden sm:inline">{ctx ? t("refresh") : t("read")}</span>
          </button>
        )}
        {more && (
          <button
            type="button"
            onClick={() =>
              setOpen((v) => {
                writeOpen(!v);
                return !v;
              })
            }
            className="inline-flex shrink-0 items-center rounded-md p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-expanded={open}
            aria-label={open ? t("showLess") : t("showMore")}
            title={open ? t("showLess") : t("showMore")}
          >
            {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        )}
      </div>
      {open && ctx && (
        <dl className="mt-1.5 space-y-1 pl-5 text-muted-foreground">
          {ctx.historico && (
            <div>
              <dt className="inline font-medium text-foreground">{t("history")}: </dt>
              <dd className="inline">{ctx.historico}</dd>
            </div>
          )}
          {ctx.como_tratar && (
            <div>
              <dt className="inline font-medium text-foreground">{t("howToTreat")}: </dt>
              <dd className="inline">{ctx.como_tratar}</dd>
            </div>
          )}
          {ago && <p className="text-[10px] opacity-80">{t("readAgo", { ago })}</p>}
        </dl>
      )}
    </div>
  );
}
