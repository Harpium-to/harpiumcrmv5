"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GitBranch, Loader2, MessageSquare, Plus, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { useNovo } from "@/hooks/use-novo";
import { useMembers } from "@/hooks/use-atendimento";
import { createClient } from "@/lib/supabase/client";
import { describeDue } from "@/lib/tasks/due";
import { groupTasks, type TaskBucket } from "@/lib/tasks/lista";
import { announceTasksChanged } from "@/components/contacts/contact-tasks";
import { cn } from "@/lib/utils";

/**
 * Tarefas (C1): every task of the CRM in one list — late, today,
 * next, with no date, done — with who it is for. Until now a task
 * lived only inside its contact's sheet.
 */

interface TaskRow {
  id: string;
  title: string;
  due_at: string | null;
  done_at: string | null;
  created_at: string;
  assigned_to: string | null;
  contact_id: string;
  deal_id: string | null;
  conversation_id: string | null;
  contact: { name?: string | null; phone?: string | null } | null;
  deal: { title?: string | null } | null;
}

const COLUMNS =
  "id, title, due_at, done_at, created_at, assigned_to, contact_id, deal_id, conversation_id, contact:contacts(name, phone), deal:deals(title)";

const BUCKETS: { id: TaskBucket; label: string }[] = [
  { id: "overdue", label: "Atrasadas" },
  { id: "today", label: "Hoje" },
  { id: "upcoming", label: "Próximas" },
  { id: "undated", label: "Sem data" },
  { id: "done", label: "Feitas" },
];

function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

function normalize(r: Record<string, unknown>): TaskRow {
  return {
    ...(r as unknown as TaskRow),
    contact: one(r.contact as TaskRow["contact"] | TaskRow["contact"][]),
    deal: one(r.deal as TaskRow["deal"] | TaskRow["deal"][]),
  };
}

const contactLabel = (c: TaskRow["contact"]) => c?.name?.trim() || c?.phone || "Sem nome";

