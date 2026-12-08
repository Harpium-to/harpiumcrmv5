"use client";

import { useState } from "react";
import { AlarmClockPlus, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { createClient } from "@/lib/supabase/client";
import { deleteTask, remindTomorrow } from "@/lib/tasks/criar";
import { announceTasksChanged } from "@/components/contacts/contact-tasks";
import { cn } from "@/lib/utils";

/**
 * "Lembrar amanhã" (C1) as an action: one call writes "Retomar conversa
 * com Ana" for tomorrow at 9:00, for the person who clicked, tied to the
 * conversation. The bell reminds them then; "Desfazer" takes it back.
 * Also used as an item of the conversation's "⋯" menu.
 */
export function useRemindTomorrow({
  contactId,
  contactName,
  conversationId,
  dealId,
  onCreated,
}: {
  contactId: string;
  contactName?: string | null;
  conversationId?: string | null;
  dealId?: string | null;
  onCreated?: (taskId: string) => void;
}) {
  const { user, accountId } = useAuth();
  const canWrite = useCan("send-messages");
  const [saving, setSaving] = useState(false);

  const run = async () => {
    if (!user || !accountId || saving) return;
    setSaving(true);
    const db = createClient();
    const made = await remindTomorrow(db, {
      accountId,
      userId: user.id,
      contactId,
      contactName,
      conversationId,
      dealId,
    });
    setSaving(false);
    if (!made) {
      toast.error("Não consegui criar o lembrete.");
      return;
    }
    onCreated?.(made.id);
    announceTasksChanged(contactId);
    const at = made.dueAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    toast.success(`Lembrete para amanhã às ${at}`, {
      description: "Está em Painel › Tarefas, e o sino avisa na hora.",
      action: {
        label: "Desfazer",
        onClick: () => {
          void deleteTask(db, made.id).then((ok) => {
            if (!ok) toast.error("Não consegui desfazer.");
            else announceTasksChanged(contactId);
          });
        },
      },
    });
  };

  return { canWrite, saving, run };
}

/** "Lembrar amanhã" as a button: an icon in headers, words in lists. */
export function RemindTomorrowButton({
  contactId,
  contactName,
  conversationId,
  dealId,
  variant = "icon",
  label = "Lembrar amanhã",
  className,
  onCreated,
}: {
  contactId: string;
  contactName?: string | null;
  conversationId?: string | null;
  dealId?: string | null;
  /** `icon` for the conversation's header, `text` for lists. */
  variant?: "icon" | "text";
  /** The `text` variant's words. */
  label?: string;
  className?: string;
  onCreated?: (taskId: string) => void;
}) {
  const { canWrite, saving, run } = useRemindTomorrow({
    contactId,
    contactName,
    conversationId,
    dealId,
    onCreated,
  });

  if (!canWrite) return null;

  if (variant === "text") {
    return (
      <button
        type="button"
        onClick={() => void run()}
        disabled={saving}
        className={cn(
          "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10 disabled:opacity-60",
          className,
        )}
      >
        {saving ? <Loader2 className="size-3 animate-spin" /> : <AlarmClockPlus className="size-3" />}
        {label}
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={saving}
      aria-label="Lembrar amanhã"
      title="Lembrar amanhã às 9h"
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-60",
        className,
      )}
    >
      {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <AlarmClockPlus className="h-3.5 w-3.5" />}
    </button>
  );
}
