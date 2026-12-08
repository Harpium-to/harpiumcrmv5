"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronRight, ListChecks } from "lucide-react";
import { toast } from "sonner";

import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { useLembrarAberto } from "@/hooks/use-lembrar-aberto";
import { createClient } from "@/lib/supabase/client";
import { toDayTask, type DayTask } from "@/lib/meu-dia/carregar";
import { announceTasksChanged } from "@/components/contacts/contact-tasks";
import { cn } from "@/lib/utils";

/**
 * The tasks due on the days the agenda shows (C1), under the grid:
 * a call at 14:00 belongs next to the appointments of that afternoon.
 * The person's own by default, everyone's one click away.
 */
export function AgendaTasks({ firstDay, dayCount }: { firstDay: string; dayCount: number }) {
  const [aberto, alternar] = useLembrarAberto("agenda.tarefas");
  const { user } = useAuth();
  const canWrite = useCan("send-messages");
  const [mineOnly, setMineOnly] = useState(true);
  const [tasks, setTasks] = useState<DayTask[]>([]);

  useEffect(() => {
    if (!user) return;
    const [y, m, d] = firstDay.split("-").map(Number);
    if (!y || !m || !d) return;
    const from = new Date(y, m - 1, d);
    const to = new Date(y, m - 1, d + dayCount);
    let alive = true;
    let q = createClient()
      .from("contact_tasks")
      .select("id, title, due_at, done_at, created_at, contact_id, deal_id, conversation_id, contact:contacts(name, phone)")
      .is("done_at", null)
      .gte("due_at", from.toISOString())
      .lt("due_at", to.toISOString());
    if (mineOnly) q = q.eq("assigned_to", user.id);
    void q
      .order("due_at", { ascending: true })
      .limit(100)
      .then(({ data, error }) => {
        if (!alive) return;
        setTasks(error ? [] : ((data ?? []) as Record<string, unknown>[]).map(toDayTask));
      });
    return () => {
      alive = false;
    };
  }, [user, firstDay, dayCount, mineOnly]);

  const complete = async (task: DayTask) => {
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
    const { error } = await createClient()
      .from("contact_tasks")
      .update({ done_at: new Date().toISOString() })
      .eq("id", task.id);
    if (error) {
      toast.error("Não consegui concluir a tarefa.");
      setTasks((prev) => [...prev, task]);
      return;
    }
    announceTasksChanged(task.contact_id);
  };

  return (
    <section className="rounded-xl border border-border px-3 py-2">
      <header className="flex items-center justify-between gap-3">
        {/* One line with the count until opened (Fase 3b): the agenda
            itself is the main thing here. */}
        <button
          type="button"
          onClick={alternar}
          aria-expanded={aberto}
          className="flex items-center gap-2 text-sm font-medium text-foreground"
        >
          <ChevronRight
            className={cn("size-3.5 text-muted-foreground transition-transform duration-200", aberto && "rotate-90")}
          />
          <ListChecks className="size-4 text-muted-foreground" />
          Tarefas {dayCount === 1 ? "do dia" : "da semana"}
          {tasks.length > 0 ? (
            <span className="rounded-full bg-muted px-1.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
              {tasks.length}
            </span>
          ) : null}
        </button>
        <div className={cn("flex items-center gap-1 text-xs", !aberto && "hidden")}>
          {[
            { on: true, label: "Minhas" },
            { on: false, label: "De todos" },
          ].map((o) => (
            <button
              key={o.label}
              type="button"
              aria-pressed={mineOnly === o.on}
              onClick={() => setMineOnly(o.on)}
              className={cn(
                "rounded-full px-2 py-0.5",
                mineOnly === o.on ? "bg-primary-soft text-primary" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </header>
      {!aberto ? null : tasks.length === 0 ? (
        <p className="motion-enter py-2 text-xs text-muted-foreground">Nenhuma tarefa com data nesses dias.</p>
      ) : (
        <ul className="motion-enter mt-1 divide-y divide-border">
          {tasks.map((task) => {
            const due = task.due_at ? new Date(task.due_at) : null;
            return (
              <li key={task.id} className="flex items-center gap-3 py-1.5">
                <input
                  type="checkbox"
                  disabled={!canWrite}
                  onChange={() => void complete(task)}
                  aria-label={`Concluir: ${task.title}`}
                  className="size-4 shrink-0 accent-primary"
                />
                <span className="w-20 shrink-0 text-xs tabular-nums text-muted-foreground">
                  {due
                    ? dayCount > 1
                      ? due.toLocaleString("pt-BR", { weekday: "short", hour: "2-digit", minute: "2-digit" })
                      : due.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
                    : ""}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-foreground">{task.title}</span>
                <Link
                  href={task.conversation_id ? `/inbox?c=${task.conversation_id}` : `/contacts?contact=${task.contact_id}`}
                  className="shrink-0 truncate text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {task.contactName}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
