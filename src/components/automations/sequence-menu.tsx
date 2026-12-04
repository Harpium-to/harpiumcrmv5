"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { ListOrdered, Loader2, Play, Square } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

// ============================================================
// A2.6 — start a sequence from the CRM: one contact in the
// conversation's side panel (with "Parar" in sight while it runs), or
// several from Contatos. The rules are the extension's: see
// lib/api/v1/sequences.ts.
// ============================================================

interface Sequence {
  id: string
  name: string
  messages: number
  duration_minutes: number
  stop_on_reply: boolean
  running: boolean
}

function duration(min: number): string {
  if (min < 60) return `${min} min`
  if (min < 1440) return `${Math.round(min / 60)} h`
  return `${Math.round(min / 1440)} dia(s)`
}

async function fetchSequences(contactId?: string): Promise<Sequence[] | null> {
  const res = await fetch(`/api/sequencias${contactId ? `?contact_id=${contactId}` : ""}`, { cache: "no-store" })
  if (!res.ok) return null
  const body = await res.json().catch(() => ({}))
  return (body.sequences ?? []) as Sequence[]
}

async function start(sequenceId: string, contactIds: string[]) {
  const res = await fetch(`/api/sequencias/${sequenceId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ acao: "iniciar", contact_ids: contactIds }),
  })
  const body = await res.json().catch(() => ({}))
  return { ok: res.ok, body } as {
    ok: boolean
    body: { started?: number; failed?: { contact_id: string; error: string }[]; left?: number; error?: string }
  }
}

/** The conversation's side panel: what runs for this contact, and starting one. */
export function SequencePanel({
  contactId,
  canAct,
  className,
}: {
  contactId: string
  canAct: boolean
  className?: string
}) {
  const [list, setList] = useState<Sequence[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => setList(await fetchSequences(contactId)), [contactId])
  useEffect(() => {
    void load()
  }, [load])

  if (!list || list.length === 0) return null
  const running = list.filter((s) => s.running)
  const idle = list.filter((s) => !s.running)

  async function begin(s: Sequence) {
    setBusy(s.id)
    try {
      const { ok, body } = await start(s.id, [contactId])
      const fail = body.failed?.[0]?.error ?? body.error
      if (!ok || (body.started ?? 0) === 0) toast.error(fail ?? "Não consegui iniciar")
      else toast.success(`Sequência "${s.name}" iniciada.`)
      await load()
    } finally {
      setBusy(null)
    }
  }

  async function stop(s: Sequence) {
    setBusy(s.id)
    try {
      const res = await fetch(`/api/sequencias/${s.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ acao: "parar", contact_id: contactId }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error ?? "Não consegui parar")
      else toast.success(`Sequência "${s.name}" parada.`)
      await load()
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className={className}>
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <ListOrdered className="h-3 w-3" />
        Sequências
        {canAct && idle.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              className="ml-auto inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal text-primary hover:bg-primary/10"
              aria-label="Iniciar sequência"
            >
              <Play className="h-3 w-3" />
              Iniciar
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-56">
              {idle.map((s) => (
                <DropdownMenuItem key={s.id} onClick={() => begin(s)} disabled={!!busy}>
                  <div className="min-w-0">
                    <div className="truncate text-sm">{s.name}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {s.messages} mensagem(ns) em {duration(s.duration_minutes)}
                      {s.stop_on_reply ? " · para se responder" : ""}
                    </div>
                  </div>
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <div className="mt-2 space-y-1.5">
        {running.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">Nenhuma em andamento.</p>
        ) : (
          running.map((s) => (
            <div key={s.id} className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5">
              <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span className="min-w-0 flex-1 truncate text-xs text-foreground">{s.name}</span>
              {canAct && (
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" disabled={!!busy} onClick={() => stop(s)}>
                  {busy === s.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <Square className="h-3 w-3" />}
                  Parar
                </Button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** Contatos: start one sequence for the selected contacts. */
export function SequenceBulkButton({ contactIds, canAct }: { contactIds: string[]; canAct: boolean }) {
  const [list, setList] = useState<Sequence[] | null>(null)
  const [busy, setBusy] = useState(false)

  async function open() {
    if (list === null) setList((await fetchSequences()) ?? [])
  }

  async function begin(s: Sequence) {
    const ids = contactIds.slice(0, 30)
    const more = contactIds.length - ids.length
    const ask =
      `Iniciar "${s.name}" para ${ids.length} contato(s)? A primeira mensagem sai agora.` +
      (more > 0 ? ` (Vão os primeiros 30; os outros ${more}, numa segunda vez.)` : "")
    if (!window.confirm(ask)) return
    setBusy(true)
    try {
      const { ok, body } = await start(s.id, ids)
      if (!ok) {
        toast.error(body.error ?? "Não consegui iniciar")
        return
      }
      const failed = body.failed ?? []
      const parts = [`${body.started ?? 0} iniciada(s)`]
      if (failed.length) parts.push(`${failed.length} não (${failed[0].error})`)
      if (body.left) parts.push(`${body.left} ficaram para depois: tente de novo`)
      if ((body.started ?? 0) > 0) toast.success(parts.join(" · "))
      else toast.error(parts.join(" · "))
    } finally {
      setBusy(false)
    }
  }

  return (
    <DropdownMenu onOpenChange={(o) => o && void open()}>
      <DropdownMenuTrigger
        disabled={!canAct || busy}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
      >
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Play className="size-4" />}
        Iniciar sequência
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {list === null ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">Carregando…</div>
        ) : list.length === 0 ? (
          <div className="px-2 py-1.5 text-xs text-muted-foreground">
            Nenhuma sequência ligada.{" "}
            <Link href="/automations/new" className="text-primary hover:underline">
              Criar uma
            </Link>
          </div>
        ) : (
          list.map((s) => (
            <DropdownMenuItem key={s.id} onClick={() => begin(s)}>
              <div className="min-w-0">
                <div className="truncate text-sm">{s.name}</div>
                <div className="text-[11px] text-muted-foreground">
                  {s.messages} mensagem(ns) em {duration(s.duration_minutes)}
                </div>
              </div>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
