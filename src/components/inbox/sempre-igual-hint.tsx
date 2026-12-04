"use client";

import { useEffect, useState } from "react";
import { Loader2, X, Zap } from "lucide-react";
import { toast } from "sonner";

import { useCan } from "@/hooks/use-can";
import { isRepeatedText } from "@/lib/inbox/sempre-igual";
import { createClient } from "@/lib/supabase/client";

interface Repeated {
  id: string;
  text: string;
  times: number;
}

/**
 * "Você digita isso sempre" (C7): when someone types — or just sent —
 * the message A4 found the team writing the same way again and again,
 * a chip offers to keep it as a quick reply, there and then.
 * Before 093 (no suggestions table) it stays out of the way.
 */
export function SempreIgualHint({ text, lastSent }: { text: string; lastSent: string | null }) {
  const canAct = useCan("send-messages");
  const [repeated, setRepeated] = useState<Repeated | null>(null);
  const [closed, setClosed] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!canAct) return;
    let alive = true;
    void createClient()
      .from("automation_suggestions")
      .select("id, amount, details")
      .eq("kind", "quick_reply")
      .eq("status", "new")
      .limit(1)
      .then(({ data, error }) => {
        if (!alive || error) return;
        const row = (data?.[0] ?? null) as
          | { id: string; amount: number; details: { text?: unknown } | null }
          | null;
        const body = typeof row?.details?.text === "string" ? row.details.text : "";
        if (row && body.trim()) setRepeated({ id: row.id, text: body, times: row.amount });
      });
    return () => {
      alive = false;
    };
  }, [canAct]);

  if (!repeated || closed) return null;
  if (!isRepeatedText(text, repeated.text) && !isRepeatedText(lastSent, repeated.text)) return null;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/automations/suggestions/${repeated.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "accept" }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        toast.error(json.error ?? "Não consegui salvar a resposta rápida.");
        // Decided elsewhere in the meantime: nothing more to offer.
        if (res.status === 404 || res.status === 409) setClosed(true);
        return;
      }
      toast.success("Salva nas respostas rápidas. Da próxima vez, digite / e escolha.");
      setClosed(true);
    } catch {
      toast.error("Não consegui salvar a resposta rápida.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mb-2 flex items-center gap-2 rounded-lg bg-primary/10 px-3 py-1.5 text-xs">
      <Zap className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
      <span className="min-w-0 flex-1 text-foreground">
        {repeated.times > 1
          ? `A equipe já escreveu essa mensagem ${repeated.times} vezes.`
          : "A equipe escreve essa mensagem sempre igual."}
      </span>
      <button
        type="button"
        onClick={() => void save()}
        disabled={saving}
        className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
      >
        {saving ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        Salvar como resposta rápida
      </button>
      <button
        type="button"
        onClick={() => setClosed(true)}
        aria-label="Agora não"
        title="Agora não"
        className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
