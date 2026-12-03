"use client";

import { Loader2 } from "lucide-react";

import { OptionSelect } from "@/components/agenda/option-select";
import { useAccountTags } from "@/hooks/use-account-tags";
import type { AgentAudienceMode } from "@/lib/agents/types";

const MODES: { value: AgentAudienceMode; label: string }[] = [
  { value: "todos", label: "Todos os contatos" },
  { value: "com_etiquetas", label: "Só contatos com estas etiquetas" },
  { value: "sem_etiquetas", label: "Todos, menos contatos com estas etiquetas" },
];

/**
 * "Atende" (090): everyone, only contacts with some tags (a support
 * agent for "Cliente"), or everyone but them. Tags first, keywords
 * after: an agent never takes a contact this rule leaves out.
 */
export function AgentAudienceField({
  mode,
  tagIds,
  onChange,
}: {
  mode: AgentAudienceMode;
  tagIds: string[];
  onChange: (next: { mode: AgentAudienceMode; tagIds: string[] }) => void;
}) {
  const { tags, loading } = useAccountTags(mode !== "todos");
  const toggle = (id: string) =>
    onChange({
      mode,
      tagIds: tagIds.includes(id) ? tagIds.filter((t) => t !== id) : [...tagIds, id],
    });

  return (
    <div className="space-y-2">
      <OptionSelect
        value={mode}
        onChange={(next) => onChange({ mode: next as AgentAudienceMode, tagIds })}
        options={MODES}
        ariaLabel="Quem o agente atende"
        className="w-full sm:w-80"
      />
      {mode !== "todos" ? (
        loading ? (
          <p className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3 animate-spin" /> Carregando etiquetas…
          </p>
        ) : tags.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            Este CRM ainda não tem etiquetas. Crie em Contatos ou pela conversa.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => {
              const selected = tagIds.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => toggle(tag.id)}
                  className={`inline-flex cursor-pointer items-center rounded-full px-2.5 py-0.5 text-xs font-medium transition-colors ${
                    selected
                      ? "ring-2 ring-primary ring-offset-1 ring-offset-border"
                      : "opacity-60 hover:opacity-100"
                  }`}
                  style={{ backgroundColor: `${tag.color}20`, color: tag.color }}
                >
                  {tag.name}
                </button>
              );
            })}
          </div>
        )
      ) : null}
    </div>
  );
}
