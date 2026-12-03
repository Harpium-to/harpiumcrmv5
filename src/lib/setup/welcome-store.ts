// ============================================================
// The welcome questions: reading and writing them (migration 084).
//
// The rules are in ./welcome.ts; this file talks to the database.
// Everything goes through the caller's own session, so RLS and
// account_setup_finish_welcome() decide who may do what — except the
// two automations that carry a condition, which are inserted the way
// POST /api/automations inserts them (service role, after the route
// checked the role), because the template engine cannot express a
// condition.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn, isMissingFunction, isMissingTable } from '@/lib/auth/account-context'
import { supabaseAdmin } from '@/lib/automations/admin-client'
import { insertSteps, type BuilderStepInput } from '@/lib/automations/steps-tree'

import { parseBusinessHours, type BusinessHours } from './hours'
import { parseSetupState } from './steps'
import {
  parsePresetSource,
  serializeWelcomeAnswers,
  type CrmFacts,
  type Preset,
  type PresetAutomation,
  type PresetSource,
  type WelcomeAnswers,
  type WelcomeCreated,
  type WelcomeOverview,
  type WelcomeStatus,
} from './welcome'

export interface WelcomeRow {
  status: WelcomeStatus
  answers: WelcomeAnswers
  hours: BusinessHours | null
  timezone: string | null
}

/**
 * Where the welcome of a CRM stands and what it was told. `null` means
 * migration 084 is not applied: there is no welcome.
 */
export async function loadWelcome(
  supabase: SupabaseClient,
  accountId: string,
): Promise<WelcomeRow | null> {
  const { data, error } = await supabase
    .from('account_setup')
    .select(
      'welcome_answers, welcome_done_at, welcome_later_at, welcome_exempt, business_hours, timezone',
    )
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    if (isMissingColumn(error) || isMissingTable(error)) return null
    throw error
  }
  const row = (data ?? {}) as { business_hours?: unknown; timezone?: unknown }
  const { welcome } = parseSetupState(data, true)
  return {
    status: welcome.status,
    answers: welcome.answers,
    hours: parseBusinessHours(row.business_hours),
    timezone: typeof row.timezone === 'string' && row.timezone ? row.timezone : null,
  }
}

export interface Company {
  name: string
  niche: string | null
  currency: string
}

export async function loadCompany(supabase: SupabaseClient, accountId: string): Promise<Company> {
  const { data, error } = await supabase
    .from('accounts')
    .select('name, niche, default_currency')
    .eq('id', accountId)
    .maybeSingle()
  if (error) throw error
  const row = (data ?? {}) as { name?: unknown; niche?: unknown; default_currency?: unknown }
  return {
    name: typeof row.name === 'string' ? row.name : '',
    niche: typeof row.niche === 'string' && row.niche ? row.niche : null,
    currency: typeof row.default_currency === 'string' && row.default_currency ? row.default_currency : 'BRL',
  }
}

/** The segment template this CRM would start from. */
export async function loadPresetSource(
  supabase: SupabaseClient,
  accountId: string,
  niche: string | null,
): Promise<PresetSource> {
  const { data, error } = await supabase.rpc('account_setup_preset', {
    p_account_id: accountId,
    p_niche: niche,
  })
  if (error) throw error
  return parsePresetSource(data)
}

interface AutomationRow {
  name: string
  trigger_type: string
  is_active: boolean
}

async function loadAutomations(supabase: SupabaseClient, accountId: string): Promise<AutomationRow[]> {
  const { data, error } = await supabase
    .from('automations')
    .select('name, trigger_type, is_active')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return (data ?? []) as AutomationRow[]
}

async function loadCalendarNames(supabase: SupabaseClient, accountId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('calendars')
    .select('name')
    .eq('account_id', accountId)
    .order('created_at', { ascending: true })
  if (error) {
    // The agenda (067) is older than the welcome, but a CRM without it
    // simply has no agendas.
    if (isMissingTable(error)) return []
    throw error
  }
  return ((data ?? []) as { name: string }[]).map((c) => c.name)
}

/** What the CRM already has that the pre-configuration must respect. */
export async function loadCrmFacts(supabase: SupabaseClient, accountId: string): Promise<CrmFacts> {
  const [pipelines, calendars, automations] = await Promise.all([
    supabase.from('pipelines').select('id', { count: 'exact', head: true }).eq('account_id', accountId),
    loadCalendarNames(supabase, accountId),
    loadAutomations(supabase, accountId),
  ])
  if (pipelines.error) throw pipelines.error
  return {
    pipelines: pipelines.count ?? 0,
    calendars: calendars.length,
    automations: automations.map((a) => ({ name: a.name, trigger: a.trigger_type })),
  }
}

