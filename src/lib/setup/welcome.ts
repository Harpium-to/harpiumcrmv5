// ============================================================
// The welcome questions and the pre-configuration they produce —
// pure, unit-testable, no I/O.
//
// docs/plano-primeiros-passos.md, Fase 2.
//
// Five questions on the owner's first entry. Every one can be
// skipped, and a skipped question is NOT an answer: it changes
// nothing (the list keeps showing every step, the CRM keeps the
// hours it had).
//
// The answers pick what is put into the CRM, from the segment's
// template (the same content the agency edits in /agencia/modelos):
//
//   the segment's base    funnel (only when the CRM has none), tags,
//                         fields and quick replies — unless someone
//                         already applied a template here (the agency
//                         during the implantation): then what is
//                         there is shown instead of building again.
//   what was ticked       the welcome message, the out-of-hours
//                         notice, the follow-up reminder, an agenda.
//                         Nothing that was not ticked.
//
// Everything is additive by name and automations are born OFF — the
// database side (account_setup_finish_welcome, 084) guarantees both.
// ============================================================

import {
  parseTemplateContent,
  type TemplateAutomation,
  type TemplateCalendar,
  type TemplateContent,
} from '@/lib/agencia/templates'
import { AUTOMATION_TEMPLATES, type TemplateStepSeed } from '@/lib/automations/templates'
import type { AutomationTriggerConfig, AutomationTriggerType } from '@/types'

import { isCrmNiche } from '@/lib/agencia/crm'

import {
  DEFAULT_BUSINESS_HOURS,
  describeHours,
  parseBusinessHours,
  toCalendarHours,
  type BusinessHours,
} from './hours'

// ------------------------------------------------------------
// The answers
// ------------------------------------------------------------

export const WELCOME_ORIGINS = ['whatsapp', 'instagram', 'site', 'meta_ads', 'quiz'] as const
export type WelcomeOrigin = (typeof WELCOME_ORIGINS)[number]

export const WELCOME_WANTS = ['welcome', 'out_of_office', 'follow_up', 'agenda', 'ia'] as const
export type WelcomeWant = (typeof WELCOME_WANTS)[number]

export type WelcomeTeam = 'solo' | 'team'

/** The largest team the question accepts. */
export const MAX_TEAM_SIZE = 500

/** `null` is a question that was skipped (or never asked). */
export interface WelcomeAnswers {
  team: WelcomeTeam | null
  /** People who attend, the owner included. Only with "team". */
  teamSize: number | null
  origins: WelcomeOrigin[] | null
  wants: WelcomeWant[] | null
}

export const EMPTY_WELCOME_ANSWERS: WelcomeAnswers = {
  team: null,
  teamSize: null,
  origins: null,
  wants: null,
}

/** Where the welcome of a CRM stands (account_setup, migration 084). */
export type WelcomeStatus =
  /** 084 is not applied: there is no welcome. */
  | 'unavailable'
  /** A CRM that existed before the welcome did: it never opens by itself. */
  | 'exempt'
  /** Waiting for the owner's first entry. */
  | 'open'
  /** "Configurar depois": it is a step of the list now. */
  | 'later'
  | 'done'

function pick<T extends string>(raw: unknown, allowed: readonly T[]): T[] | null {
  if (!Array.isArray(raw)) return null
  // In the order the question shows them, whatever order they came in.
  return allowed.filter((id) => raw.includes(id))
}

/**
 * account_setup.welcome_answers, or the body of a request → answers.
 * A key that is missing or malformed reads as a skipped question.
 */
export function parseWelcomeAnswers(raw: unknown): WelcomeAnswers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return EMPTY_WELCOME_ANSWERS
  const r = raw as Record<string, unknown>
  const team: WelcomeTeam | null = r.team === 'solo' || r.team === 'team' ? r.team : null
  const size = r.team_size
  return {
    team,
    teamSize:
      team === 'team' && typeof size === 'number' && Number.isInteger(size) && size >= 2
        ? Math.min(size, MAX_TEAM_SIZE)
        : null,
    origins: pick(r.origins, WELCOME_ORIGINS),
    wants: pick(r.wants, WELCOME_WANTS),
  }
}

/** Answers → what is stored. A skipped question leaves no key. */
export function serializeWelcomeAnswers(a: WelcomeAnswers): Record<string, unknown> {
  return {
    ...(a.team ? { team: a.team } : {}),
    ...(a.team === 'team' && a.teamSize ? { team_size: a.teamSize } : {}),
    ...(a.origins ? { origins: a.origins } : {}),
    ...(a.wants ? { wants: a.wants } : {}),
  }
}

// ------------------------------------------------------------
// The pre-configuration
// ------------------------------------------------------------

const EMPTY_CONTENT: TemplateContent = {
  pipelines: [],
  tags: [],
  custom_fields: [],
  quick_replies: [],
  automations: [],
}

/** The segment template a CRM starts from: account_setup_preset(). */
export interface PresetSource {
  templateId: string | null
  templateName: string | null
  niche: string | null
  /** The segment has no template of its own: this is "Serviços". */
  fallback: boolean
  content: TemplateContent
  /** How many times a template was already applied to this CRM. */
  appliedBefore: number
}

