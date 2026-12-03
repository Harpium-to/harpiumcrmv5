import Link from 'next/link'
import { CheckCircle2, Circle, CircleDashed, LifeBuoy } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { ptBR } from 'date-fns/locale'

import { setupStepLabel, type SetupProgress } from '@/lib/agencia/primeiros-passos'
import { ActivateCrmButton, ResolveHelpButton } from './setup-actions'

// ============================================================
// The first steps on the agency's side (docs/plano-primeiros-passos.md,
// Fase 5): who asked for help and with what, which CRMs are ready to be
// "Ativo", and one CRM's list as numbers. Nothing here reads the CRM's
// content: it fits any consent level.
// ============================================================

export interface HelpItem {
  accountId: string
  crmName: string
  requestId: string
  step: SetupProgress['help'][number]['step']
  requester: string | null
  createdAt: string
  /** The step got done after the request was made. */
  stepDone: boolean
}

/** Open requests across every CRM, oldest first. */
export function helpItems(
  rows: { id: string; name: string; setup: SetupProgress | null }[],
  names: Map<string, string>,
): HelpItem[] {
  return rows
    .flatMap((r) =>
      (r.setup?.help ?? []).map((h) => ({
        accountId: r.id,
        crmName: r.name,
        requestId: h.id,
        step: h.step,
        requester: h.requestedBy ? (names.get(h.requestedBy) ?? null) : null,
        createdAt: h.createdAt,
        stepDone: r.setup?.steps.find((s) => s.id === h.step)?.status === 'done',
      })),
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

/** "há 2 horas". */
const ago = (iso: string) => formatDistanceToNow(new Date(iso), { addSuffix: true, locale: ptBR })

export function HelpRequestsList({
  items,
  showCrm = true,
}: {
  items: HelpItem[]
  /** On one CRM's page its name would only repeat the title. */
  showCrm?: boolean
}) {
  return (
    <ul className="divide-y divide-border">
      {items.map((h) => (
        <li
          key={h.requestId}
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
        >
          <div className="flex min-w-0 gap-2.5">
            <LifeBuoy className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">
                {showCrm ? (
                  <>
                    <Link href={`/agencia/${h.accountId}`} className="hover:underline">
                      {h.crmName}
                    </Link>
                    {' · '}
                  </>
                ) : null}
                {setupStepLabel(h.step)}
              </p>
              <p className="text-xs text-muted-foreground">
                {h.requester ? `${h.requester} pediu` : 'Pedido'} {ago(h.createdAt)}
                {h.stepDone && <span className="text-emerald-600 dark:text-emerald-400"> · já feito</span>}
              </p>
            </div>
          </div>
          <ResolveHelpButton accountId={h.accountId} requestId={h.requestId} />
        </li>
      ))}
    </ul>
  )
}

export function ReadyToActivateList({
  rows,
  canActivate,
}: {
  rows: { id: string; name: string; setup: SetupProgress | null }[]
  /** Who may change this CRM's status: super admin, or its own manager. */
  canActivate: (accountId: string) => boolean
}) {
  return (
    <ul className="divide-y divide-border">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <div className="min-w-0">
            <Link href={`/agencia/${r.id}`} className="font-medium hover:underline">
              {r.name}
            </Link>
            <p className="text-xs text-muted-foreground">
              Primeiros passos concluídos
              {r.setup?.completedAt
                ? ` em ${new Date(r.setup.completedAt).toLocaleDateString('pt-BR')}`
                : ''}
              . Ainda está como Em implantação.
            </p>
          </div>
          {canActivate(r.id) ? (
            <ActivateCrmButton accountId={r.id} />
          ) : (
            <span className="text-xs text-muted-foreground">O gestor do CRM muda o status.</span>
          )}
        </li>
      ))}
    </ul>
  )
}

/** "3 de 5 · parou em Conectar o WhatsApp", for a table cell. */
export function SetupProgressLine({ setup }: { setup: SetupProgress }) {
  if (setup.complete) {
    return <p className="text-xs text-emerald-600 dark:text-emerald-400">Primeiros passos prontos</p>
  }
  return (
    <p className="text-xs text-muted-foreground">
      Passos: {setup.done} de {setup.total}
      {setup.stoppedAt ? <> · parou em {setupStepLabel(setup.stoppedAt)}</> : null}
      {setup.skipped > 0 ? <> · {setup.skipped} para depois</> : null}
    </p>
  )
}

/** One CRM's list, step by step, as its owner sees it. */
export function SetupStepsCard({
  accountId,
  setup,
  help,
  canActivate = false,
}: {
  accountId: string
  setup: SetupProgress
  help: HelpItem[]
  /** Ready and "Em implantação", and this person may change the status. */
  canActivate?: boolean
}) {
  const essentials = setup.steps.filter((s) => s.group === 'essencial')
  const more = setup.steps.filter((s) => s.group === 'recomendado')
  return (
    <section className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-4 py-3">
        <h2 className="text-sm font-semibold">Primeiros passos</h2>
        <span className="text-xs text-muted-foreground">
          {setup.complete
            ? `Essenciais prontos${
                setup.completedAt
                  ? ` em ${new Date(setup.completedAt).toLocaleDateString('pt-BR')}`
                  : ''
              }`
            : `${setup.done} de ${setup.total} essenciais`}
        </span>
      </div>
      {help.length > 0 && (
        <div className="border-b border-border bg-amber-500/5">
          <p className="px-4 pt-3 text-xs font-medium text-amber-600 dark:text-amber-400">
            Pediu ajuda da agência
          </p>
          <HelpRequestsList items={help} showCrm={false} />
        </div>
      )}
      <div className="grid gap-x-6 px-4 py-3 sm:grid-cols-2">
        <StepColumn title="Essenciais" steps={essentials} />
        <StepColumn title="Recomendados" steps={more} />
      </div>
      {canActivate && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
          <p className="text-muted-foreground">
            O essencial está pronto e o CRM ainda está como Em implantação.
          </p>
          <ActivateCrmButton accountId={accountId} />
        </div>
      )}
    </section>
  )
}

function StepColumn({ title, steps }: { title: string; steps: SetupProgress['steps'] }) {
  if (steps.length === 0) return null
  return (
    <div className="py-1">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="space-y-1.5 text-sm">
        {steps.map((s) => (
          <li key={s.id} className="flex items-center gap-2">
            {s.status === 'done' ? (
              <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-label="feito" />
            ) : s.status === 'skipped' ? (
              <CircleDashed className="size-4 shrink-0 text-muted-foreground" aria-label="deixado para depois" />
            ) : (
              <Circle className="size-4 shrink-0 text-muted-foreground/60" aria-label="falta" />
            )}
            <span className={s.status === 'done' ? 'text-muted-foreground' : ''}>
              {setupStepLabel(s.id)}
            </span>
            {s.status === 'skipped' && <span className="text-xs text-muted-foreground">· para depois</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
