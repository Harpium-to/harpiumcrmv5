'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarPlus, Loader2, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import { useMembers } from '@/hooks/use-atendimento';
import { initials } from '@/lib/initials';
import { isMissingTable } from '@/lib/auth/account-context';
import { createClient } from '@/lib/supabase/client';
import { describeDue } from '@/lib/tasks/due';
import { googleCalendarUrl, taskEventDetails } from '@/lib/tasks/calendar';
import { cn } from '@/lib/utils';
import type { ContactTask } from '@/types';

const TASK_COLUMNS = 'id, contact_id, title, due_at, done_at, assigned_to, created_at, deal_id, conversation_id';

/** Sent when a task is written somewhere else on the screen ("Lembrar
 *  amanhã"), so the lists showing that contact load again. */
export const TASKS_CHANGED_EVENT = 'harpium:tasks-changed';

export function announceTasksChanged(contactId: string | null) {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { contactId } }));
}
/** Done tasks shown under the open ones — the recent past, not an archive. */
const DONE_SHOWN = 10;

/** Open first, soonest first, undated last; then done, newest first. */
export function sortTasks(tasks: ContactTask[]): ContactTask[] {
  const time = (value: string | null | undefined) =>
    value ? new Date(value).getTime() : Number.POSITIVE_INFINITY;
  const open = tasks
    .filter((t) => !t.done_at)
    .sort((a, b) => time(a.due_at) - time(b.due_at) || time(a.created_at) - time(b.created_at));
  const done = tasks
    .filter((t) => t.done_at)
    .sort((a, b) => time(b.done_at) - time(a.done_at));
  return [...open, ...done];
}

/**
 * A contact's to-dos (migration 060): "ligar na quinta". The same
 * tasks the Chrome extension shows beside the WhatsApp chat. Reads and
 * writes go straight through RLS — the team sees them, agents and
 * above change them.
 */
