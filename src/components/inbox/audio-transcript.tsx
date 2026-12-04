"use client";

import { useState } from "react";
import { Captions, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { useCan } from "@/hooks/use-can";
import type { Message } from "@/types";

/**
 * A received audio as text (C7, migration 095): the text under the
 * player, or "Transcrever" to make it with the CRM's OpenAI key. The
 * text is stored on the message, so the whole team sees it (Realtime
 * brings it to the others) and the search finds it.
 */
export function AudioTranscript({ message }: { message: Message }) {
  const canAct = useCan("send-messages");
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  // Before 095 the column is not there: nothing to offer.
  if (!("transcript" in message)) return null;
  const shown = message.transcript ?? text;

  if (shown) {
    return (
      <p className="mt-1 max-w-60 whitespace-pre-wrap break-words border-l-2 border-current/20 pl-2 text-xs italic opacity-90">
        <span className="not-italic font-medium opacity-70">Transcrição: </span>
        {shown}
      </p>
    );
  }

  if (!canAct || message.content_type !== "audio" || !message.media_url) return null;

  const run = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const res = await fetch(`/api/messages/${message.id}/transcribe`, { method: "POST" });
      const json = (await res.json().catch(() => ({}))) as { transcript?: string; error?: string };
      if (!res.ok || !json.transcript) {
        const why = json.error ?? "Não consegui transcrever.";
        setFailed(why);
        toast.error(why);
        return;
      }
      setText(json.transcript);
    } catch {
      setFailed("Não consegui transcrever.");
    } finally {
      setBusy(false);
    }
  };

  const error = failed ?? message.transcript_error ?? null;

  return (
    <div className="mt-1 flex max-w-60 flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-medium opacity-80 hover:bg-black/5 hover:opacity-100 disabled:opacity-50 dark:hover:bg-white/10"
        title="Transformar o áudio em texto (usa a chave da OpenAI do CRM)"
      >
        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Captions className="h-3 w-3" />}
        {busy ? "Transcrevendo…" : error ? "Tentar de novo" : "Transcrever"}
      </button>
      {error && !busy ? <span className="opacity-70">{error}</span> : null}
    </div>
  );
}
