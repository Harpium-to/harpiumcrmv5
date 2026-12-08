"use client";

import { useEffect, useState } from "react";
import { CalendarClock, X } from "lucide-react";
import { toast } from "sonner";

import { useCan } from "@/hooks/use-can";
import { describeScheduled } from "@/lib/scheduled/describe";
import { announceScheduledChanged, SCHEDULED_CHANGED_EVENT } from "@/lib/scheduled/eventos";
import { createClient } from "@/lib/supabase/client";

interface Waiting {
  id: string;
  content_text: string | null;
  media_filename: string | null;
  send_at: string;
  only_if_no_reply: boolean;
  status: string;
  outcome: string | null;
}

const SHOWN = 1;

/**
 * What is scheduled to go to this contact and has not gone yet (C2),
 * just above the box — from the inbox's "Agendar envio" or the
 * extension. Cancel in one click. Nothing when there is nothing.
 */
export function ScheduledStrip({ contactId }: { contactId: string }) {
  const canWrite = useCan("send-messages");
  const [items, setItems] = useState<Waiting[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    const onChange = (e: Event) => {
      const detail = (e as CustomEvent<{ contactId?: string }>).detail;
      if (!detail?.contactId || detail.contactId === contactId) setReloadKey((k) => k + 1);
    };
    window.addEventListener(SCHEDULED_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(SCHEDULED_CHANGED_EVENT, onChange);
  }, [contactId]);

  useEffect(() => {
    let alive = true;
    void createClient()
      .from("scheduled_messages")
      .select("id, content_text, media_filename, send_at, only_if_no_reply, status, outcome")
      .eq("contact_id", contactId)
      .in("status", ["scheduled", "sending"])
      .order("send_at", { ascending: true })
      .limit(20)
      .then(({ data, error }) => {
        if (!alive) return;
        // Before 064, or no permission: simply nothing to show.
        setItems(error ? [] : ((data ?? []) as Waiting[]));
      });
    return () => {
      alive = false;
    };
  }, [contactId, reloadKey]);

  if (items.length === 0) return null;

  const cancel = async (item: Waiting) => {
    setItems((prev) => prev.filter((m) => m.id !== item.id));
    const { data, error } = await createClient()
      .from("scheduled_messages")
      .update({ status: "cancelled", processed_at: new Date().toISOString() })
      .eq("id", item.id)
      .eq("status", "scheduled")
      .select("id");
    if (error || !data?.length) {
      toast.error("Não consegui cancelar: ela já saiu ou você não tem permissão.");
      setReloadKey((k) => k + 1);
      return;
    }
    announceScheduledChanged(contactId);
    toast.success("Envio cancelado.");
  };

  return (
    <div className="border-t border-border bg-muted/40 px-4 py-1.5 motion-enter">
      <ul className="space-y-1">
        {items.slice(0, SHOWN).map((m) => (
          <li key={m.id} className="flex items-center gap-2 text-xs">
            <CalendarClock className="h-3.5 w-3.5 shrink-0 text-primary" />
            <span className="shrink-0 font-medium text-foreground">{describeScheduled(m)}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {m.content_text || m.media_filename || "Arquivo"}
            </span>
            {canWrite && m.status === "scheduled" ? (
              <button
                type="button"
                onClick={() => void cancel(m)}
                className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                title="Cancelar este envio"
              >
                <X className="h-3 w-3" />
                Cancelar
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {items.length > SHOWN ? (
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          e mais {items.length - SHOWN} — todas na ficha do contato.
        </p>
      ) : null}
    </div>
  );
}
