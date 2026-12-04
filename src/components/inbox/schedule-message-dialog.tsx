"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAuth } from "@/hooks/use-auth";
import { parseCustomSnooze, snoozeOptions } from "@/lib/inbox/estado";
import { announceScheduledChanged } from "@/lib/scheduled/eventos";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";

/** "2026-12-05T09:00" for a datetime-local input, in local time. */
function localInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * "Agendar envio" from the inbox (C2): the composer's text goes out at
 * a set time, by the same scheduler as the extension's (064). Optionally
 * a follow-up: skipped if the customer writes first. Mounted on open,
 * so it starts from what was typed.
 */
export function ScheduleMessageDialog({
  conversationId,
  initialText,
  onClose,
  onScheduled,
}: {
  conversationId: string;
  initialText: string;
  onClose: () => void;
  /** After it is saved — the composer empties its box. */
  onScheduled: () => void;
}) {
  const { user } = useAuth();
  const [now] = useState(() => new Date());
  const [text, setText] = useState(initialText);
  const [when, setWhen] = useState(() => localInput(snoozeOptions(now)[2]!.until));
  const [onlyIfNoReply, setOnlyIfNoReply] = useState(false);
  const [saving, setSaving] = useState(false);

  const sendAt = parseCustomSnooze(when, new Date(now.getTime()));
  const tooLong = text.length > 4096;
  const canSave = !!text.trim() && !!sendAt && !tooLong && !saving;

  const save = async () => {
    if (!canSave || !sendAt || !user) return;
    setSaving(true);
    const db = createClient();
    const { data: conv, error: convError } = await db
      .from("conversations")
      .select("account_id, contact_id")
      .eq("id", conversationId)
      .maybeSingle();
    if (convError || !conv) {
      setSaving(false);
      toast.error("Não encontrei esta conversa.");
      return;
    }
    const { error } = await db.from("scheduled_messages").insert({
      account_id: conv.account_id,
      contact_id: conv.contact_id,
      created_by: user.id,
      content_text: text.trim(),
      send_at: sendAt.toISOString(),
      only_if_no_reply: onlyIfNoReply,
    });
    setSaving(false);
    if (error) {
      toast.error("Não consegui agendar. Você pode não ter permissão para enviar mensagens.");
      return;
    }
    announceScheduledChanged(conv.contact_id as string);
    toast.success(
      `Agendada para ${sendAt.toLocaleString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}`,
    );
    onScheduled();
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Agendar envio</DialogTitle>
          <DialogDescription>
            A mensagem sai sozinha na hora marcada. Ela aparece acima da caixa de texto até sair, e dá
            para cancelar.
          </DialogDescription>
        </DialogHeader>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={4}
          autoFocus
          placeholder="Escreva a mensagem"
          aria-label="Mensagem"
          className="w-full resize-y rounded-lg border border-border bg-muted px-3 py-2 text-sm text-foreground outline-none focus:border-primary/50"
        />
        {tooLong ? <p className="text-xs text-destructive">Até 4.096 caracteres.</p> : null}

        <div className="space-y-2">
          <div className="flex flex-wrap gap-1.5">
            {snoozeOptions(now)
              .filter((o) => o.key !== "3h")
              .map((o) => {
                const value = localInput(o.until);
                return (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setWhen(value)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xs",
                      when === value
                        ? "border-primary bg-primary-soft text-primary"
                        : "border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {o.label}
                  </button>
                );
              })}
          </div>
          <Input
            type="datetime-local"
            value={when}
            min={localInput(now)}
            onChange={(e) => setWhen(e.target.value)}
            aria-label="Quando enviar"
            className="border-border bg-muted text-foreground"
          />
          {when && !sendAt ? (
            <p className="text-xs text-destructive">Escolha um horário daqui pra frente.</p>
          ) : null}
        </div>

        <label className="flex items-start gap-3 rounded-lg border border-border px-3 py-2">
          <Switch checked={onlyIfNoReply} onCheckedChange={setOnlyIfNoReply} className="mt-0.5" />
          <span className="text-sm">
            Só enviar se o cliente não responder antes
            <span className="block text-xs text-muted-foreground">
              Bom para um follow-up: se ele escrever até lá, a mensagem não sai.
            </span>
          </span>
        </label>

        <p className="text-xs text-muted-foreground">
          Pela API oficial do WhatsApp, a mensagem só sai se o cliente tiver escrito nas 24 horas antes do
          envio.
        </p>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancelar
          </Button>
          <Button disabled={!canSave} onClick={() => void save()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            Agendar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