export function parsePresetSource(raw: unknown): PresetSource {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const parsed = parseTemplateContent(r.content ?? {})
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
  return {
    templateId: text(r.template_id),
    templateName: text(r.template_name),
    niche: text(r.niche),
    fallback: r.fallback === true,
    // A template that no longer validates applies nothing, rather than
    // half of itself: the ticked items still come from the app's own.
    content: parsed.ok ? parsed.content : EMPTY_CONTENT,
    appliedBefore:
      typeof r.applied_before === 'number' && r.applied_before > 0
        ? Math.floor(r.applied_before)
        : 0,
  }
}

/** What the CRM already has, for the things a name alone cannot tell. */
export interface CrmFacts {
  pipelines: number
  calendars: number
  automations: { name: string; trigger: string }[]
}

/**
 * An automation the app creates itself, because it has a condition
 * (the template format carries only straight lists of steps).
 */
export interface PresetAutomation {
  key: 'out_of_office' | 'follow_up'
  name: string
  description: string
  trigger_type: AutomationTriggerType
  trigger_config: AutomationTriggerConfig
  steps: TemplateStepSeed[]
}

export interface Preset {
  /** Template content (053 format) for account_setup_finish_welcome(). */
  content: TemplateContent
  /** Created by the app after it, off. */
  extras: PresetAutomation[]
  /**
   * A "qualquer mensagem" automation silences the AI while it is on
   * (ai/auto-reply.ts): the person asked for both.
   */
  aiWarning: boolean
  /** Someone already applied a template here: its base is not repeated. */
  prepared: boolean
}

const GENERIC_WELCOME: TemplateAutomation = (() => {
  const t = AUTOMATION_TEMPLATES.welcome_message
  return {
    name: t.name,
    description: t.description,
    trigger: 'first_inbound_message',
    // Only the greeting: the generic template's second step tags the
    // contact with a tag the person still has to choose.
    steps: t.steps
      .filter((s) => s.step_type === 'send_message')
      .map((s) => ({ type: 'send_message' as const, config: { ...s.step_config } })),
  }
})()

/**
 * "Fora do horário" that follows the company's own hours. Without
 * hours (the question was skipped) it is the generic one, 18h–9h.
 */
export function outOfOfficeAutomation(hours: BusinessHours | null): PresetAutomation {
  const t = AUTOMATION_TEMPLATES.out_of_office
  const base = {
    key: 'out_of_office' as const,
    name: t.name,
    description: t.description,
    trigger_type: t.trigger_type,
    trigger_config: t.trigger_config,
  }
  if (!hours) return { ...base, steps: t.steps }
  return {
    ...base,
    steps: [
      { step_type: 'condition', step_config: { subject: 'business_hours', operand: 'closed' } },
      {
        step_type: 'send_message',
        step_config: {
          text: `Obrigado pela mensagem! Nosso atendimento é de ${describeHours(hours)}. Assim que voltarmos, respondemos você.`,
        },
        parent_index: 0,
        branch: 'yes',
      },
    ],
  }
}

/**
 * The follow-up: the "Cliente sem responder" recipe (093). It writes
 * only to a customer who went quiet after our message, stops when they
 * answer and never silences the AI (it is not a reply to a message).
 */
/** What the follow-up preset was called before 093. */
const OLD_FOLLOW_UP_NAME = 'Lembrete de retorno'

export function followUpAutomation(): PresetAutomation {
  const t = AUTOMATION_TEMPLATES.follow_up_3
  return {
    key: 'follow_up',
    name: t.name,
    description: t.description,
    trigger_type: t.trigger_type,
    trigger_config: t.trigger_config,
    steps: t.steps,
  }
}

/**
 * The person asked for the AI and for an automation that answers every
 * message: while that automation is on, the AI stays silent
 * (ai/auto-reply.ts). The greeting does not count — it answers only
 * the first message — and neither does the follow-up, which writes
 * to customers who went quiet.
 */
export function needsAiWarning(wants: readonly WelcomeWant[] | null): boolean {
  if (!wants) return false
  return wants.includes('ia') && wants.includes('out_of_office')
}

/**
 * What to put into this CRM, given the segment's template, what the
 * person answered and what is already there.
 *
 * `hours` is the company's hours as they will be after the welcome:
 * the answer, or what the CRM had when the question was skipped.
 */