export function ContactTasks({
  contactId,
  contact,
  conversationId = null,
  dealId = null,
}: {
  contactId: string | null;
  /** For the "Adicionar à agenda" event's description. */
  contact?: { name?: string | null; phone?: string | null } | null;
  /** A task added here is tied to this conversation (095). */
  conversationId?: string | null;
  /** …or to this deal (095). */
  dealId?: string | null;
}) {
  const supabase = useMemo(() => createClient(), []);
  const { user, accountId } = useAuth();
  const { members } = useMembers();
  const [assignee, setAssignee] = useState<string>('');
  const nameOf = (id: string | null) => members.find((m) => m.user_id === id)?.full_name || null;

  const [tasks, setTasks] = useState<ContactTask[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'unavailable' | 'error'>('loading');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [saving, setSaving] = useState(false);

  const [reloadKey, setReloadKey] = useState(0);
  const onChanged = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ contactId?: string | null }>).detail;
      if (!detail?.contactId || detail.contactId === contactId) setReloadKey((k) => k + 1);
    },
    [contactId],
  );
  useEffect(() => {
    window.addEventListener(TASKS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, onChanged);
  }, [onChanged]);

  // The parent keys this component by contact, so a change of contact
  // starts again from the loading state above.
  useEffect(() => {
    if (!contactId) return;
    let cancelled = false;
    void (async () => {
      const { data, error } = await supabase
        .from('contact_tasks')
        .select(TASK_COLUMNS)
        .eq('contact_id', contactId);
      // Closed, or another contact opened, while this was loading.
      if (cancelled) return;
      if (error) {
        setState(isMissingTable(error) ? 'unavailable' : 'error');
        return;
      }
      setTasks((data ?? []) as ContactTask[]);
      setState('ready');
    })();
    return () => {
      cancelled = true;
    };
  }, [contactId, supabase, reloadKey]);

  async function add() {
    const text = title.trim();
    if (!text || !contactId) return;
    if (!user || !accountId) {
      toast.error('Entre de novo para adicionar a tarefa.');
      return;
    }
    setSaving(true);
    const { data, error } = await supabase
      .from('contact_tasks')
      .insert({
        account_id: accountId,
        contact_id: contactId,
        title: text,
        // The field is in the person's own time; stored in UTC.
        due_at: due ? new Date(due).toISOString() : null,
        created_by: user.id,
        assigned_to: assignee || user.id,
        conversation_id: conversationId,
        deal_id: dealId,
      })
      .select(TASK_COLUMNS)
      .single();
    setSaving(false);
    if (error || !data) {
      toast.error('Não consegui adicionar a tarefa.');
      return;
    }
    setTasks((prev) => [...prev, data as ContactTask]);
    setTitle('');
    setDue('');
  }

  async function toggle(task: ContactTask) {
    const done_at = task.done_at ? null : new Date().toISOString();
    // Ticked at once; put back if the write is refused.
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, done_at } : t)));
    const { error } = await supabase.from('contact_tasks').update({ done_at }).eq('id', task.id);
    if (error) {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? task : t)));
      toast.error('Não consegui atualizar a tarefa.');
    }
  }

  async function remove(task: ContactTask) {
    const { error } = await supabase.from('contact_tasks').delete().eq('id', task.id);
    if (error) {
      toast.error('Não consegui apagar a tarefa.');
      return;
    }
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
  }

  if (state === 'loading') {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (state === 'unavailable') {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Tarefas indisponíveis neste servidor: falta aplicar a migration 060.
      </p>
    );
  }
  if (state === 'error') {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        Não consegui carregar as tarefas.
      </p>
    );
  }

  const sorted = sortTasks(tasks);
  const open = sorted.filter((t) => !t.done_at);
  const done = sorted.filter((t) => t.done_at).slice(0, DONE_SHOWN);

  return (
    <div className="space-y-3">
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="O que precisa ser feito? Ex.: Ligar na quinta"
          maxLength={200}
          aria-label="Nova tarefa"
          className="bg-muted border-border text-foreground placeholder:text-muted-foreground"
        />
        <div className="flex items-center gap-2">
          <Input
            type="datetime-local"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            aria-label="Para quando (opcional)"
            className="bg-muted border-border text-foreground"
          />
          {members.length > 1 ? (
            <select
              value={assignee || user?.id || ''}
              onChange={(e) => setAssignee(e.target.value)}
              aria-label="Para quem"
              className="h-9 max-w-[9rem] shrink-0 rounded-md border border-border bg-muted px-2 text-xs text-foreground"
            >
              {members
                .filter((m) => m.role !== 'viewer')
                .map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.user_id === user?.id ? 'Para mim' : m.full_name || m.email || 'Sem nome'}
                  </option>
                ))}
            </select>
          ) : null}
          <Button type="submit" size="sm" disabled={!title.trim() || saving}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            Adicionar
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Com data e hora, você recebe um aviso no sino quando chegar a hora.
        </p>
      </form>

      {open.length === 0 && done.length === 0 ? (
        <p className="py-4 text-center text-sm text-muted-foreground">Nenhuma tarefa ainda.</p>
      ) : (
        <ul className="space-y-1.5">
          {[...open, ...done].map((task) => {
            const when = task.done_at ? null : describeDue(task.due_at);
            // Google's own "new event" page, filled in (Fase 9).
            const calendar =
              when && contactId
                ? googleCalendarUrl({
                    title: task.title,
                    start: task.due_at,
                    details: taskEventDetails({
                      name: contact?.name,
                      phone: contact?.phone,
                      url:
                        typeof window !== 'undefined'
                          ? `${window.location.origin}/contacts?contact=${contactId}`
                          : null,
                    }),
                  })
                : null;
            return (
              <li
                key={task.id}
                className="flex items-start gap-2 rounded-lg border border-border bg-card px-3 py-2"
              >
                <input
                  type="checkbox"
                  checked={Boolean(task.done_at)}
                  onChange={() => void toggle(task)}
                  aria-label={task.done_at ? `Reabrir: ${task.title}` : `Concluir: ${task.title}`}
                  className="mt-1 size-4 shrink-0 accent-primary"
                />
                <div className="min-w-0 flex-1">
                  <p
                    className={cn(
                      'break-words text-sm',
                      task.done_at && 'text-muted-foreground line-through'
                    )}
                  >
                    {task.title}
                  </p>
                  {task.assigned_to && task.assigned_to !== user?.id && nameOf(task.assigned_to) ? (
                    <p className="text-[11px] text-muted-foreground" title={nameOf(task.assigned_to) ?? undefined}>
                      <span className="mr-1 inline-flex size-4 items-center justify-center rounded-full bg-muted text-[9px] font-semibold">
                        {initials(nameOf(task.assigned_to) ?? '')}
                      </span>
                      {nameOf(task.assigned_to)}
                    </p>
                  ) : null}
                  {when && (
                    <p
                      className={cn(
                        'text-xs',
                        when.tone === 'overdue'
                          ? 'text-destructive'
                          : when.tone === 'today'
                            ? 'text-foreground'
                            : 'text-muted-foreground'
                      )}
                    >
                      {when.label}
                      {calendar && (
                        <a
                          href={calendar}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-2 inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                        >
                          <CalendarPlus className="size-3" />
                          Adicionar à agenda
                        </a>
                      )}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => void remove(task)}
                  aria-label={`Apagar: ${task.title}`}
                  className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
