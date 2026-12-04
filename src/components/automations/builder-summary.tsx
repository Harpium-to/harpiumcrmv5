"use client"

import { useState } from "react"
import { toast } from "sonner"
import { ChevronDown, FlaskConical, Loader2, Send, Sparkles } from "lucide-react"

import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/client"
import { cn } from "@/lib/utils"
import {
  describeRunOptions,
  describeSteps,
  describeTrigger,
  type NameMaps,
  type StepLike,
} from "@/lib/assistente/tools/descrever"
import { toModelSteps } from "@/lib/automations/pedido"
import type { TimelineItem } from "@/lib/automations/simular"
import type { AutomationTriggerType } from "@/types"

// ============================================================
// The top of the editor (A3.5 and A3.7): the automation in Portuguese,
// "Mudar com palavras", "Simular" (the timeline for one contact) and
// "Enviar teste". Nothing here saves: a change in words lands in the
// editor, and the person saves it as usual.
// ============================================================

export interface SummaryStep {
  step_type: string
  step_config: Record<string, unknown>
  branches?: { yes: SummaryStep[]; no: SummaryStep[] }
}

export interface Applied {
  trigger_type: AutomationTriggerType
  trigger_config: Record<string, unknown>
  steps: SummaryStep[]
}

interface Contact {
  id: string
  name: string
}