export function buildPreset(
  source: PresetSource,
  answers: WelcomeAnswers,
  hours: BusinessHours | null,
  crm: CrmFacts,
): Preset {
  const wants = new Set<WelcomeWant>(answers.wants ?? [])
  const prepared = source.appliedBefore > 0
  const named = (name: string) =>
    crm.automations.some((a) => a.name.trim().toLowerCase() === name.toLowerCase())

  const content: TemplateContent = { ...EMPTY_CONTENT, automations: [] }

  if (!prepared) {
    // A second funnel beside the one in use would only confuse.
    if (crm.pipelines === 0) content.pipelines = source.content.pipelines
    content.tags = source.content.tags
    content.custom_fields = source.content.custom_fields
    content.quick_replies = source.content.quick_replies
  }

  // One greeting is enough: whatever already answers a first message
  // (the agency's, usually) stays the only one.
  if (wants.has('welcome') && !crm.automations.some((a) => a.trigger === 'first_inbound_message')) {
    content.automations.push(
      source.content.automations.find((a) => a.trigger === 'first_inbound_message') ??
        GENERIC_WELCOME,
    )
  }

  if (wants.has('agenda') && crm.calendars === 0) {
    const own = hours ? toCalendarHours(hours) : null
    const bases: TemplateCalendar[] = source.content.calendars?.length
      ? source.content.calendars
      : [{ name: 'Agenda', hours: [] }]
    content.calendars = bases.map((c) => ({
      ...c,
      hours: own ?? (c.hours.length > 0 ? c.hours : toCalendarHours(DEFAULT_BUSINESS_HOURS)!),
    }))
  }

  const extras: PresetAutomation[] = []
  if (wants.has('out_of_office')) {
    const auto = outOfOfficeAutomation(hours)
    if (!named(auto.name)) extras.push(auto)
  }
  if (wants.has('follow_up')) {
    const auto = followUpAutomation()
    // The old preset's name counts too: a CRM that has it gets the
    // swap offered on the Automações screen, not a second follow-up.
    if (!named(auto.name) && !named(OLD_FOLLOW_UP_NAME)) extras.push(auto)
  }

  return {
    content,
    extras,
    aiWarning: needsAiWarning(answers.wants),
    prepared,
  }
}

// ------------------------------------------------------------
// What the screens exchange with /api/setup/welcome
// ------------------------------------------------------------

/** The CRM as it stands, for "Montei seu CRM assim". */
export interface WelcomeOverview {
  pipelines: { name: string; stages: string[] }[]
  /** Titles. */
  quickReplies: string[]
  automations: { name: string; active: boolean }[]
  /** Names. */
  calendars: string[]
  hours: BusinessHours | null
  timezone: string | null
}

/** GET /api/setup/welcome */
export interface WelcomeData {
  status: WelcomeStatus
  company: { name: string; niche: string | null; currency: string }
  timezone: string | null
  hours: BusinessHours | null
  answers: WelcomeAnswers
}

/** How many of each thing a welcome created. */
export interface WelcomeCreated {
  pipelines: number
  tags: number
  customFields: number
  quickReplies: number
  automations: number
  calendars: number
}

/** POST /api/setup/welcome */
export interface WelcomeResult {
  created: WelcomeCreated
  overview: WelcomeOverview
  aiWarning: boolean
  /** The base was already here (the agency's implantation, usually). */
  prepared: boolean
  /** What the agency sees of this CRM: 'metrics' | 'read' | 'full'. */
  agencyLevel: string | null
}

/** The body of POST /api/setup/welcome. */
export interface WelcomeSubmission {
  /** `null` when "Confira sua empresa" was skipped. */
  company: { name: string; niche: string | null } | null
  timezone: string | null
  /** `null` when "Quando vocês atendem?" was skipped. */
  hours: BusinessHours | null
  answers: WelcomeAnswers
}

/** The longest company name the database accepts (084). */
export const MAX_COMPANY_NAME = 80

// The same shape account_setup.timezone accepts.
const ZONE = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+)*$/

/** An IANA zone this runtime knows, in the shape the database stores. */
export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64 || !ZONE.test(value)) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

/**
 * The body of POST /api/setup/welcome. A question that was skipped
 * arrives as null and is fine; something that was answered wrongly is
 * refused, never quietly dropped.
 */
export function parseWelcomeSubmission(body: unknown): Parsed<WelcomeSubmission> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Pedido inválido' }
  }
  const b = body as Record<string, unknown>

  let company: WelcomeSubmission['company'] = null
  if (b.company !== null && b.company !== undefined) {
    if (typeof b.company !== 'object' || Array.isArray(b.company)) {
      return { ok: false, error: 'Dados da empresa inválidos' }
    }
    const c = b.company as Record<string, unknown>
    const name = typeof c.name === 'string' ? c.name.trim() : ''
    if (!name) return { ok: false, error: 'Informe o nome da empresa' }
    if (name.length > MAX_COMPANY_NAME) {
      return { ok: false, error: `O nome da empresa pode ter no máximo ${MAX_COMPANY_NAME} caracteres` }
    }
    if (c.niche !== null && c.niche !== undefined && !isCrmNiche(c.niche)) {
      return { ok: false, error: 'Segmento inválido' }
    }
    company = { name, niche: isCrmNiche(c.niche) ? c.niche : null }
  }

  let timezone: string | null = null
  if (b.timezone !== null && b.timezone !== undefined) {
    if (!isTimeZone(b.timezone)) return { ok: false, error: 'Fuso horário inválido' }
    timezone = b.timezone
  }

  let hours: BusinessHours | null = null
  if (b.hours !== null && b.hours !== undefined) {
    hours = parseBusinessHours(b.hours)
    if (!hours) return { ok: false, error: 'Horário de atendimento inválido' }
  }

  return { ok: true, value: { company, timezone, hours, answers: parseWelcomeAnswers(b.answers) } }
}
