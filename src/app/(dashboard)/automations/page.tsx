"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import {
  Zap,
  Plus,
  MoreVertical,
  Copy,
  Pencil,
  Trash2,
  FileText,
  MessageCircle,
  Clock,
  Users,
  PhoneCall,
  Loader2,
  Receipt,
  UserPlus,
  CalendarX,
  HeartHandshake,
  ChevronDown,
  AlertTriangle,
  ChefHat,
  Rocket,
  Power,
  PowerOff,
} from "lucide-react"

import { createClient } from "@/lib/supabase/client"
import { useCan } from "@/hooks/use-can"
import { useTranslations } from "next-intl"
import type { Automation } from "@/types"
import { Button } from "@/components/ui/button"
import { GatedButton } from "@/components/ui/gated-button"
import { Switch } from "@/components/ui/switch"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AUTOMATION_TEMPLATES,
  RECIPE_ORDER,
  STARTER_ORDER,
  isOldFollowUp,
  type TemplateSlug,
} from "@/lib/automations/templates"
import { triggerMeta, formatRelative } from "@/lib/automations/trigger-meta"
import { cn } from "@/lib/utils"
import { ItemContextMenu } from "@/components/ui/context-menu"
import { HelpTip } from "@/components/help/help-tip";
import { DescribeBox } from "@/components/automations/describe-box"
import { SuggestionCards } from "@/components/automations/suggestion-cards"

const TEMPLATE_ICON: Record<TemplateSlug, typeof Zap> = {
  welcome_message: MessageCircle,
  out_of_office: Clock,
  lead_qualifier: Users,
  follow_up_3: PhoneCall,
  budget_no_reply: Receipt,
  lead_no_first_contact: UserPlus,
  no_show_rebook: CalendarX,
  post_sale: HeartHandshake,
}

/** What an automation achieved in 30 days (automation_results, 093). */
interface Results {
  started: number
  messages: number
  replied: number
  stopped: number
  failed: number
}

