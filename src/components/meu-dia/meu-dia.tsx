"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { formatDistanceToNowStrict } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  AlarmClock,
  BellPlus,
  CalendarDays,
  CheckCheck,
  ChevronRight,
  CircleCheck,
  ExternalLink,
  GitBranch,
  Hourglass,
  ListChecks,
  Loader2,
  MessageSquare,
  RefreshCw,
  SquarePen,
  SunMedium,
  User,
  UserX,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { createClient } from "@/lib/supabase/client";
import { describeDue } from "@/lib/tasks/due";
import { tomorrowMorning } from "@/lib/tasks/lista";
import { formatCurrency } from "@/lib/currency";
import {
  loadFollowUps,
  loadMyDayTasks,
  loadStalledDeals,
  loadTodayAppointments,
  loadWaiting,
  type DayAppointment,
  type DayTask,
  type FollowUp,
  type StalledDeal,
  type WaitingItem,
} from "@/lib/meu-dia/carregar";
import { RemindTomorrowButton } from "@/components/tasks/remind-tomorrow-button";
import { ItemContextMenu, type ContextAction } from "@/components/ui/context-menu";
import { deleteTask, remindTomorrow } from "@/lib/tasks/criar";
import { createSupabaseAgendaStore } from "@/lib/agenda/store";
import { announceTasksChanged } from "@/components/contacts/contact-tasks";
import { cn } from "@/lib/utils";

/**
 * "Meu dia" (C1): what this person has to do today, in one screen —
 * conversations waiting for them, their late and today's tasks, the
 * day's appointments, their stuck deals and the customers who went
 * quiet. The Painel opens here for whoever attends or sells.
 */

interface DayData {
  waiting: WaitingItem[];
  tasks: DayTask[];
  appointments: DayAppointment[];
  stalled: StalledDeal[];
  followUps: FollowUp[];
}

const AGENDA_KEY = "harpium:meu-dia:agenda";
const agendaEvent = new EventTarget();

function subscribeAgenda(onChange: () => void) {
  window.addEventListener("storage", onChange);
  agendaEvent.addEventListener("change", onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    agendaEvent.removeEventListener("change", onChange);
  };
}

function readAgenda(): string {
  try {
    return localStorage.getItem(AGENDA_KEY) ?? "";
  } catch {
    return "";
  }
}

function upperFirst(text: string) {
  return text.charAt(0).toLocaleUpperCase("pt-BR") + text.slice(1);
}

