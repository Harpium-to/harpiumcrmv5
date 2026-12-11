"use client";

import Link from "next/link";
import { MessageSquare, UserRound } from "lucide-react";

import { cn } from "@/lib/utils";
import { AnimatedNumber } from "@/components/ui/animated-number";
import type { Agent, AgentRun, AgentTask } from "@/lib/agents/types";
import type { AgentStats } from "@/lib/agents/store";
import { AgentFace } from "./agent-face";
import { compactAgo } from "./format";
import { BUSY } from "./status";

// ------------------------------------------------------------
// The stage (modo simples): the agents at work, big and alive, for
// someone who only wants to see that the operation is running.
//
//   - each active agent on its own spot: the face breathes while it
//     works, three dots while it answers, what it is doing in words;
//   - the day's numbers count up as runs land;
//   - the last replies drop in from the top as they happen.
//
// Read-only and fed by what the Agentes page already listens to (runs,
// the queue, the stats); nothing here asks the server on its own.
// ------------------------------------------------------------

const SAYING: Partial<Record<Agent["status"], string>> = {
  working: "Trabalhando",
  researching: "Pesquisando",
  talking: "Conversando",
  analyzing: "Analisando",
  waiting_reply: "Esperando o cliente",
  waiting_approval: "Esperando sua aprovação",
  paused: "Pausado",
  error: "Precisa de atenção",
};

function Dots() {
  return (
    <span aria-hidden className="fx-blink ml-1 inline-flex gap-0.5 align-middle">
      <span className="size-1.5 rounded-full bg-current" />
      <span className="size-1.5 rounded-full bg-current" />
      <span className="size-1.5 rounded-full bg-current" />
    </span>
  );
}

export function AgentsStage({
  agents,
  stats,
  runs,
  freshIds,
  currentByAgent,
}: {
  agents: Agent[] | null;
  stats: AgentStats;
  runs: AgentRun[] | null;
  freshIds: Set<string>;
  currentByAgent: Record<string, AgentTask>;
}) {
  const active = (agents ?? []).filter((a) => a.isActive);
  const runningByAgent = new Map<string, AgentRun>();
  for (const run of runs ?? []) {
    if (run.status === "running" && run.agentId && !runningByAgent.has(run.agentId)) {
      runningByAgent.set(run.agentId, run);
    }
  }
  const replies = (runs ?? [])
    .filter((r) => r.status === "replied" && (r.outputPreview || r.inboundPreview))
    .slice(0, 6);

  return (
    <section className="space-y-6">
      {/* The day in three numbers. */}
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: "Atendidos hoje", value: stats.handledToday },
          { label: "Passados para a equipe", value: stats.handoffToday },
          { label: "Atendendo agora", value: stats.running || runningByAgent.size },
        ].map((n) => (
          <div key={n.label} className="surface rounded-2xl px-5 py-4">
            <p className="text-xs text-muted-foreground">{n.label}</p>
            <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums">
              <AnimatedNumber value={n.value} />
            </p>
          </div>
        ))}
      </div>

      {/* Each agent on its spot. */}
      {active.length === 0 ? (
        <div className="surface rounded-2xl px-6 py-10 text-center text-sm text-muted-foreground">
          Nenhum agente ligado agora. Ligue um em <span className="text-foreground">Equipe</span> para vê-lo trabalhar aqui.
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {active.map((agent, i) => {
            const run = runningByAgent.get(agent.id);
            const task = currentByAgent[agent.id];
            const busy = !!run || !!task || BUSY.includes(agent.status);
            const saying = run
              ? "Respondendo"
              : task
                ? task.title
                : (SAYING[agent.status] ?? "Pronto para atender");
            return (
              <div
                key={agent.id}
                style={{ animationDelay: `${i * 70}ms` }}
                className={cn(
                  "motion-enter surface relative overflow-hidden rounded-3xl p-5 transition-shadow",
                  busy && "shadow-lg shadow-primary/20 ring-2 ring-primary/50",
                )}
              >
                <div className="relative flex items-center gap-4">
                  <span className={cn("relative", busy && "animate-[harpi-bob_2.4s_ease-in-out_infinite]")}>
                    <AgentFace
                      agent={agent}
                      working={busy}
                      className={cn(
                        "size-16 rounded-full",
                        busy ? "bg-primary/15 text-primary" : "bg-foreground/8 text-muted-foreground",
                      )}
                      iconClassName="size-7"
                    />
                    <span
                      aria-hidden
                      className={cn(
                        "absolute right-0 bottom-0 size-4 rounded-full ring-2 ring-background",
                        busy ? "animate-pulse bg-emerald-500" : agent.status === "error" ? "bg-red-500" : "bg-foreground/30",
                      )}
                    />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-lg font-medium">{agent.name}</p>
                    <p
                      className={cn(
                        "truncate text-sm",
                        busy
                          ? "text-primary"
                          : agent.status === "waiting_approval" || agent.status === "waiting_reply"
                            ? "text-amber-500"
                            : agent.status === "error"
                              ? "text-destructive"
                              : "text-muted-foreground",
                      )}
                    >
                      {saying}
                      {busy ? <Dots /> : null}
                    </p>
                  </div>
                </div>
                {run?.inboundPreview ? (
                  <p className="relative mt-4 line-clamp-2 rounded-xl bg-background/60 px-3 py-2 text-sm text-muted-foreground">
                    <UserRound className="mr-1 inline size-3.5 align-[-2px]" />
                    {run.inboundPreview}
                  </p>
                ) : null}
                <p className="relative mt-4 text-xs text-muted-foreground tabular-nums">
                  {(stats.handledByAgent[agent.id] ?? 0).toLocaleString("pt-BR")} atendimentos
                  {stats.lastRunByAgent[agent.id]
                    ? ` · último há ${compactAgo(stats.lastRunByAgent[agent.id]!)}`
                    : ""}
                </p>
              </div>
            );
          })}
        </div>
      )}

      {/* The last replies, newest on top, dropping in as they land. */}
      {replies.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            Últimas respostas
          </p>
          <ul className="space-y-2">
            {replies.map((r) => (
              <li
                key={r.id}
                className={cn(
                  "surface flex items-start gap-3 rounded-2xl px-4 py-3 text-sm",
                  freshIds.has(r.id) && "motion-enter fx-landed",
                )}
              >
                <MessageSquare className="mt-0.5 size-4 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <p className="truncate">
                    <span className="font-medium">{r.agentName}</span>
                    <span className="text-muted-foreground"> · há {compactAgo(r.finishedAt ?? r.startedAt)}</span>
                  </p>
                  <p className="line-clamp-2 text-muted-foreground">{r.outputPreview ?? r.inboundPreview}</p>
                </div>
                {r.conversationId ? (
                  <Link
                    href={`/inbox?c=${r.conversationId}`}
                    className="shrink-0 text-xs text-primary underline-offset-2 hover:underline"
                  >
                    Ver conversa
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