export default function AutomationsPage() {
  const router = useRouter()
  const canCreate = useCan("send-messages")
  const t = useTranslations("Automations.list")
  const [automations, setAutomations] = useState<Automation[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Automation | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [oldFollowUps, setOldFollowUps] = useState<Set<string>>(new Set())
  const [results, setResults] = useState<Record<string, Results>>({})
  const [swapping, setSwapping] = useState<string | null>(null)
  const [recipesOpen, setRecipesOpen] = useState(true)

  async function load() {
    try {
      const supabase = createClient()
      const { data, error: fetchErr } = await supabase
        .from("automations")
        .select("*")
        .order("created_at", { ascending: false })
      if (fetchErr) throw fetchErr
      const list = (data ?? []) as Automation[]
      setAutomations(list)
      void loadExtras(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha ao carregar as automações")
    }
  }

  /** The old "Lembrete de retorno" shape, and each automation's 30 days. */
  async function loadExtras(list: Automation[]) {
    const supabase = createClient()
    const candidates = list.filter((a) => a.trigger_type === "new_message_received").map((a) => a.id)
    if (candidates.length > 0) {
      const { data: steps } = await supabase
        .from("automation_steps")
        .select("automation_id, step_type, position")
        .in("automation_id", candidates)
        .is("parent_step_id", null)
        .order("position", { ascending: true })
      const byAutomation = new Map<string, { step_type: string }[]>()
      for (const s of (steps ?? []) as { automation_id: string; step_type: string }[]) {
        const arr = byAutomation.get(s.automation_id) ?? []
        arr.push(s)
        byAutomation.set(s.automation_id, arr)
      }
      setOldFollowUps(
        new Set(candidates.filter((id) => isOldFollowUp("new_message_received", byAutomation.get(id) ?? []))),
      )
    } else {
      setOldFollowUps(new Set())
    }

    const ran = list.filter((a) => a.execution_count > 0).slice(0, 30)
    const next: Record<string, Results> = {}
    await Promise.all(
      ran.map(async (a) => {
        const { data: r, error: rErr } = await supabase.rpc("automation_results", { p_automation: a.id, p_days: 30 })
        if (rErr) return
        const row = (Array.isArray(r) ? r[0] : r) as Results | null
        if (row) next[a.id] = row
      }),
    )
    setResults(next)
  }

  async function swapFollowUp(a: Automation) {
    setSwapping(a.id)
    try {
      const res = await fetch(`/api/automations/${a.id}/trocar-follow-up`, { method: "POST" })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(body?.error ?? t("toasts.updateError"))
        return
      }
      toast.success(body.active || !a.is_active ? t("oldFollowUpSwapped") : t("oldFollowUpSwappedOff"))
      await load()
    } finally {
      setSwapping(null)
    }
  }

  useEffect(() => {
    load()
  }, [])

  async function toggleActive(a: Automation, next: boolean) {
    // Optimistic flip so the switch feels instant.
    setAutomations((prev) =>
      prev?.map((x) => (x.id === a.id ? { ...x, is_active: next } : x)) ?? prev,
    )
    const res = await fetch(`/api/automations/${a.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ is_active: next }),
    })
    if (!res.ok) {
      // Roll back on error.
      setAutomations((prev) =>
        prev?.map((x) => (x.id === a.id ? { ...x, is_active: !next } : x)) ?? prev,
      )
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? t("toasts.updateError"))
      return
    }
    toast.success(next ? t("toasts.activated") : t("toasts.paused"))
  }

  async function duplicate(a: Automation) {
    const res = await fetch(`/api/automations/${a.id}/duplicate`, { method: "POST" })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? t("toasts.duplicateError"))
      return
    }
    toast.success(t("toasts.duplicated"))
    load()
  }

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    const res = await fetch(`/api/automations/${pendingDelete.id}`, { method: "DELETE" })
    setDeleting(false)
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      toast.error(body?.error ?? t("toasts.deleteError"))
      return
    }
    toast.success(t("toasts.deleted"))
    setPendingDelete(null)
    load()
  }

  async function startFromTemplate(slug: TemplateSlug) {
    router.push(`/automations/new?template=${slug}`)
  }

  if (error) {
    return (
      <div className="flex h-64 flex-col items-center justify-center gap-2">
        <p className="text-sm text-red-400">{error}</p>
        <Button variant="outline" onClick={() => window.location.reload()}>
          {t("retry")}
        </Button>
      </div>
    )
  }

  if (automations === null) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    )
  }

  const showStarters = automations.length < 3

  const templateCard = (slug: TemplateSlug) => {
    const tpl = AUTOMATION_TEMPLATES[slug]
    const Icon = TEMPLATE_ICON[slug]
    return (
      <button
        key={slug}
        onClick={() => startFromTemplate(slug)}
        className="group flex flex-col items-start rounded-xl border border-border bg-card p-4 text-left shadow-xs transition-[border-color,box-shadow] hover:border-foreground/20 hover:shadow-sm"
      >
        {/* The section's tone (data-tom on the panel around it). */}
        <div className="grupo-suave grupo-texto mb-3 flex h-9 w-9 items-center justify-center rounded-lg">
          <Icon className="h-5 w-5" />
        </div>
        <div className="text-sm font-semibold text-foreground">{tpl.name}</div>
        <p className="mt-1 text-xs text-muted-foreground">{tpl.description}</p>
      </button>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-foreground">
            {t("title")}
            <HelpTip id="automations.overview" />
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("subtitle")}
          </p>
        </div>
        <GatedButton
          canAct={canCreate}
          gateReason="criar automações"
          onClick={() => router.push("/automations/new")}
          className="bg-primary text-primary-foreground hover:bg-primary/90"
        >
          <Plus className="h-4 w-4" />
          {t("create")}
        </GatedButton>
      </div>

      <DescribeBox canCreate={canCreate} />

      <SuggestionCards canAct={canCreate} onChanged={load} />

      {/* Each block in its own tone, so the page reads as parts:
          describe (violet, above), recipes (blue), first steps
          (amber), and the CRM's own automations. */}
      <section data-tom="azul" className="grupo-suave grupo-borda rounded-2xl p-4">
        <button
          type="button"
          onClick={() => setRecipesOpen((v) => !v)}
          className="flex items-center gap-2 text-sm font-semibold text-foreground"
          aria-expanded={recipesOpen}
        >
          <span className="grupo-texto flex size-7 items-center justify-center rounded-full bg-card" aria-hidden>
            <ChefHat className="h-4 w-4" />
          </span>
          {t("recipesTitle")}
          <ChevronDown
            className={cn("h-4 w-4 text-muted-foreground transition-transform", !recipesOpen && "-rotate-90")}
          />
        </button>
        {recipesOpen && (
          <>
            <p className="mt-1 mb-3 pl-9 text-xs text-muted-foreground">{t("recipesHint")}</p>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-5">
              {RECIPE_ORDER.map(templateCard)}
            </div>
          </>
        )}
      </section>

      {showStarters && (
        <section data-tom="ambar" className="grupo-suave grupo-borda rounded-2xl p-4">
          <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="grupo-texto flex size-7 items-center justify-center rounded-full bg-card" aria-hidden>
              <Rocket className="h-4 w-4" />
            </span>
            {t("startersTitle")}
          </h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">{STARTER_ORDER.map(templateCard)}</div>
        </section>
      )}

      {automations.length > 0 ? (
        <h2 data-tom="ardosia" className="flex items-center gap-2 pt-2 text-sm font-semibold text-foreground">
          <span className="grupo-suave grupo-texto flex size-7 items-center justify-center rounded-full" aria-hidden>
            <Zap className="h-4 w-4" />
          </span>
          {t("yoursTitle")}
          <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
            {automations.length}
          </span>
        </h2>
      ) : null}

      {automations.length === 0 ? (
        <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/40">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10">
            <Zap className="h-6 w-6 text-primary" />
          </div>
          <p className="mt-3 text-sm font-medium text-foreground">{t("emptyTitle")}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {t("emptyDesc")}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {automations.map((a) => (
            <AutomationCard
              key={a.id}
              automation={a}
              onToggle={(next) => toggleActive(a, next)}
              onEdit={() => router.push(`/automations/${a.id}/edit`)}
              onDuplicate={() => duplicate(a)}
              onLogs={() => router.push(`/automations/${a.id}/logs`)}
              onDelete={() => setPendingDelete(a)}
              oldFollowUp={oldFollowUps.has(a.id)}
              onSwap={() => swapFollowUp(a)}
              swapping={swapping === a.id}
              results={results[a.id] ?? null}
              t={t}
            />
          ))}
        </ul>
      )}

      <Dialog open={!!pendingDelete} onOpenChange={(v) => !v && setPendingDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("deleteTitle")}</DialogTitle>
            <DialogDescription>
              {t("deleteDesc", { name: pendingDelete?.name ?? "" })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setPendingDelete(null)}
              disabled={deleting}
            >
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              onClick={confirmDelete}
              disabled={deleting}
            >
              {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {t("delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function AutomationCard({
  automation,
  onToggle,
  onEdit,
  onDuplicate,
  onLogs,
  onDelete,
  oldFollowUp,
  onSwap,
  swapping,
  results,
  t,
}: {
  automation: Automation
  onToggle: (next: boolean) => void
  onEdit: () => void
  onDuplicate: () => void
  onLogs: () => void
  onDelete: () => void
  oldFollowUp: boolean
  onSwap: () => void
  swapping: boolean
  results: Results | null
  t: ReturnType<typeof useTranslations>
}) {
  const meta = triggerMeta(automation.trigger_type)
  return (
    <li className="rounded-xl border border-border bg-card transition-colors hover:border-border">
      {/* Right-click: the same actions as the ⋮ menu, plus the switch. */}
      <ItemContextMenu
        actions={[
          { label: t("edit"), icon: Pencil, onSelect: onEdit },
          { label: t("duplicate"), icon: Copy, onSelect: onDuplicate },
          automation.is_active
            ? { label: t("deactivate"), icon: PowerOff, onSelect: () => onToggle(false) }
            : { label: t("activate"), icon: Power, onSelect: () => onToggle(true) },
          { label: t("viewLogs"), icon: FileText, onSelect: onLogs },
          "separator",
          { label: t("delete"), icon: Trash2, destructive: true, onSelect: onDelete },
        ]}
      >
        <div className="flex items-center gap-4 p-4">
          <div
            className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-primary/10"
            aria-hidden
          >
            <Zap className="h-5 w-5 text-primary" />
          </div>

          <button
            type="button"
            onClick={onEdit}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                {automation.name}
              </span>
              {automation.is_active && (
                <span className="relative flex h-2 w-2" aria-label="active">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
              )}
            </div>
            {automation.description && (
              <p className="mt-0.5 truncate text-xs text-muted-foreground">{automation.description}</p>
            )}
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span
                className={cn(
                  "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium",
                  meta.pillClass,
                )}
              >
                {meta.label}
              </span>
              <span className="tabular-nums">
                {automation.execution_count === 1
                  ? t("runs", { count: automation.execution_count })
                  : t("runsPlural", { count: automation.execution_count })}
              </span>
              <span aria-hidden>·</span>
              <span>{t("lastRun", { time: formatRelative(automation.last_executed_at) })}</span>
            </div>
            {results && results.started > 0 && (
              <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">{t("results", { ...results })}</p>
            )}
          </button>

          <div className="flex items-center gap-3">
            <Switch
              checked={automation.is_active}
              onCheckedChange={(v) => onToggle(!!v)}
              aria-label={automation.is_active ? t("deactivate") : t("activate")}
            />

            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Abrir menu"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[popup-open]:bg-muted"
              >
                <MoreVertical className="h-4 w-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={onEdit}>
                  <Pencil className="h-4 w-4" />
                  {t("edit")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onDuplicate}>
                  <Copy className="h-4 w-4" />
                  {t("duplicate")}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onLogs}>
                  <FileText className="h-4 w-4" />
                  {t("viewLogs")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={onDelete}>
                  <Trash2 className="h-4 w-4" />
                  {t("delete")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
        {oldFollowUp && (
          <div className="flex flex-wrap items-center gap-2 border-t border-amber-500/30 bg-amber-500/5 px-4 py-2 text-xs text-foreground">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden />
            <span className="min-w-0 flex-1">{t("oldFollowUp")}</span>
            <Button size="sm" variant="outline" onClick={onSwap} disabled={swapping}>
              {swapping ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {t("oldFollowUpSwap")}
            </Button>
          </div>
        )}
      </ItemContextMenu>
    </li>
  )
}
