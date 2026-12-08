"use client";

import { useEffect, useState } from "react";
import { Hand, Loader2, Sparkles, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { useNow } from "@/hooks/use-now";
import { createClient } from "@/lib/supabase/client";

// ============================================================
// The AI reply on its way, in the conversation (090, Fase 4):
//
//   "Vendas está escrevendo…"            while the model thinks
//   the text + "Envia em 5 s"            while it waits, with
//     [Cancelar] [Assumir]               Cancelar: it does not go, the AI
//                                        stays on; Assumir: it does not
//                                        go, the AI pauses, and the
//                                        conversation is yours
//
// Read in real time from `ai_pending_replies`; renders nothing on a
// database without 090 or when no reply is on its way.
// ============================================================

type OpenStatus = "writing" | "waiting" | "sending";

export interface PendingRow {
  id: string;
  status: string;
  agent_name: string | null;
  parts: string[] | null;
  send_at: string | null;
  created_at: string;
}

const OPEN: readonly string[] = ["writing", "waiting", "sending"];

/** Past this, a row still open belongs to a call that died: not shown. */
const STALE_MS = 2 * 60_000;

export function AiPendingReply({
  conversationId,
  onTakenOver,
}: {
  conversationId: string;
  /** After "Assumir": the conversation is the caller's now. */
  onTakenOver?: () => void;
}) {
  // Keyed by conversation so switching threads never shows another's.
  const [state, setState] = useState<{ conversationId: string; row: PendingRow | null } | null>(null);
  const [busy, setBusy] = useState<"cancel" | "take_over" | null>(null);
  const now = useNow(500);

  useEffect(() => {
    let alive = true;
    const supabase = createClient();

    const take = (row: PendingRow) => {
      if (!alive) return;
      setState((prev) => {
        const cur = prev?.conversationId === conversationId ? prev.row : null;
        if (!OPEN.includes(row.status)) {
          // A reply that ended: gone, unless a newer one is showing.
          return cur && cur.id !== row.id ? prev : { conversationId, row: null };
        }
        if (cur && cur.id !== row.id && row.created_at < cur.created_at) return prev;
        return { conversationId, row };
      });
    };

    supabase
      .from("ai_pending_replies")
      .select("id, status, agent_name, parts, send_at, created_at")
      .eq("conversation_id", conversationId)
      .in("status", OPEN as string[])
      .order("created_at", { ascending: false })
      .limit(1)
      .then(({ data, error }) => {
        // No table (before 090), or nothing on its way.
        if (error) return;
        const row = (data as PendingRow[] | null)?.[0];
        if (row) take(row);
      });

    const channel = supabase
      .channel(`ai-pending:${conversationId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "ai_pending_replies",
          filter: `conversation_id=eq.${conversationId}`,
        },
        (payload) => {
          if (payload.eventType === "DELETE") return;
          take(payload.new as PendingRow);
        },
      )
      .subscribe();

    return () => {
      alive = false;
      supabase.removeChannel(channel);
    };
  }, [conversationId]);

  const row = state?.conversationId === conversationId ? state.row : null;
  if (!row) return null;

  const act = async (action: "cancel" | "take_over") => {
    setBusy(action);
    try {
      const res = await fetch(`/api/ai/pending/${row.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(body.error ?? "Não consegui cancelar a resposta.");
        return;
      }
      setState({ conversationId, row: null });
      if (action === "take_over") {
        onTakenOver?.();
        toast.success("A resposta não foi enviada. A conversa agora é sua e a IA pausou.");
      } else {
        toast.success("Resposta cancelada. A IA continua ligada na conversa.");
      }
    } catch {
      toast.error("Falha de rede. Tente de novo.");
    } finally {
      setBusy(null);
    }
  };

  return <PendingReplyView row={row} now={now} busy={busy} onAct={(a) => void act(a)} />;
}

/** What the conversation shows for one reply on its way. */
export function PendingReplyView({
  row,
  now,
  busy,
  onAct,
}: {
  row: PendingRow;
  now: number;
  busy: "cancel" | "take_over" | null;
  onAct: (action: "cancel" | "take_over") => void;
}) {
  const status = row.status as OpenStatus;
  const startedAt = Date.parse(row.created_at);
  const sendAt = row.send_at ? Date.parse(row.send_at) : null;
  if (status === "writing" && now - startedAt > STALE_MS) return null;
  if (status === "waiting" && sendAt !== null && now - sendAt > STALE_MS) return null;

  const who = row.agent_name?.trim() || "A IA";

  if (status !== "waiting") {
    return (
      <div data-ai-pending className="flex items-center gap-2 border-t border-border bg-card/60 px-4 py-1.5 text-xs text-muted-foreground motion-enter" aria-live="polite">
        <Sparkles className="size-3.5 text-primary" />
        <span>
          {status === "sending" ? `${who} está enviando…` : `${who} está escrevendo`}
        </span>
        {status === "writing" ? <TypingDots /> : <Loader2 className="size-3 animate-spin" />}
      </div>
    );
  }

  const seconds = sendAt === null ? 0 : Math.max(0, Math.ceil((sendAt - now) / 1000));
  const parts = (row.parts ?? []).filter((p) => p.trim());

  return (
    <div data-ai-pending className="border-t border-border bg-card/60 px-4 py-2.5 motion-enter" aria-live="polite">
      <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
        <Sparkles className="size-3.5 text-primary" />
        <span className="font-medium text-foreground">{who} vai responder</span>
        <span>· {seconds > 0 ? `envia em ${seconds} s` : "enviando…"}</span>
      </div>
      <div className="flex flex-col items-end gap-1">
        {parts.map((part, i) => (
          <p
            key={i}
            className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm border border-dashed border-primary/40 bg-primary/5 px-3 py-1.5 text-sm text-foreground"
          >
            {part}
          </p>
        ))}
      </div>
      <div className="mt-2 flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy !== null || seconds === 0}
          onClick={() => onAct("cancel")}
          title="A mensagem não sai e a IA continua ligada nesta conversa"
        >
          {busy === "cancel" ? <Loader2 className="size-3.5 animate-spin" /> : <X className="size-3.5" />}
          Cancelar
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={busy !== null || seconds === 0}
          onClick={() => onAct("take_over")}
          title="A mensagem não sai, a IA pausa nesta conversa e ela fica com você"
        >
          {busy === "take_over" ? <Loader2 className="size-3.5 animate-spin" /> : <Hand className="size-3.5" />}
          Assumir
        </Button>
      </div>
    </div>
  );
}

function TypingDots() {
  return (
    <span className="inline-flex gap-0.5" aria-hidden>
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="size-1 animate-bounce rounded-full bg-muted-foreground"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}
