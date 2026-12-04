"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useTranslations } from "next-intl"
import { toast } from "sonner"
import { Bot, Lightbulb, Loader2 } from "lucide-react"

import { Button } from "@/components/ui/button"
import { createClient } from "@/lib/supabase/client"
import { AGENT_ALTERNATIVE, isSuggestionKind, type SuggestionKind } from "@/lib/automations/suggestion-catalog"

// ============================================================
// A4 — what the CRM noticed it could automate (migration 093). Cards
// on screen ('new') come with "Ver como ficaria", "Agora não" and
// "Não sugerir mais"; an accepted one (last 30 days) turns into what
// its automation achieved. Before 093 the table is missing and this
// renders nothing.
// ============================================================

interface Suggestion {
  id: string
  kind: string
  status: "new" | "accepted"
  amount: number
  details: Record<string, unknown>
  automation_id: string | null
  decided_at: string | null
}

interface Outcome {
  name: string
  active: boolean
  started: number
  replied: number
}

export function SuggestionCards({ canAct, onChanged }: { canAct: boolean; onChanged?: () => void }) {
  const t = useTranslations("Automations.suggestions")
  const router = useRouter()
  const [items, setItems] = useState<Suggestion[]>([])
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    const supabase = createClient()
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString()
    const { data, error } = await supabase
      .from("automation_suggestions")
      .select("id, kind, status, amount, details, automation_id, decided_at")
      .or(`status.eq.new,and(status.eq.accepted,decided_at.gte.${since})`)
      .order("created_at", { ascending: false })
      .limit(10)
    if (error) return
    const rows = ((data ?? []) as Suggestion[]).filter((s) => isSuggestionKind(s.kind))
    setItems(rows)

    const accepted = rows.filter((s) => s.status === "accepted" && s.automation_id)
    if (accepted.length === 0) return
    const ids = accepted.map((s) => s.automation_id as string)
    const { data: autos } = await supabase.from("automations").select("id, name, is_active").in("id", ids)
    const next: Record<string, Outcome> = {}
    await Promise.all(
      ((autos ?? []) as { id: string; name: string; is_active: boolean }[]).map(async (a) => {
        const { data: r } = await supabase.rpc("automation_results", { p_automation: a.id, p_days: 30 })
        const row = (Array.isArray(r) ? r[0] : r) as { started?: number; replied?: number } | null
        next[a.id] = { name: a.name, active: a.is_active, started: row?.started ?? 0, replied: row?.replied ?? 0 }
      }),
    )
    setOutcomes(next)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function decide(s: Suggestion, action: "accept" | "dismiss" | "never") {
    setBusy(`${s.id}:${action}`)
    try {
      const res = await fetch(`/api/automations/suggestions/${s.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body.error ?? "Não deu certo")
        return
      }
      if (action === "accept" && body.automation_id) {
        toast.success(t("created"))
        router.push(`/automations/${body.automation_id}/edit`)
        return
      }
      if (action === "accept") toast.success(t("quickReplyCreated"))
      else toast.success(action === "never" ? t("neverAgain") : t("dismissed"))
      await load()
      onChanged?.()
    } finally {
      setBusy(null)
    }
  }

  // An accepted card whose automation was deleted has nothing to show.
  const visible = items.filter((s) => s.status === "new" || (s.automation_id && outcomes[s.automation_id]))
  if (visible.length === 0) return null

  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-muted-foreground">
        <Lightbulb className="h-4 w-4" aria-hidden />
        {t("title")}
      </h2>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {visible.map((s) => {
          const kind = s.kind as SuggestionKind
          if (s.status === "accepted" && s.automation_id) {
            const o = outcomes[s.automation_id]
            return (
              <div key={s.id} className="rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-semibold text-foreground">{t(`kinds.${kind}.title`)}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {o.active
                    ? t("acceptedOn", { name: o.name, replied: o.replied, started: o.started })
                    : t("acceptedOff", { name: o.name })}
                </p>
                <Link
                  href={`/automations/${s.automation_id}/edit`}
                  className="mt-2 inline-block text-sm font-medium text-primary hover:underline"
                >
                  {t("open")}
                </Link>
              </div>
            )
          }
          const stage = typeof s.details.stage_name === "string" ? s.details.stage_name : "?"
          const agent = AGENT_ALTERNATIVE[kind]
          return (
            <div key={s.id} className="rounded-xl border border-primary/30 bg-primary/5 p-4">
              <p className="text-sm font-semibold text-foreground">{t(`kinds.${kind}.title`)}</p>
              <p className="mt-1 text-sm text-foreground/90">{t(`kinds.${kind}.body`, { count: s.amount, stage })}</p>
              {kind === "quick_reply" && typeof s.details.text === "string" && (
                <blockquote className="mt-2 line-clamp-3 border-l-2 border-border pl-2 text-xs text-muted-foreground">
                  {s.details.text}
                </blockquote>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <Button size="sm" disabled={!canAct || !!busy} onClick={() => decide(s, "accept")}>
                  {busy === `${s.id}:accept` ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {kind === "quick_reply" ? t("quickReply") : t("see")}
                </Button>
                <Button size="sm" variant="ghost" disabled={!canAct || !!busy} onClick={() => decide(s, "dismiss")}>
                  {t("later")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  disabled={!canAct || !!busy}
                  onClick={() => decide(s, "never")}
                >
                  {t("never")}
                </Button>
              </div>
              {agent && (
                <Link
                  href="/agents?tab=rondas"
                  className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden />
                  {t("agent")}
                </Link>
              )}
            </div>
          )
        })}
      </div>
    </section>
  )
}