function greeting(hour: number) {
  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

function ago(iso: string | null) {
  if (!iso) return "";
  return formatDistanceToNowStrict(new Date(iso), { locale: ptBR, addSuffix: true });
}

function hhmm(iso: string) {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function MeuDia() {
  const { user, profile, accountId } = useAuth();
  const canWrite = useCan("send-messages");
  const [data, setData] = useState<DayData | null>(null);
  const [loading, setLoading] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const agenda = useSyncExternalStore(subscribeAgenda, readAgenda, () => "");
  const pickAgenda = (id: string) => {
    try {
      localStorage.setItem(AGENDA_KEY, id);
    } catch {
      // nothing to keep
    }
    agendaEvent.dispatchEvent(new Event("change"));
  };

  const fetchDay = useCallback(async (): Promise<{ at: Date; day: DayData } | null> => {
    if (!user || !accountId) return null;
    const db = createClient();
    const at = new Date();
    const [waiting, tasks, appointments, stalled, followUps] = await Promise.all([
      loadWaiting(db, user.id),
      loadMyDayTasks(db, user.id, at),
      loadTodayAppointments(db, at),
      loadStalledDeals(db, { userId: user.id, profileId: profile?.id ?? null }, at),
      loadFollowUps(db, accountId),
    ]);
    return { at, day: { waiting, tasks, appointments, stalled, followUps } };
  }, [user, profile?.id, accountId]);

  const load = useCallback(async () => {
    const result = await fetchDay();
    if (!result) return;
    setNow(result.at);
    setData(result.day);
  }, [fetchDay]);

  // Again whenever the person comes back to the tab: the day moves.
  useEffect(() => {
    let alive = true;
    const run = () => {
      void fetchDay().then((result) => {
        if (!alive || !result) return;
        setNow(result.at);
        setData(result.day);
      });
    };
    run();
    const onVisible = () => {
      if (document.visibilityState === "visible") run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [fetchDay]);

  const refresh = async () => {
    setLoading(true);
    await load();
    setLoading(false);
  };

  const completeTask = async (task: DayTask) => {
    const db = createClient();
    setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d));
    const { error } = await db
      .from("contact_tasks")
      .update({ done_at: new Date().toISOString() })
      .eq("id", task.id);
    if (error) {
      toast.error("Não consegui concluir a tarefa.");
      void load();
      return;
    }
    announceTasksChanged(task.contact_id);
    toast.success("Tarefa concluída", {
      action: {
        label: "Desfazer",
        onClick: () => {
          void db
            .from("contact_tasks")
            .update({ done_at: null })
            .eq("id", task.id)
            .then(() => void load());
        },
      },
    });
  };

  const postponeTask = async (task: DayTask) => {
    const db = createClient();
    const due = tomorrowMorning(new Date());
    setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d));
    const { error } = await db
      .from("contact_tasks")
      .update({ due_at: due.toISOString() })
      .eq("id", task.id);
    if (error) {
      toast.error("Não consegui adiar a tarefa.");
      void load();
      return;
    }
    announceTasksChanged(task.contact_id);
    toast.success("Adiada para amanhã às 09:00");
  };

  // ---- Right-click on any row: that row's actions ----

  const router = useRouter();
  const go = (href: string): ContextAction => ({
    label: "Abrir",
    icon: SquarePen,
    onSelect: () => router.push(href),
  });
  const newTab = (href: string): ContextAction => ({
    label: "Abrir em nova aba",
    icon: ExternalLink,
    onSelect: () => window.open(href, "_blank", "noopener"),
  });
  const contactLink = (contactId: string | null | undefined): ContextAction =>
    contactId
      ? { label: "Ver contato", icon: User, onSelect: () => router.push(`/contacts?contact=${contactId}`) }
      : null;
  const remindAction = (input: {
    contactId: string | null | undefined;
    contactName?: string | null;
    conversationId?: string | null;
    dealId?: string | null;
    onCreated?: () => void;
  }): ContextAction =>
    canWrite && input.contactId && user && accountId
      ? {
          label: "Lembrar amanhã",
          icon: BellPlus,
          onSelect: () => {
            const db = createClient();
            const contactId = input.contactId as string;
            void remindTomorrow(db, {
              accountId,
              userId: user.id,
              contactId,
              contactName: input.contactName,
              conversationId: input.conversationId,
              dealId: input.dealId,
            }).then((made) => {
              if (!made) {
                toast.error("Não consegui criar o lembrete.");
                return;
              }
              input.onCreated?.();
              announceTasksChanged(contactId);
              void load();
              toast.success("Lembrete para amanhã às 09:00", {
                action: {
                  label: "Desfazer",
                  onClick: () => void deleteTask(db, made.id).then(() => void load()),
                },
              });
            });
          },
        }
      : null;

  /** Same path as the agenda's own right-click, so Google and the notices follow. */
  const setAppointmentStatus = async (a: DayAppointment, status: string, done: string) => {
    if (!accountId) return;
    const store = createSupabaseAgendaStore(createClient(), accountId, user?.id ?? null);
    const event = await store.loadEvent(a.id);
    if (!event) {
      toast.error("Não achei esse horário.");
      return;
    }
    const error = await store.saveEvent(
      {
        calendar_id: event.calendar_id,
        kind: event.kind,
        contact_id: event.contact_id,
        title: event.title,
        notes: event.notes,
        starts_at: event.starts_at,
        ends_at: event.ends_at,
        status: status as typeof event.status,
        notify: event.notify,
      },
      event.id,
    );
    if (error) {
      toast.error("Não consegui mudar o horário.");
      return;
    }
    toast.success(done);
    void load();
  };

  const appointmentActions = (a: DayAppointment): ContextAction[] => {
    const href = `/agenda?evento=${a.id}`;
    const is = (...list: string[]) => list.includes(a.status);
    return [
      go(href),
      newTab(href),
      contactLink(a.contactId),
      "separator",
      canWrite && !is("confirmed", "done") && {
        label: "Confirmar presença",
        icon: CircleCheck,
        onSelect: () => void setAppointmentStatus(a, "confirmed", "Presença confirmada."),
      },
      canWrite && !is("done") && {
        label: "Marcar como atendido",
        icon: CheckCheck,
        onSelect: () => void setAppointmentStatus(a, "done", "Marcado como atendido."),
      },
      canWrite && !is("no_show") && {
        label: "Não compareceu",
        icon: UserX,
        onSelect: () => void setAppointmentStatus(a, "no_show", "Marcado como falta."),
      },
      "separator",
      canWrite && {
        label: "Cancelar horário",
        icon: XCircle,
        destructive: true,
        onSelect: () => {
          if (!window.confirm(`Cancelar o horário de ${a.contactName ?? a.title ?? "hoje"} às ${hhmm(a.startsAt)}?`)) return;
          void setAppointmentStatus(a, "cancelled", "Horário cancelado.");
        },
      },
    ];
  };

  const waitingActions = (w: WaitingItem): ContextAction[] => {
    const href = `/inbox?c=${w.id}`;
    return [
      { ...(go(href) as Exclude<ContextAction, null | false | undefined | "separator">), label: "Abrir conversa" },
      newTab(href),
      contactLink(w.contactId),
      "separator",
      remindAction({ contactId: w.contactId, contactName: w.contactName, conversationId: w.id }),
    ];
  };

  const taskActions = (task: DayTask): ContextAction[] => [
    canWrite && { label: "Concluir", icon: CircleCheck, onSelect: () => void completeTask(task) },
    canWrite && { label: "Adiar para amanhã", icon: SunMedium, onSelect: () => void postponeTask(task) },
    "separator",
    task.conversation_id
      ? { label: "Abrir conversa", icon: MessageSquare, onSelect: () => router.push(`/inbox?c=${task.conversation_id}`) }
      : null,
    task.deal_id
      ? { label: "Abrir negócio", icon: GitBranch, onSelect: () => router.push(`/pipelines?deal=${task.deal_id}`) }
      : null,
    contactLink(task.contact_id),
    "separator",
    canWrite && {
      label: "Excluir tarefa",
      icon: XCircle,
      destructive: true,
      onSelect: () => {
        if (!window.confirm(`Excluir a tarefa "${task.title}"?`)) return;
        setData((d) => (d ? { ...d, tasks: d.tasks.filter((t) => t.id !== task.id) } : d));
        void deleteTask(createClient(), task.id).then((ok) => {
          if (!ok) {
            toast.error("Não consegui excluir a tarefa.");
            void load();
            return;
          }
          announceTasksChanged(task.contact_id);
          toast.success("Tarefa excluída.");
        });
      },
    },
  ];

  const dealActions = (d: StalledDeal): ContextAction[] => {
    const href = `/pipelines?deal=${d.id}`;
    return [
      { ...(go(href) as Exclude<ContextAction, null | false | undefined | "separator">), label: "Abrir negócio" },
      newTab(href),
      contactLink(d.contactId),
      "separator",
      remindAction({ contactId: d.contactId, contactName: d.contactName, dealId: d.id }),
    ];
  };

  const followUpActions = (f: FollowUp): ContextAction[] => {
    const href = `/inbox?c=${f.conversationId}`;
    return [
      { ...(go(href) as Exclude<ContextAction, null | false | undefined | "separator">), label: "Abrir conversa" },
      newTab(href),
      contactLink(f.contactId),
      "separator",
      remindAction({
        contactId: f.contactId,
        contactName: f.contactName,
        conversationId: f.conversationId,
        onCreated: () =>
          setData((d) =>
            d ? { ...d, followUps: d.followUps.filter((x) => x.conversationId !== f.conversationId) } : d,
          ),
      }),
    ];
  };

  const agendas = useMemo(() => {
    const map = new Map<string, { id: string; name: string; color: string }>();
    for (const a of data?.appointments ?? []) {
      map.set(a.calendarId, { id: a.calendarId, name: a.calendarName, color: a.calendarColor });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  }, [data?.appointments]);
  const appointments = (data?.appointments ?? []).filter(
    (a) => !agenda || !agendas.some((g) => g.id === agenda) || a.calendarId === agenda,
  );

  const firstName = profile?.full_name?.trim().split(/\s+/)[0] ?? "";
  const overdue = (data?.tasks ?? []).filter((t) => describeDue(t.due_at, now)?.tone === "overdue").length;

  const summary = data
    ? [
        data.waiting.length
          ? `${data.waiting.length} ${data.waiting.length === 1 ? "conversa esperando" : "conversas esperando"}`
          : null,
        data.tasks.length
          ? `${data.tasks.length} ${data.tasks.length === 1 ? "tarefa" : "tarefas"}${overdue ? ` (${overdue} atrasada${overdue === 1 ? "" : "s"})` : ""}`
          : null,
        appointments.length
          ? `${appointments.length} ${appointments.length === 1 ? "horário" : "horários"} hoje`
          : null,
      ]
        .filter(Boolean)
        .join(" · ") || "Nada pendente por enquanto."
    : "";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            {greeting(now.getHours())}
            {firstName ? `, ${firstName}` : ""}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {/* Only the first letter: "Sexta-feira, 4 de dezembro" (CSS
                capitalize would also write "De Dezembro"). */}
            {upperFirst(now.toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" }))}
            {summary ? ` · ${summary}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground disabled:opacity-60"
        >
          <RefreshCw className={cn("size-3.5", loading && "animate-spin")} />
          Atualizar
        </button>
      </header>

      {!data ? (
        <div className="flex h-48 items-center justify-center">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <DayCard
            icon={MessageSquare}
            title="Conversas esperando por você"
            count={data.waiting.length}
            footer={{ href: "/inbox", label: "Abrir caixa de entrada" }}
          >
            {data.waiting.length === 0 ? (
              <Empty>Ninguém esperando resposta sua.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {data.waiting.map((w) => (
                  <li key={w.id}>
                  <ItemContextMenu actions={waitingActions(w)}>
                    <Link
                      href={`/inbox?c=${w.id}`}
                      className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/5"
                    >
                      <Avatar name={w.contactName} url={w.avatarUrl} />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">{w.contactName}</span>
                          {w.waitingSince ? (
                            <span className="shrink-0 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                              {w.mine ? "precisa de você" : "sem atendente"}
                            </span>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">{w.preview || "—"}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <span className="text-[11px] text-muted-foreground">{ago(w.waitingSince ?? w.lastAt)}</span>
                        {w.unread > 0 ? (
                          <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold text-primary-foreground">
                            {w.unread}
                          </span>
                        ) : null}
                      </span>
                    </Link>
                  </ItemContextMenu>
                  </li>
                ))}
              </ul>
            )}
          </DayCard>

          <DayCard
            icon={ListChecks}
            title="Suas tarefas de hoje"
            count={data.tasks.length}
            footer={{ href: "/dashboard?tab=tarefas", label: "Ver todas as tarefas" }}
          >
            {data.tasks.length === 0 ? (
              <Empty>Nenhuma tarefa para hoje.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {data.tasks.map((task) => {
                  const due = describeDue(task.due_at, now);
                  return (
                    <li key={task.id} className="flex items-start gap-3 px-2 py-2">
                    <ItemContextMenu actions={taskActions(task)}>
                      <input
                        type="checkbox"
                        disabled={!canWrite}
                        onChange={() => void completeTask(task)}
                        aria-label={`Concluir: ${task.title}`}
                        className="mt-1 size-4 shrink-0 accent-primary"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm text-foreground">{task.title}</span>
                        <span className="flex flex-wrap items-center gap-x-2 text-xs">
                          {due ? (
                            <span className={due.tone === "overdue" ? "text-destructive" : "text-muted-foreground"}>
                              {due.label}
                            </span>
                          ) : null}
                          <Link
                            href={
                              task.conversation_id
                                ? `/inbox?c=${task.conversation_id}`
                                : `/contacts?contact=${task.contact_id}`
                            }
                            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                          >
                            {task.contactName}
                          </Link>
                        </span>
                      </span>
                      {canWrite ? (
                        <button
                          type="button"
                          onClick={() => void postponeTask(task)}
                          title="Adiar para amanhã às 9h"
                          className="shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          Amanhã
                        </button>
                      ) : null}
                    </ItemContextMenu>
                    </li>
                  );
                })}
              </ul>
            )}
          </DayCard>

          <DayCard
            icon={CalendarDays}
            title="Horários de hoje"
            count={appointments.length}
            footer={{ href: "/agenda", label: "Abrir agenda" }}
            action={
              agendas.length > 1 ? (
                <select
                  value={agendas.some((g) => g.id === agenda) ? agenda : ""}
                  onChange={(e) => pickAgenda(e.target.value)}
                  aria-label="Qual agenda"
                  className="h-7 max-w-[10rem] rounded-md border border-border bg-muted px-2 text-xs text-foreground"
                >
                  <option value="">Todas as agendas</option>
                  {agendas.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              ) : null
            }
          >
            {appointments.length === 0 ? (
              <Empty>Nenhum horário marcado para hoje.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {appointments.map((a) => {
                  const past = new Date(a.endsAt).getTime() < now.getTime();
                  return (
                    <li key={a.id}>
                    <ItemContextMenu actions={appointmentActions(a)}>
                      <Link
                        href={`/agenda?evento=${a.id}`}
                        className={cn(
                          "flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/5",
                          past && "opacity-60",
                        )}
                      >
                        <span className="w-12 shrink-0 text-sm font-medium tabular-nums text-foreground">
                          {hhmm(a.startsAt)}
                        </span>
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: a.calendarColor }} aria-hidden />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm text-foreground">
                            {a.contactName ?? a.title ?? "Horário"}
                          </span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {[a.title && a.contactName ? a.title : null, a.calendarName].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <StatusChip status={a.status} />
                      </Link>
                    </ItemContextMenu>
                    </li>
                  );
                })}
              </ul>
            )}
          </DayCard>

          <DayCard
            icon={GitBranch}
            title="Negócios parados"
            count={data.stalled.length}
            hint="Seus negócios abertos que passaram do tempo da etapa."
            footer={{ href: "/pipelines", label: "Abrir funil" }}
          >
            {data.stalled.length === 0 ? (
              <Empty>Nenhum negócio seu parado.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {data.stalled.map((d) => (
                  <li key={d.id}>
                  <ItemContextMenu actions={dealActions(d)}>
                    <Link
                      href={`/pipelines?deal=${d.id}`}
                      className="flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-foreground/5"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{d.title}</span>
                        <span className="flex items-center gap-2 text-xs text-muted-foreground">
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[10px]"
                            style={{ backgroundColor: `${d.stageColor}20`, color: d.stageColor }}
                          >
                            {d.stageName}
                          </span>
                          {d.contactName ? <span className="truncate">{d.contactName}</span> : null}
                        </span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end">
                        <span className="flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400">
                          <Hourglass className="size-3" />
                          há {d.days} dias
                        </span>
                        {d.value > 0 ? (
                          <span className="text-[11px] text-muted-foreground">
                            {formatCurrency(d.value, d.currency ?? undefined)}
                          </span>
                        ) : null}
                      </span>
                    </Link>
                  </ItemContextMenu>
                  </li>
                ))}
              </ul>
            )}
          </DayCard>

          <DayCard
            icon={AlarmClock}
            title="Follow-ups sugeridos"
            count={data.followUps.length}
            hint="Conversas suas em que você escreveu por último e o cliente sumiu há 2 dias ou mais."
            className="lg:col-span-2"
          >
            {data.followUps.length === 0 ? (
              <Empty>Nenhum cliente sem resposta por enquanto.</Empty>
            ) : (
              <ul className="divide-y divide-border">
                {data.followUps.map((f) => (
                  <li key={f.conversationId} className="flex flex-wrap items-center gap-3 px-2 py-2">
                  <ItemContextMenu actions={followUpActions(f)}>
                    <Avatar name={f.contactName} url={null} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-foreground">{f.contactName}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        Você escreveu {ago(f.lastOursAt)}
                        {f.lastText ? `: "${f.lastText}"` : ""}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <RemindTomorrowButton
                        variant="text"
                        contactId={f.contactId}
                        contactName={f.contactName}
                        conversationId={f.conversationId}
                        onCreated={() =>
                          setData((d) =>
                            d ? { ...d, followUps: d.followUps.filter((x) => x.conversationId !== f.conversationId) } : d,
                          )
                        }
                      />
                      <Link
                        href={`/inbox?c=${f.conversationId}`}
                        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-foreground hover:bg-muted"
                      >
                        Abrir conversa
                        <ChevronRight className="size-3" />
                      </Link>
                    </span>
                  </ItemContextMenu>
                  </li>
                ))}
              </ul>
            )}
          </DayCard>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Os lembretes de tarefas também chegam pelo sino. Para ser avisado de mensagens novas, veja{" "}
        <Link href="/settings?tab=avisos" className="underline underline-offset-2 hover:text-foreground">
          Configurações › Avisos
        </Link>
        .
      </p>
    </div>
  );
}

function DayCard({
  icon: Icon,
  title,
  count,
  hint,
  action,
  footer,
  className,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  count: number;
  hint?: string;
  action?: React.ReactNode;
  footer?: { href: string; label: string };
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section className={cn("surface flex flex-col rounded-2xl p-4", className)}>
      <header className="mb-2 flex items-start justify-between gap-3 px-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
            <Icon className="size-4 text-muted-foreground" />
            {title}
            {count > 0 ? (
              <span className="rounded-full bg-muted px-1.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
                {count}
              </span>
            ) : null}
          </h2>
          {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
        </div>
        {action}
      </header>
      <div className="flex-1">{children}</div>
      {footer ? (
        <Link
          href={footer.href}
          className="mt-2 inline-flex items-center gap-1 self-start rounded-md px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {footer.label}
          <ChevronRight className="size-3" />
        </Link>
      ) : null}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="px-2 py-6 text-center text-sm text-muted-foreground">{children}</p>;
}

function Avatar({ name, url }: { name: string; url: string | null }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-medium text-foreground">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="size-full object-cover" />
      ) : (
        name.charAt(0).toUpperCase()
      )}
    </span>
  );
}

const STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: "a confirmar", className: "bg-amber-500/15 text-amber-600 dark:text-amber-400" },
  scheduled: { label: "marcado", className: "bg-muted text-muted-foreground" },
  confirmed: { label: "confirmado", className: "bg-primary/15 text-primary" },
  done: { label: "feito", className: "bg-muted text-muted-foreground" },
  no_show: { label: "faltou", className: "bg-destructive/15 text-destructive" },
};

function StatusChip({ status }: { status: string }) {
  const s = STATUS[status];
  if (!s) return null;
  return <span className={cn("shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium", s.className)}>{s.label}</span>;
}
