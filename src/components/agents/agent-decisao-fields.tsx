"use client";

import { Label } from "@/components/ui/label";
import type { NadaAResponder } from "@/lib/ai/decisao";

// ============================================================
// What the agent does when there is nothing to answer, and whether it
// comes back to a customer who went quiet (101,
// docs/plano-agente-autonomo.md, Fase 1).
// ============================================================

export interface AgentDecisao {
  nadaAResponder: NadaAResponder;
  /** null = "Retomar depois" off. */
  retomarHoras: number | null;
}

const RETOMAR_OPCOES: { value: number | null; label: string }[] = [
  { value: null, label: "Não" },
  { value: 2, label: "2 h" },
  { value: 4, label: "4 h" },
  { value: 8, label: "8 h" },
  { value: 20, label: "20 h" },
];

export function AgentDecisaoFields({
  value,
  onChange,
}: {
  value: AgentDecisao;
  onChange: (next: AgentDecisao) => void;
}) {
  return (
    <div className="space-y-4 rounded-2xl bg-foreground/5 p-4">
      <div className="space-y-2">
        <Label>Quando o cliente só diz “ok” ou “obrigado”</Label>
        <div className="flex flex-wrap gap-2" role="radiogroup">
          {(
            [
              { id: "quieto", label: "Fica quieto" },
              { id: "reagir", label: "Reage com 👍" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={value.nadaAResponder === opt.id}
              data-active={value.nadaAResponder === opt.id}
              onClick={() => onChange({ ...value, nadaAResponder: opt.id })}
              className="chip"
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          O agente entende quando a conversa não precisa continuar e não manda “qualquer dúvida,
          estou à disposição”. Se você perguntou algo e o cliente respondeu “ok”, ele segue a conversa.
        </p>
      </div>

      <div className="space-y-2">
        <Label>Retomar se o cliente sumir</Label>
        <div className="flex flex-wrap gap-2" role="radiogroup">
          {RETOMAR_OPCOES.map((opt) => (
            <button
              key={opt.label}
              type="button"
              role="radio"
              aria-checked={value.retomarHoras === opt.value}
              data-active={value.retomarHoras === opt.value}
              onClick={() => onChange({ ...value, retomarHoras: opt.value })}
              className="chip px-3"
            >
              {opt.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Quando o cliente diz que vai pensar ou ver depois, o agente deixa uma mensagem curta
          agendada para esse tempo. Ela só vai se o cliente não escrever antes.
        </p>
      </div>
    </div>
  );
}
