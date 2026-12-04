'use client';

import { useEffect, useState } from 'react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import {
  CalendarClock,
  Handshake,
  ListChecks,
  Loader2,
  MessageCircle,
  StickyNote,
  UserPlus,
  type LucideIcon,
} from 'lucide-react';

import { buildTimeline, type TimelineEvent, type TimelineKind } from '@/lib/contacts/linha-do-tempo';
import { createClient } from '@/lib/supabase/client';
import { cn } from '@/lib/utils';

const ICON: Record<TimelineKind, LucideIcon> = {
  conversa: MessageCircle,
  negocio: Handshake,
  horario: CalendarClock,
  tarefa: ListChecks,
  nota: StickyNote,
  contato: UserPlus,
};

/** How many of the latest messages count toward the timeline. */
const MESSAGE_LIMIT = 500;

/**
 * "Linha do tempo" of a contact (C6): talks (one line per day), deals,
 * appointments, tasks and notes, newest first.
 */
export function ContactTimeline({ contactId }: { contactId: string }) {
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);

  useEffect(() => {
    const db = createClient();
    let alive = true;
    void (async () => {
      const [contact, conv, deals, appts, tasks, notes] = await Promise.all([
        db.from('contacts').select('created_at, source').eq('id', contactId).maybeSingle(),
        db.from('conversations').select('id').eq('contact_id', contactId).limit(1).maybeSingle(),
        db.from('deals').select('*').eq('contact_id', contactId).order('created_at', { ascending: false }).limit(100),
        db
          .from('calendar_events')
          .select('id, title, starts_at, status')
          .eq('contact_id', contactId)
          .eq('kind', 'appointment')
          .order('starts_at', { ascending: false })
          .limit(100),
        db
          .from('contact_tasks')
          .select('id, title, created_at, done_at')
          .eq('contact_id', contactId)
          .order('created_at', { ascending: false })
          .limit(100),
        db
          .from('contact_notes')
          .select('id, note_text, created_at')
          .eq('contact_id', contactId)
          .order('created_at', { ascending: false })
          .limit(100),
      ]);
      const convId = (conv.data as { id: string } | null)?.id;
      const messages = convId
        ? (
            await db
              .from('messages')
              .select('created_at, sender_type, content_text')
              .eq('conversation_id', convId)
              .order('created_at', { ascending: false })
              .limit(MESSAGE_LIMIT)
          ).data ?? []
        : [];
      if (!alive || !contact.data) {
        if (alive) setEvents([]);
        return;
      }
      setEvents(
        buildTimeline({
          contact: contact.data as { created_at: string; source?: string | null },
          messages: messages as { created_at: string; sender_type: string; content_text: string | null }[],
          deals: (deals.data ?? []) as Parameters<typeof buildTimeline>[0]['deals'],
          // Missing table (no agenda yet): none.
          appointments: appts.error ? [] : ((appts.data ?? []) as Parameters<typeof buildTimeline>[0]['appointments']),
          tasks: tasks.error ? [] : ((tasks.data ?? []) as Parameters<typeof buildTimeline>[0]['tasks']),
          notes: (notes.data ?? []) as Parameters<typeof buildTimeline>[0]['notes'],
        }),
      );
    })();
    return () => {
      alive = false;
    };
  }, [contactId]);

  if (events === null) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="size-5 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <ol className="relative space-y-3 border-l border-border pl-5">
      {events.map((e) => {
        const Icon = ICON[e.kind];
        return (
          <li key={e.key} className="relative">
            <span
              className={cn(
                'absolute -left-[29px] top-0.5 flex size-[18px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground',
                e.good && 'border-emerald-500/40 text-emerald-500',
                e.bad && 'border-red-400/40 text-red-400',
              )}
            >
              <Icon className="size-3" />
            </span>
            <p className="text-[11px] text-muted-foreground">
              {format(new Date(e.at), "dd/MM/yy 'às' HH:mm", { locale: ptBR })}
            </p>
            <p
              className={cn(
                'text-sm text-foreground',
                e.good && 'text-emerald-600 dark:text-emerald-400',
                e.bad && 'text-red-500 dark:text-red-400',
              )}
            >
              {e.title}
            </p>
            {e.detail ? <p className="break-words text-xs text-muted-foreground">{e.detail}</p> : null}
          </li>
        );
      })}
    </ol>
  );
}