const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)

export interface FinishInput {
  /** `null` keeps the company as it is. */
  company: { name: string; niche: string | null } | null
  hours: BusinessHours | null
  timezone: string | null
  answers: WelcomeAnswers
  preset: Preset
  templateId: string | null
}

/**
 * Save the answers and apply the template part of the pre-configuration,
 * in one transaction (account_setup_finish_welcome). Returns how many of
 * each thing it created.
 */
export async function finishWelcome(
  supabase: SupabaseClient,
  accountId: string,
  input: FinishInput,
): Promise<WelcomeCreated> {
  const company = input.company
    ? {
        ...(input.company.name ? { name: input.company.name } : {}),
        ...(input.company.niche ? { niche: input.company.niche } : {}),
      }
    : {}
  const { data, error } = await supabase.rpc('account_setup_finish_welcome', {
    p_account_id: accountId,
    p_company: company,
    p_hours: input.hours,
    p_timezone: input.timezone,
    p_answers: serializeWelcomeAnswers(input.answers),
    p_content: input.preset.content,
    p_template_id: input.templateId,
  })
  if (error) throw error
  const r = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>
  return {
    pipelines: int(r.pipelines),
    tags: int(r.tags),
    customFields: int(r.custom_fields),
    quickReplies: int(r.quick_replies),
    automations: int(r.automations),
    calendars: int(r.calendars),
  }
}

/**
 * Create the automations that carry a condition, OFF. The caller has
 * already checked the role (the service-role client bypasses RLS) and
 * that no automation with the same name exists. Returns how many were
 * created; one that fails is logged and left out — the welcome is
 * already saved, and the summary shows what is really there.
 */
export async function createPresetAutomations(
  accountId: string,
  userId: string,
  extras: PresetAutomation[],
): Promise<number> {
  if (extras.length === 0) return 0
  const admin = supabaseAdmin()
  let created = 0
  for (const extra of extras) {
    const { data, error } = await admin
      .from('automations')
      .insert({
        user_id: userId,
        account_id: accountId,
        name: extra.name,
        description: extra.description,
        trigger_type: extra.trigger_type,
        trigger_config: extra.trigger_config,
        // Always OFF: the client decides when it starts talking to people.
        is_active: false,
      })
      .select('id')
      .single()
    if (error || !data) {
      console.error(`[boas-vindas] could not create "${extra.name}":`, error)
      continue
    }
    const stepsError = await insertSteps(
      (data as { id: string }).id,
      extra.steps as unknown as BuilderStepInput[],
    )
    if (stepsError) {
      console.error(`[boas-vindas] could not create the steps of "${extra.name}":`, stepsError)
      // An automation without steps would do nothing when turned on.
      await admin.from('automations').delete().eq('id', (data as { id: string }).id)
      continue
    }
    created += 1
  }
  return created
}

interface PipelineRow {
  name: string
  created_at: string
  stages: { name: string; position: number }[] | null
}

/** The CRM as it stands, for "Montei seu CRM assim". */
export async function loadOverview(
  supabase: SupabaseClient,
  accountId: string,
): Promise<Omit<WelcomeOverview, 'hours' | 'timezone'>> {
  const [pipelines, replies, automations, calendars] = await Promise.all([
    supabase
      .from('pipelines')
      .select('name, created_at, stages:pipeline_stages(name, position)')
      .eq('account_id', accountId)
      .order('created_at', { ascending: true }),
    supabase
      .from('quick_replies')
      .select('title')
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
      .limit(50),
    loadAutomations(supabase, accountId),
    loadCalendarNames(supabase, accountId),
  ])
  if (pipelines.error) throw pipelines.error
  if (replies.error) throw replies.error
  return {
    pipelines: ((pipelines.data ?? []) as PipelineRow[]).map((p) => ({
      name: p.name,
      stages: [...(p.stages ?? [])].sort((a, b) => a.position - b.position).map((s) => s.name),
    })),
    quickReplies: ((replies.data ?? []) as { title: string }[]).map((q) => q.title),
    automations: automations.map((a) => ({ name: a.name, active: a.is_active })),
    calendars,
  }
}

/** What the agency sees of this CRM, as the owner set it. */
export async function loadAgencyLevel(
  supabase: SupabaseClient,
  accountId: string,
): Promise<string | null> {
  const { data, error } = await supabase.rpc('agency_access_level', { p_account_id: accountId })
  if (error) {
    if (!isMissingFunction(error)) console.error('[boas-vindas] agency_access_level:', error)
    return null
  }
  return typeof data === 'string' && data ? data : null
}