export function BuilderSummary({
  name,
  triggerType,
  triggerConfig,
  steps,
  names,
  onApply,
}: {
  name: string
  triggerType: AutomationTriggerType
  triggerConfig: Record<string, unknown>
  steps: SummaryStep[]
  names: NameMaps
  onApply: (next: Applied) => void
}) {
  const [open, setOpen] = useState(true)
  const [words, setWords] = useState("")
  const [changing, setChanging] = useState(false)
  const [timeline, setTimeline] = useState<TimelineItem[] | null>(null)
  const [zone, setZone] = useState<string | null>(null)
  const [contact, setContact] = useState<Contact | null>(null)
  const [simulating, setSimulating] = useState(false)
  const [search, setSearch] = useState("")
  const [found, setFound] = useState<Contact[]>([])
  const [sending, setSending] = useState(false)

  const lines = [
    describeTrigger(triggerType, triggerConfig, names),
    ...describeSteps(steps as StepLike[], names),
    ...describeRunOptions(triggerType, triggerConfig),
  ]

  async function changeInWords() {
    if (!words.trim() || changing) return
    setChanging(true)
    try {
      const res = await fetch("/api/automations/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          texto: words,
          atual: {
            nome: name,
            gatilho: { tipo: triggerType, config: triggerConfig },
            passos: toModelSteps(steps),
          },
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.resolvido) {
        const questions: string[] = body.perguntas ?? []
        toast.error(body.error ?? (questions.length ? questions.join(" ") : "Não consegui mudar"))
        return
      }
      if ((body.perguntas ?? []).length > 0) {
        toast.message("Ficou uma dúvida", { description: (body.perguntas as string[]).join(" ") })
      }
      const newTags: string[] = body.novas_etiquetas ?? []
      onApply({
        trigger_type: body.resolvido.trigger_type,
        trigger_config: body.resolvido.trigger_config ?? {},
        steps: clean(body.resolvido.steps ?? []),
      })
      toast.success(
        newTags.length
          ? `Mudei. Escolha a etiqueta ${newTags.join(", ")} no passo (ela ainda não existe) e salve.`
          : "Mudei. Confira e salve.",
      )
      setWords("")
      setTimeline(null)
    } finally {
      setChanging(false)
    }
  }

  async function simulate(contactId?: string) {
    setSimulating(true)
    try {
      const res = await fetch("/api/automations/simular", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger_type: triggerType,
          trigger_config: triggerConfig,
          steps,
          contact_id: contactId ?? contact?.id,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error ?? "Não consegui simular")
        return
      }
      setTimeline(body.itens ?? [])
      setZone(body.fuso ?? null)
      setContact(body.contato ?? null)
    } finally {
      setSimulating(false)
    }
  }

  async function findContacts(q: string) {
    setSearch(q)
    if (q.trim().length < 2) {
      setFound([])
      return
    }
    const supabase = createClient()
    const term = q.trim().replace(/[%,()]/g, " ")
    const { data } = await supabase
      .from("contacts")
      .select("id, name, phone")
      .or(`name.ilike.%${term}%,phone.ilike.%${term}%`)
      .limit(6)
    setFound(((data ?? []) as { id: string; name: string | null; phone: string | null }[]).map((c) => ({
      id: c.id,
      name: c.name || c.phone || "Sem nome",
    })))
  }

  async function sendTest() {
    if (!contact || sending) return
    if (!window.confirm(`Mandar UMA mensagem de teste, com todos os textos desta automação, para ${contact.name}?`)) return
    setSending(true)
    try {
      const res = await fetch("/api/automations/simular", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger_type: triggerType,
          trigger_config: triggerConfig,
          steps,
          contact_id: contact.id,
          enviar: true,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error ?? "Não consegui enviar o teste")
        return
      }
      toast.success(`Teste enviado para ${contact.name}.`)
    } finally {
      setSending(false)
    }
  }

  const fmt = (iso: string) =>
    new Intl.DateTimeFormat("pt-BR", {
      weekday: "short",
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: zone ?? undefined,
    }).format(new Date(iso))

  return (
    <div className="flex-shrink-0 border-b border-border bg-card/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground"
        aria-expanded={open}
      >
        Resumo
        <ChevronDown className={cn("h-4 w-4 transition-transform", !open && "-rotate-90")} />
      </button>
      {open && (
        <div className="max-h-[40vh] space-y-3 overflow-y-auto px-4 pb-3">
          <ul className="space-y-0.5 text-sm text-foreground">
            {lines.map((l, i) => (
              <li key={i} className={cn("whitespace-pre-wrap", /^\s/.test(l) && "pl-4 text-muted-foreground")}>
                {l}
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap gap-2">
            <input
              value={words}
              onChange={(e) => setWords(e.target.value)}
              placeholder='Mudar com palavras: "muda a segunda espera para 5 dias"'
              className="min-w-0 flex-1 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault()
                  void changeInWords()
                }
              }}
            />
            <Button size="sm" variant="outline" disabled={changing || !words.trim()} onClick={changeInWords}>
              {changing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
              Mudar
            </Button>
            <Button size="sm" variant="outline" disabled={simulating} onClick={() => simulate()}>
              {simulating ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
              Simular
            </Button>
          </div>

          {timeline && (
            <div className="rounded-lg border border-border bg-background p-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>
                  Para {contact ? <strong className="text-foreground">{contact.name}</strong> : "um contato de exemplo"}, começando agora:
                </span>
                <div className="relative">
                  <input
                    value={search}
                    onChange={(e) => void findContacts(e.target.value)}
                    placeholder="Outro contato…"
                    className="w-40 rounded-md border border-border bg-muted px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none"
                  />
                  {found.length > 0 && (
                    <ul className="absolute z-20 mt-1 w-56 rounded-md border border-border bg-popover p-1 shadow-lg">
                      {found.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="w-full rounded px-2 py-1 text-left text-xs hover:bg-muted"
                            onClick={() => {
                              setFound([])
                              setSearch("")
                              void simulate(c.id)
                            }}
                          >
                            {c.name}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                {contact && (
                  <Button size="sm" variant="ghost" className="ml-auto h-7" disabled={sending} onClick={sendTest}>
                    {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Enviar teste para {contact.name}
                  </Button>
                )}
              </div>
              <ol className="space-y-1 text-sm">
                {timeline.map((it, i) => (
                  <li key={i} className="flex gap-3" style={{ paddingLeft: it.depth * 16 }}>
                    <span className="w-28 shrink-0 text-xs tabular-nums text-muted-foreground">
                      {it.at ? fmt(it.at) : ""}
                    </span>
                    <span
                      className={cn(
                        it.kind === "send" && "text-foreground",
                        it.kind === "note" && "italic text-muted-foreground",
                        (it.kind === "wait" || it.kind === "start") && "text-muted-foreground",
                        it.kind === "branch" && "font-medium text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {it.text}
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** Steps from the server, without the marker of a tag still to be created. */
function clean(steps: SummaryStep[]): SummaryStep[] {
  return steps.map((s) => {
    const cfg = { ...(s.step_config ?? {}) }
    delete cfg.__etiqueta_nova
    return {
      step_type: s.step_type,
      step_config: cfg,
      ...(s.branches ? { branches: { yes: clean(s.branches.yes ?? []), no: clean(s.branches.no ?? []) } } : {}),
    }
  })
}
