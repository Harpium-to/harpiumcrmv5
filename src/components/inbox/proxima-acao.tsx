"use client";

import { useEffect, useState } from "react";
import { CalendarPlus, Handshake, Lightbulb } from "lucide-react";
import { toast } from "sonner";

import { TASKS_CHANGED_EVENT } from "@/components/contacts/contact-tasks";
import { RemindTomorrowButton } from "@/components/tasks/remind-tomorrow-button";
import { useCan } from "@/hooks/use-can";
import { pedirAcao, proximasAcoes, type Acao } from "@/lib/contexto/proxima-acao";
import type { Situacao } from "@/lib/contexto/situacao";
import { createClient } from "@/lib/supabase/client";

const OPEN_STATUSES = ["pending", "scheduled", "confirmed"];

const BUTTON =
  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10";

/**
 * "Próxima ação" (C7), under the context card: from deals, agenda,
 * tasks and who wrote last — no AI, nothing spent — and a button that
 * does it.
 */
export function ProximaAcao({
  conversationId,
  contactId,
  situacao,
  lastMessageAt,
}: {
  conversationId: string;
  contactId: string;
  situacao: Situacao;
  lastMessageAt?: string | null;
}) {
  const canAct = useCan("send-messages");
  const [acoes, setAcoes] = useState<Acao[]>([]);
  const [name, setName] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // A task made anywhere (this card's button included) may end the follow-up.
  useEffect(() => {
    const onChanged = () => setTick((n) => n + 1);
    window.addEventListener(TASKS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, onChanged);
  }, []);

  useEffect(() => {
    if (!canAct) return;
    const db = createClient();
    let alive = true;
    const nowIso = new Date().toISOString();
    void Promise.all([
      db.from("contacts").select("name").eq("id", contactId).maybeSingle(),
      db.from("deals").select("id").eq("contact_id", contactId).eq("status", "open").limit(1),
      db
        .from("calendar_events")
        .select("id")
        .eq("contact_id", contactId)
        .eq("kind", "appointment")
        .in("status", OPEN_STATUSES)
        .gte("starts_at", nowIso)
        .limit(1),
      db.from("calendars").select("id").eq("is_active", true).limit(1),
      db
        .from("messages")
        .select("sender_type, created_at")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(1),
      db.from("contact_tasks").select("id").eq("contact_id", contactId).is("done_at", null).limit(1),
    ]).then(([contact, deals, appts, calendars, last, tasks]) => {
      if (!alive) return;
      const lastRow = (last.data?.[0] ?? null) as { sender_type: string; created_at: string } | null;
      setName((contact.data as { name?: string | null } | null)?.name ?? null);
      setAcoes(
        proximasAcoes({
          situacao,
          temNegocioAberto: (deals.data ?? []).length > 0,
          temHorarioMarcado: !appts.error && (appts.data ?? []).length > 0,
          // No agenda in this CRM (or before 067): no "Marcar horário".
          agendaDisponivel: !calendars.error && (calendars.data ?? []).length > 0,
          ultimaDe: lastRow ? (lastRow.sender_type === "customer" ? "customer" : "team") : null,
          ultimaEm: lastRow?.created_at ?? null,
          temTarefaAberta: !tasks.error && (tasks.data ?? []).length > 0,
          now: new Date(),
        }),
      );
    });
    return () => {
      alive = false;
    };
  }, [canAct, contactId, conversationId, situacao, lastMessageAt, tick]);

  if (!canAct || acoes.length === 0) return null;

  const ask = (acao: "negocio" | "horario") => {
    if (!pedirAcao(acao, contactId)) {
      toast.info("Abra o painel do contato, à direita, para continuar.");
    }
  };

  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-muted-foreground">
      <Lightbulb className="h-3 w-3 shrink-0 text-amber-500" aria-hidden />
      <span>
        <span className="font-medium text-foreground">Próxima ação: </span>
        {acoes[0].motivo}
      </span>
      {acoes.map((a) =>
        a.kind === "followup" ? (
          <RemindTomorrowButton
            key={a.kind}
            variant="text"
            label="Follow-up amanhã"
            contactId={contactId}
            contactName={name}
            conversationId={conversationId}
            className="px-2 py-1"
          />
        ) : a.kind === "negocio" ? (
          <button key={a.kind} type="button" className={BUTTON} onClick={() => ask("negocio")}>
            <Handshake className="h-3 w-3" />
            Criar negócio
          </button>
        ) : (
          <button key={a.kind} type="button" className={BUTTON} onClick={() => ask("horario")}>
            <CalendarPlus className="h-3 w-3" />
            Marcar horário
          </button>
        ),
      )}
    </div>
  );
}
