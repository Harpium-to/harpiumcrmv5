"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Loader2, Sparkles, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

import { FalarBotao } from "./falar-botao"

// ============================================================
// A3 — "O que você quer automatizar?" at the top of Automações.
// The CRM's AI writes the automation, the server checks it against the
// CRM, and this box shows it in words, asks what is missing, takes
// changes in words, and saves it OFF. Without an AI key it says so and
// the recipes below do the job. "Falar" puts what was said in the box
// (plano IA áudio, Fase 4).
// ============================================================

interface Proposal {
  nome: string
  descricao: string
  gatilho: { tipo: string; config?: Record<string, unknown> }
  passos: unknown[]
}

interface DraftAnswer {
  proposta?: Proposal
  linhas?: string[]
  perguntas?: string[]
  novas_etiquetas?: string[]
  fala_com_clientes?: boolean
  error?: string
  code?: string
}

export function DescribeBox({ canCreate }: { canCreate: boolean }) {
  const t = useTranslations("Automations.describe")
  const router = useRouter()
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [creating, setCreating] = useState(false)
  const [answer, setAnswer] = useState<DraftAnswer | null>(null)
  const [reply, setReply] = useState("")
  const [adjust, setAdjust] = useState("")
  const [noAi, setNoAi] = useState(false)
  const examples = (t.raw("examples") as string[]) ?? []

  async function ask(texto: string, atual: Proposal | null) {
    if (!texto.trim() || busy) return
    setBusy(true)
    try {
      const res = await fetch("/api/automations/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ texto, atual }),
      })
      const body = (await res.json().catch(() => ({}))) as DraftAnswer
      if (res.status === 409 && body.code === "sem_ia") {
        setNoAi(true)
        return
      }
      if (!res.ok) {
        toast.error(body.error ?? "Não consegui montar agora")
        if (body.perguntas?.length) setAnswer((a) => ({ ...(a ?? {}), perguntas: body.perguntas }))
        return
      }
      // Questions alone keep the last proposal on screen.
      setAnswer((prev) => (body.proposta ? body : { ...(prev ?? {}), perguntas: body.perguntas }))
      setReply("")
      setAdjust("")
    } finally {
      setBusy(false)
    }
  }

  async function create() {
    if (!answer?.proposta || creating) return
    setCreating(true)
    try {
      const res = await fetch("/api/automations/draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ criar: answer.proposta }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body.automation_id) {
        toast.error(body.error ?? "Não consegui criar")
        return
      }
      router.push(`/automations/${body.automation_id}/edit`)
    } finally {
      setCreating(false)
    }
  }

  const proposal = answer?.proposta ?? null
  const questions = answer?.perguntas ?? []

  return (
    <section data-tom="violeta" className="grupo-suave grupo-borda rounded-2xl p-4">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
        <span className="grupo-texto flex size-7 items-center justify-center rounded-full bg-card" aria-hidden>
          <Sparkles className="h-4 w-4" />
        </span>
        {t("title")}
      </h2>

      {noAi ? (
        <p className="text-sm text-muted-foreground">{t("noAi")}</p>
      ) : (
        <>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t("placeholder")}
            className="min-h-20 bg-card text-foreground"
            maxLength={2000}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault()
                void ask(text, null)
              }
            }}
          />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {examples.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => setText(ex)}
                className="rounded-full border border-border bg-card/70 px-2 py-0.5 text-left text-[11px] text-muted-foreground hover:border-primary hover:text-foreground"
              >
                {ex}
              </button>
            ))}
            <div className="ml-auto flex items-center gap-1.5">
              {/* Speak instead of typing: the text lands in the box to be read first. */}
              <FalarBotao
                disabled={!canCreate || busy}
                onText={(falado) => setText((atual) => (atual.trim() ? `${atual.trim()} ${falado}` : falado).slice(0, 2000))}
              />
              <Button
                size="sm"
                disabled={!canCreate || busy || !text.trim()}
                onClick={() => ask(text, null)}
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {busy ? t("working") : t("submit")}
              </Button>
            </div>
          </div>
        </>
      )}

      {(proposal || questions.length > 0) && (
        <div className="mt-4 space-y-3 rounded-lg border border-border bg-background p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {proposal && <p className="text-sm font-semibold text-foreground">{proposal.nome}</p>}
              {proposal && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {answer?.fala_com_clientes && <Badge>{t("talksToCustomers")}</Badge>}
                  <Badge>{t("bornOff")}</Badge>
                  {(answer?.novas_etiquetas ?? []).length > 0 && (
                    <Badge>{t("newTags", { tags: (answer?.novas_etiquetas ?? []).join(", ") })}</Badge>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              aria-label={t("discard")}
              onClick={() => setAnswer(null)}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {proposal && (answer?.linhas ?? []).length > 0 && (
            <div>
              <p className="mb-1 text-[11px] uppercase tracking-wide text-muted-foreground">{t("understood")}</p>
              <ul className="space-y-0.5 text-sm text-foreground">
                {(answer?.linhas ?? []).map((l, i) => (
                  <li key={i} className={cn(/^\s/.test(l) && "pl-4 text-muted-foreground")}>
                    {l}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {questions.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/5 p-2">
              <p className="mb-1 text-[11px] uppercase tracking-wide text-amber-600 dark:text-amber-400">
                {t("questions")}
              </p>
              <ul className="mb-2 list-disc space-y-0.5 pl-5 text-sm text-foreground">
                {questions.map((q) => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
              <div className="flex gap-2">
                <input
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                  placeholder={t("answerPlaceholder")}
                  className="min-w-0 flex-1 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      void ask(`${text}\n\nRespostas: ${reply}`, proposal)
                    }
                  }}
                />
                <Button size="sm" variant="outline" disabled={busy || !reply.trim()} onClick={() => ask(`${text}\n\nRespostas: ${reply}`, proposal)}>
                  {t("answer")}
                </Button>
              </div>
            </div>
          )}

          {proposal && (
            <>
              <div className="flex gap-2">
                <input
                  value={adjust}
                  onChange={(e) => setAdjust(e.target.value)}
                  placeholder={t("adjustPlaceholder")}
                  className="min-w-0 flex-1 rounded-md border border-border bg-muted px-2 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      void ask(adjust, proposal)
                    }
                  }}
                />
                <Button size="sm" variant="outline" disabled={busy || !adjust.trim()} onClick={() => ask(adjust, proposal)}>
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {t("adjust")}
                </Button>
              </div>
              <div className="flex justify-end">
                <Button disabled={!canCreate || creating} onClick={create}>
                  {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {creating ? t("creating") : t("create")}
                </Button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}

function Badge({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
      {children}
    </span>
  )
}
