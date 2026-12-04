"use client";

import { useEffect, useState } from "react";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { Loader2, Search, X } from "lucide-react";

import { likePattern, snippet } from "@/lib/inbox/busca";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

interface Hit {
  id: string;
  content_text: string;
  created_at: string;
  sender_type: string;
}

/**
 * "Buscar nesta conversa" (C2): what was said, by text, newest first.
 * Picking a result scrolls the thread to it. Read on the server, so it
 * also finds what the thread has not loaded.
 */
export function ThreadSearch({
  conversationId,
  onPick,
  onClose,
}: {
  conversationId: string;
  onPick: (messageId: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const term = q.trim();

  useEffect(() => {
    if (term.length < 2) return;
    let alive = true;
    const timer = setTimeout(() => {
      setLoading(true);
      const db = createClient();
      const pattern = likePattern(term);
      const query = (withTranscript: boolean) =>
        db
          .from("messages")
          .select(withTranscript ? "id, content_text, transcript, created_at, sender_type" : "id, content_text, created_at, sender_type")
          .eq("conversation_id", conversationId)
          .or(
            withTranscript
              ? `content_text.ilike.${pattern},transcript.ilike.${pattern}`
              : `content_text.ilike.${pattern}`,
          )
          .order("created_at", { ascending: false })
          .limit(50);
      // Audio transcripts too (095); before it, the text only.
      void query(true)
        .then(async (res) => (res.error ? query(false) : res))
        .then(({ data, error }) => {
          if (!alive) return;
          setLoading(false);
          const rows = error ? [] : ((data ?? []) as unknown as (Hit & { transcript?: string | null })[]);
          setHits(
            rows.map((r) => ({
              ...r,
              content_text:
                r.content_text && r.content_text.toLowerCase().includes(term.toLowerCase())
                  ? r.content_text
                  : r.transcript
                    ? `🎤 ${r.transcript}`
                    : r.content_text,
            })),
          );
        });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [conversationId, term]);

  const shown = term.length < 2 ? null : hits;

  return (
    <div className="relative z-20 border-b border-border bg-card px-3 py-2">
      <div className="flex items-center gap-2">
        <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Buscar nesta conversa"
          aria-label="Buscar nesta conversa"
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
        />
        {loading ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" /> : null}
        {shown ? (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {shown.length === 50 ? "50+" : shown.length}{" "}
            {shown.length === 1 ? "resultado" : "resultados"}
          </span>
        ) : null}
        <button
          type="button"
          onClick={onClose}
          aria-label="Fechar a busca"
          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {shown && shown.length > 0 ? (
        <ul className="mt-2 max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
          {shown.map((h) => {
            const s = snippet(h.content_text, term);
            return (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => onPick(h.id)}
                  className="flex w-full items-start gap-3 px-3 py-2 text-left hover:bg-muted"
                >
                  <span className="w-24 shrink-0 text-[11px] text-muted-foreground">
                    {format(new Date(h.created_at), "dd/MM/yy HH:mm", { locale: ptBR })}
                    <span className="block">{h.sender_type === "customer" ? "Cliente" : "Equipe"}</span>
                  </span>
                  <span className="min-w-0 flex-1 break-words text-xs text-foreground">
                    {s.before}
                    <mark className={cn("rounded bg-amber-200 px-0.5 text-amber-950", !s.match && "hidden")}>
                      {s.match}
                    </mark>
                    {s.after}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : shown && !loading ? (
        <p className="mt-2 text-xs text-muted-foreground">Nada encontrado com “{term}”.</p>
      ) : null}
    </div>
  );
}
