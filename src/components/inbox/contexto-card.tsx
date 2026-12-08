"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Loader2, RefreshCw, Sparkles, Tag } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { isSituacao, VOLTA_MS, type Situacao } from "@/lib/contexto/situacao";
import { createClient } from "@/lib/supabase/client";

import { ProximaAcao } from "./proxima-acao";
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

interface EtiquetaSugerida {
  id: string;
  name: string;
  color: string;
}

export interface ContextoResposta {
  situacao: Situacao;
  dados: Situacao;
  contexto: ContextoDaIa | null;
  pode_ler: boolean;
  ler: boolean;
  /** The contact, to apply the suggested tag to. */
  contact_id: string | null;
  /** A tag of the CRM the reading suggests, not on the contact yet (090). */
  etiqueta_sugerida: EtiquetaSugerida | null;
}

/** Tells the header chips (and anyone else) that a contact's tags changed. */
export const CONTACT_TAGS_EVENT = "harpium:contact-tags";

function valida(v: unknown): ContextoResposta | null {
  const r = v as Partial<ContextoResposta> | null;
  if (!r || !isSituacao(r.situacao) || !isSituacao(r.dados)) return null;
  return {
    situacao: r.situacao,
    dados: r.dados,
    contexto: r.contexto ?? null,
    pode_ler: Boolean(r.pode_ler),
    ler: Boolean(r.ler),
    contact_id: typeof r.contact_id === "string" ? r.contact_id : null,
    etiqueta_sugerida:
      r.etiqueta_sugerida && typeof r.etiqueta_sugerida.id === "string" ? r.etiqueta_sugerida : null,
  };
}

// v2 (docs/plano-agente-autonomo.md, Fase 3): closed to one line by
// default — the conversation comes first. Whoever opens it keeps it
// open on this device.
const OPEN_KEY = "harpium.inbox.contexto.aberto.v2";

function readOpen(): boolean {
  try {
    return typeof window !== "undefined" && window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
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
  // One line by default; the rest (history, how to treat, the tag
  // suggestion, the next action) opens on a click.
  const [open, setOpen] = useState(() => readOpen());
  // Typing in the reply box closes it again (Fase 3), without changing
  // the choice kept for the next conversation.
  useEffect(() => {
    if (!open) return;
    const onType = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.matches("[data-composer]")) setOpen(false);
    };
    document.addEventListener("input", onType);
    return () => document.removeEventListener("input", onType);
  }, [open]);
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

  // New messages while the conversation is open: ask the server again,
  // a few seconds after the last one (it decides whether to read: the
  // customer came back after 6 hours, tapped a button or wrote 3 times).
  const seen = useRef(lastMessageAt ?? null);
  useEffect(() => {
    const before = seen.current;
    seen.current = lastMessageAt ?? null;
    if (!before || !lastMessageAt || before === lastMessageAt) return;
    const wait = Date.parse(lastMessageAt) - Date.parse(before) >= VOLTA_MS ? 0 : 4000;
    const timer = setTimeout(() => void load(), wait);
    return () => clearTimeout(timer);
  }, [lastMessageAt, load]);

  const [applying, setApplying] = useState(false);
  const applyTag = useCallback(async () => {
    const tag = data?.etiqueta_sugerida;
    const contactId = data?.contact_id;
    if (!tag || !contactId) return;
    setApplying(true);
    try {
      const { error } = await createClient()
        .from("contact_tags")
        .insert({ contact_id: contactId, tag_id: tag.id });
      // Already there (someone was faster): the suggestion is done too.
      if (error && error.code !== "23505") {
        toast.error(t("tagApplyError"));
        return;
      }
      setData((prev) => (prev ? { ...prev, etiqueta_sugerida: null } : prev));
      window.dispatchEvent(new CustomEvent(CONTACT_TAGS_EVENT, { detail: { contactId } }));
      toast.success(t("tagApplied", { name: tag.name }));
    } finally {
      setApplying(false);
    }
  }, [data, t]);

  if (!data) return null;
  const ctx = data.contexto;
  const showsSomething =
    reading || failed || ctx || data.situacao !== "sem_historico" || data.pode_ler;
  if (!showsSomething) return null;

  const more = Boolean(
    ctx?.historico || ctx?.como_tratar || data.etiqueta_sugerida || data.contact_id,
  );
  const ago = ctx
    ? formatDistanceToNow(new Date(ctx.gerado_em), {
        addSuffix: true,
        locale: locale.startsWith("pt") ? ptBR : undefined,
      })
    : null;
  return (
    <div className="border-b border-border bg-card/95 px-3 py-1.5 text-xs sm:px-4">
      <div className="flex items-center gap-2">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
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
            {!open && data.etiqueta_sugerida ? (
              <span className="ml-0.5 size-1.5 rounded-full bg-primary" aria-hidden />
            ) : null}
          </button>
        )}
      </div>
      {open && data.etiqueta_sugerida && !reading && (
        <div className="mt-1.5 flex items-center gap-2 pl-5 text-muted-foreground">
          <span>{t("suggestedTag")}:</span>
          <span
            className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
            style={{
              backgroundColor: `${data.etiqueta_sugerida.color}20`,
              color: data.etiqueta_sugerida.color,
            }}
          >
            {data.etiqueta_sugerida.name}
          </span>
          <button
            type="button"
            onClick={() => void applyTag()}
            disabled={applying}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-primary hover:bg-muted disabled:opacity-60"
            title={t("applyTagHint")}
          >
            {applying ? <Loader2 className="h-3 w-3 animate-spin" /> : <Tag className="h-3 w-3" />}
            {t("applyTag")}
          </button>
        </div>
      )}
      {open && data.contact_id && !reading && (
        <ProximaAcao
          conversationId={conversationId}
          contactId={data.contact_id}
          situacao={data.situacao}
          lastMessageAt={lastMessageAt}
        />
      )}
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