export function TasksPanel() {
  const { user, accountId } = useAuth();
  const canWrite = useCan("send-messages");
  const { members } = useMembers();
  const [who, setWho] = useState<string>("me");
  const [bucket, setBucket] = useState<TaskBucket>("today");
  const [open, setOpen] = useState<TaskRow[] | null>(null);
  const [done, setDone] = useState<TaskRow[] | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [adding, setAdding] = useState(false);
  // "Novo › Tarefa" in the top bar (C4).
  useNovo("tarefa", () => setAdding(true), canWrite);

  const assigneeFilter = who === "me" ? user?.id ?? null : who === "all" ? null : who;

  const fetchOpen = useCallback(async () => {
    if (!user) return null;
    let q = createClient().from("contact_tasks").select(COLUMNS).is("done_at", null);
    if (assigneeFilter) q = q.eq("assigned_to", assigneeFilter);
    const { data, error } = await q.order("due_at", { ascending: true, nullsFirst: false }).limit(500);
    if (error) return [] as TaskRow[];
    return ((data ?? []) as Record<string, unknown>[]).map(normalize);
  }, [user, assigneeFilter]);

  const fetchDone = useCallback(async () => {
    if (!user) return null;
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    let q = createClient().from("contact_tasks").select(COLUMNS).gte("done_at", since);
    if (assigneeFilter) q = q.eq("assigned_to", assigneeFilter);
    const { data, error } = await q.order("done_at", { ascending: false }).limit(200);
    if (error) return [] as TaskRow[];
    return ((data ?? []) as Record<string, unknown>[]).map(normalize);
  }, [user, assigneeFilter]);

  useEffect(() => {
    let alive = true;
    void fetchOpen().then((rows) => {
      if (!alive || !rows) return;
      setOpen(rows);
      setNow(new Date());
    });
    return () => {
      alive = false;
    };
  }, [fetchOpen]);

  useEffect(() => {
    if (bucket !== "done") return;
    let alive = true;
    void fetchDone().then((rows) => {
      if (alive && rows) setDone(rows);
    });
    return () => {
      alive = false;
    };
  }, [bucket, fetchDone]);

  const reload = async () => {
    const [o, d] = await Promise.all([fetchOpen(), bucket === "done" ? fetchDone() : Promise.resolve(null)]);
    if (o) setOpen(o);
    if (d) setDone(d);
    setNow(new Date());
  };

  const groups = useMemo(() => groupTasks(open ?? [], now), [open, now]);
  const counts: Record<TaskBucket, number | null> = {
    overdue: groups.overdue.length,
    today: groups.today.length,
    upcoming: groups.upcoming.length,
    undated: groups.undated.length,
    done: null,
  };
  const rows = bucket === "done" ? done ?? [] : groups[bucket];
  const nameOf = (id: string | null) => members.find((m) => m.user_id === id)?.full_name || null;
  const people = members.filter((m) => m.role !== "viewer");

  const toggle = async (task: TaskRow) => {
    const done_at = task.done_at ? null : new Date().toISOString();
    const db = createClient();
    // Leaves the list it was in at once; put back if refused.
    if (done_at) setOpen((prev) => prev?.filter((t) => t.id !== task.id) ?? prev);
    else setDone((prev) => prev?.filter((t) => t.id !== task.id) ?? prev);
    const { error } = await db.from("contact_tasks").update({ done_at }).eq("id", task.id);
    if (error) {
      toast.error("Não consegui atualizar a tarefa.");
    }
    announceTasksChanged(task.contact_id);
    void reload();
  };

  const reassign = async (task: TaskRow, userId: string) => {
    const { error } = await createClient().from("contact_tasks").update({ assigned_to: userId }).eq("id", task.id);
    if (error) {
      toast.error("Não consegui trocar o responsável.");
      return;
    }
    toast.success(`Agora é com ${nameOf(userId) ?? "a pessoa escolhida"}`);
    void reload();
  };

  const remove = async (task: TaskRow) => {
    if (!window.confirm(`Apagar a tarefa "${task.title}"?`)) return;
    const { error } = await createClient().from("contact_tasks").delete().eq("id", task.id);
    if (error) {
      toast.error("Não consegui apagar a tarefa.");
      return;
    }
    announceTasksChanged(task.contact_id);
    void reload();
  };

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Tarefas</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Todas as tarefas do CRM, com quem cuida de cada uma. O sino avisa quando chega a hora.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={who}
            onChange={(e) => setWho(e.target.value)}
            aria-label="De quem"
            className="h-9 rounded-md border border-border bg-card px-2 text-sm text-foreground"
          >
            <option value="me">Minhas</option>
            <option value="all">De todos</option>
            {people
              .filter((m) => m.user_id !== user?.id)
              .map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.full_name || m.email || "Sem nome"}
                </option>
              ))}
          </select>
          {canWrite ? (
            <Button type="button" onClick={() => setAdding((v) => !v)}>
              {adding ? <X className="size-4" /> : <Plus className="size-4" />}
              {adding ? "Fechar" : "Nova tarefa"}
            </Button>
          ) : null}
        </div>
      </header>

      {adding && accountId && user ? (
        <NewTaskForm
          accountId={accountId}
          userId={user.id}
          people={people.map((m) => ({ id: m.user_id, name: m.user_id === user.id ? "Para mim" : m.full_name || m.email || "Sem nome" }))}
          onCreated={(contactId) => {
            announceTasksChanged(contactId);
            void reload();
          }}
        />
      ) : null}

      <div role="tablist" aria-label="Quando" className="flex flex-wrap gap-1">
        {BUCKETS.map((b) => (
          <button
            key={b.id}
            type="button"
            role="tab"
            aria-selected={bucket === b.id}
            onClick={() => setBucket(b.id)}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm transition-colors",
              bucket === b.id ? "bg-primary-soft text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {b.label}
            {counts[b.id] ? (
              <span
                className={cn(
                  "rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
                  b.id === "overdue" ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground",
                )}
              >
                {counts[b.id]}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <section className="surface rounded-2xl p-2">
        {open === null || (bucket === "done" && done === null) ? (
          <div className="flex h-32 items-center justify-center">
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          </div>
        ) : rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            {bucket === "overdue"
              ? "Nenhuma tarefa atrasada."
              : bucket === "today"
                ? "Nada para hoje."
                : bucket === "done"
                  ? "Nenhuma tarefa feita nos últimos 30 dias."
                  : "Nenhuma tarefa aqui."}
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((task) => {
              const due = task.done_at ? null : describeDue(task.due_at, now);
              return (
                <li key={task.id} className="flex items-start gap-3 px-2 py-2.5">
                  <input
                    type="checkbox"
                    checked={Boolean(task.done_at)}
                    disabled={!canWrite}
                    onChange={() => void toggle(task)}
                    aria-label={task.done_at ? `Reabrir: ${task.title}` : `Concluir: ${task.title}`}
                    className="mt-1 size-4 shrink-0 accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                    <p className={cn("break-words text-sm text-foreground", task.done_at && "text-muted-foreground line-through")}>
                      {task.title}
                    </p>
                    <p className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      {due ? (
                        <span className={due.tone === "overdue" ? "text-destructive" : due.tone === "today" ? "text-foreground" : undefined}>
                          {due.label}
                        </span>
                      ) : null}
                      <Link href={`/contacts?contact=${task.contact_id}`} className="underline-offset-2 hover:text-foreground hover:underline">
                        {contactLabel(task.contact)}
                      </Link>
                      {task.deal_id ? (
                        <Link
                          href={`/pipelines?deal=${task.deal_id}`}
                          className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                        >
                          <GitBranch className="size-3" />
                          {task.deal?.title || "Negócio"}
                        </Link>
                      ) : null}
                      {task.conversation_id ? (
                        <Link
                          href={`/inbox?c=${task.conversation_id}`}
                          className="inline-flex items-center gap-1 underline-offset-2 hover:text-foreground hover:underline"
                        >
                          <MessageSquare className="size-3" />
                          Conversa
                        </Link>
                      ) : null}
                    </p>
                  </div>
                  {canWrite && people.length > 1 ? (
                    <select
                      value={task.assigned_to ?? ""}
                      onChange={(e) => void reassign(task, e.target.value)}
                      aria-label={`Responsável por ${task.title}`}
                      className="h-7 max-w-[9rem] shrink-0 rounded-md border border-transparent bg-transparent px-1 text-xs text-muted-foreground hover:border-border"
                    >
                      {task.assigned_to && !people.some((m) => m.user_id === task.assigned_to) ? (
                        <option value={task.assigned_to}>Fora da equipe</option>
                      ) : null}
                      {!task.assigned_to ? <option value="">Ninguém</option> : null}
                      {people.map((m) => (
                        <option key={m.user_id} value={m.user_id}>
                          {m.user_id === user?.id ? "Eu" : m.full_name || m.email || "Sem nome"}
                        </option>
                      ))}
                    </select>
                  ) : nameOf(task.assigned_to) ? (
                    <span className="shrink-0 text-xs text-muted-foreground">{nameOf(task.assigned_to)}</span>
                  ) : null}
                  {canWrite ? (
                    <button
                      type="button"
                      onClick={() => void remove(task)}
                      aria-label={`Apagar: ${task.title}`}
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                    >
                      <Trash2 className="size-3.5" />
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

// ------------------------------------------------------------

interface ContactHit {
  id: string;
  name: string | null;
  phone: string | null;
}

/** PostgREST's `or()` reads commas and parentheses as syntax. */
function searchTerm(raw: string): string {
  return raw.replace(/[,()*%\\]/g, " ").trim();
}

function NewTaskForm({
  accountId,
  userId,
  people,
  onCreated,
}: {
  accountId: string;
  userId: string;
  people: { id: string; name: string }[];
  onCreated: (contactId: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [assignee, setAssignee] = useState(userId);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<ContactHit[]>([]);
  const [contact, setContact] = useState<ContactHit | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const term = searchTerm(query);
    if (contact || term.length < 2) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void createClient()
        .from("contacts")
        .select("id, name, phone")
        .or(`name.ilike.%${term}%,phone.ilike.%${term}%`)
        .order("name", { ascending: true })
        .limit(8)
        .then(({ data }) => {
          if (alive) setHits((data ?? []) as ContactHit[]);
        });
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, contact]);

  const save = async () => {
    if (!title.trim() || !contact) return;
    setSaving(true);
    const { error } = await createClient()
      .from("contact_tasks")
      .insert({
        account_id: accountId,
        contact_id: contact.id,
        title: title.trim(),
        due_at: due ? new Date(due).toISOString() : null,
        created_by: userId,
        assigned_to: assignee || userId,
      });
    setSaving(false);
    if (error) {
      toast.error("Não consegui criar a tarefa.");
      return;
    }
    toast.success("Tarefa criada");
    onCreated(contact.id);
    setTitle("");
    setDue("");
  };

  return (
    <form
      className="surface grid gap-3 rounded-2xl p-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground sm:col-span-2">
        O que fazer
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Ex.: Ligar para confirmar a proposta"
          maxLength={200}
          autoFocus
        />
      </label>
      <div className="relative flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        <span>Contato</span>
        {contact ? (
          <div className="flex h-9 items-center justify-between rounded-md border border-border bg-muted px-3 text-sm text-foreground">
            <span className="truncate">{contact.name?.trim() || contact.phone}</span>
            <button
              type="button"
              onClick={() => {
                setContact(null);
                setQuery("");
              }}
              aria-label="Trocar contato"
              className="rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          </div>
        ) : (
          <>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (searchTerm(e.target.value).length < 2) setHits([]);
                }}
                placeholder="Nome ou telefone"
                className="pl-8"
                aria-label="Buscar contato"
              />
            </div>
            {hits.length > 0 ? (
              <ul className="absolute top-full z-10 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-md">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setContact(h);
                        setHits([]);
                      }}
                      className="flex w-full flex-col items-start px-3 py-1.5 text-left text-sm text-foreground hover:bg-muted"
                    >
                      {h.name?.trim() || h.phone}
                      {h.name && h.phone ? <span className="text-xs text-muted-foreground">{h.phone}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </div>
      <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
        Para quando (opcional)
        <Input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      {people.length > 1 ? (
        <label className="flex flex-col gap-1 text-xs font-medium text-muted-foreground">
          Para quem
          <select
            value={assignee}
            onChange={(e) => setAssignee(e.target.value)}
            className="h-9 rounded-md border border-border bg-card px-2 text-sm text-foreground"
          >
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="flex items-end sm:col-span-2">
        <Button type="submit" disabled={!title.trim() || !contact || saving}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
          Criar tarefa
        </Button>
      </div>
    </form>
  );
}
