import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { isMissingFunction } from '@/lib/auth/account-context'
import { loadCompanyHours, deferWelcome } from '@/lib/setup/store'
import {
  buildPreset,
  parseWelcomeSubmission,
  type WelcomeData,
  type WelcomeResult,
} from '@/lib/setup/welcome'
import {
  createPresetAutomations,
  finishWelcome,
  loadAgencyLevel,
  loadCompany,
  loadCrmFacts,
  loadOverview,
  loadPresetSource,
  loadWelcome,
} from '@/lib/setup/welcome-store'
import { rpcErrorStatus } from '@/lib/supabase/rpc-error'

/**
 * The welcome questions of this CRM (docs/plano-primeiros-passos.md,
 * Fase 2). Owner and administrators only: it is their CRM being set up.
 * A suspended CRM is refused by requireRole itself, in words.
 *
 * GET    what the questions start from: the company, where the welcome
 *        stands, and what was answered before.
 * POST   finish: save the answers, apply the pre-configuration, and
 *        return the CRM as it stands for "Montei seu CRM assim".
 * PATCH  { action: 'later' } — "Configurar depois".
 *
 * `{ available: false }` means migration 084 is not applied.
 */

const UNAVAILABLE = 'As boas-vindas ainda não estão disponíveis neste CRM.'

export async function GET() {
  try {
    const ctx = await requireRole('admin')
    const welcome = await loadWelcome(ctx.supabase, ctx.accountId)
    if (!welcome) return NextResponse.json({ available: false })

    const company = await loadCompany(ctx.supabase, ctx.accountId)
    const data: WelcomeData = {
      status: welcome.status,
      company,
      timezone: welcome.timezone,
      hours: welcome.hours,
      answers: welcome.answers,
    }
    return NextResponse.json({ available: true, welcome: data })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireRole('admin')

    const parsed = parseWelcomeSubmission(await request.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { company, timezone, hours, answers } = parsed.value

    const welcome = await loadWelcome(ctx.supabase, ctx.accountId)
    if (!welcome) return NextResponse.json({ error: UNAVAILABLE }, { status: 409 })

    const [source, facts] = await Promise.all([
      // The segment as corrected in the first question picks the template.
      loadPresetSource(ctx.supabase, ctx.accountId, company?.niche ?? null),
      loadCrmFacts(ctx.supabase, ctx.accountId),
    ])

    // A skipped question keeps what the CRM had.
    const effectiveHours = hours ?? welcome.hours
    const preset = buildPreset(source, answers, effectiveHours, facts)

    const created = await finishWelcome(ctx.supabase, ctx.accountId, {
      company,
      hours,
      timezone,
      answers,
      preset,
      templateId: source.templateId,
    })
    created.automations += await createPresetAutomations(ctx.accountId, ctx.userId, preset.extras)

    const [overview, saved, agencyLevel] = await Promise.all([
      loadOverview(ctx.supabase, ctx.accountId),
      loadCompanyHours(ctx.supabase, ctx.accountId),
      loadAgencyLevel(ctx.supabase, ctx.accountId),
    ])

    const result: WelcomeResult = {
      created,
      overview: { ...overview, hours: saved.hours, timezone: saved.timezone },
      aiWarning: preset.aiWarning,
      prepared: preset.prepared,
      agencyLevel,
    }
    return NextResponse.json({ result })
  } catch (err) {
    return welcomeError(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const ctx = await requireRole('admin')
    const body = (await request.json().catch(() => null)) as { action?: unknown } | null
    if (body?.action !== 'later') {
      return NextResponse.json({ error: 'Pedido inválido' }, { status: 400 })
    }

    const welcome = await loadWelcome(ctx.supabase, ctx.accountId)
    if (!welcome) return NextResponse.json({ error: UNAVAILABLE }, { status: 409 })

    // Only a welcome still waiting can be left for later: one already
    // answered stays answered, and a CRM from before the welcome keeps
    // the list it had.
    if (welcome.status === 'open') {
      await deferWelcome(ctx.supabase, ctx.accountId, new Date().toISOString())
    }
    return NextResponse.json({ ok: true })
  } catch (err) {
    return welcomeError(err)
  }
}

/**
 * The database's own refusals (account_setup_finish_welcome raises
 * 42501 / 22023 with a message a person can read) keep their message;
 * anything else goes through the usual mapping.
 */
function welcomeError(err: unknown): NextResponse {
  const e = err as { code?: unknown; message?: unknown } | null
  if (e && typeof e.code === 'string') {
    const pg = { code: e.code, message: typeof e.message === 'string' ? e.message : undefined }
    if (isMissingFunction(pg)) return NextResponse.json({ error: UNAVAILABLE }, { status: 409 })
    const status = rpcErrorStatus(pg)
    if (status !== 500 && pg.message) {
      return NextResponse.json({ error: pg.message }, { status })
    }
  }
  return toErrorResponse(err)
}
