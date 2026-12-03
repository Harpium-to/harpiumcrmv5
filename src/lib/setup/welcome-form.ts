// ============================================================
// The welcome screen's form — pure, unit-testable, no I/O.
//
// What the five questions start from, what counts as an answer, and
// what is sent to POST /api/setup/welcome. The screen
// (components/setup/welcome-wizard.tsx) only holds this state and
// draws it.
// ============================================================

import { DEFAULT_TIMEZONE } from '@/lib/agenda/time'

import { DEFAULT_BUSINESS_HOURS } from './hours'
import {
  isTimeZone,
  MAX_COMPANY_NAME,
  MAX_TEAM_SIZE,
  serializeWelcomeAnswers,
  type WelcomeData,
  type WelcomeOrigin,
  type WelcomeTeam,
  type WelcomeWant,
} from './welcome'

/** The questions, in the order they are asked. */
export const WELCOME_STEPS = ['company', 'hours', 'team', 'origins', 'wants'] as const
export type WelcomeStepId = (typeof WELCOME_STEPS)[number]

export interface WelcomeForm {
  name: string
  /** '' while no segment is chosen. */
  niche: string
  timezone: string
  days: number[]
  opens: string
  closes: string
  team: WelcomeTeam | null
  teamSize: number
  origins: WelcomeOrigin[]
  wants: WelcomeWant[]
}

/** Which questions were answered ("Continuar") rather than skipped. */
export type WelcomeAnswered = Record<WelcomeStepId, boolean>

export const NOTHING_ANSWERED: WelcomeAnswered = {
  company: false,
  hours: false,
  team: false,
  origins: false,
  wants: false,
}

/**
 * Where the questions start: what the CRM already knows, and for the
 * rest what most companies answer — so "Continuar" five times is a
 * sensible CRM. Nothing here is saved until the person goes through.
 */
export function formFromData(data: WelcomeData, detectedZone: string | null): WelcomeForm {
  const hours = data.hours ?? DEFAULT_BUSINESS_HOURS
  return {
    name: data.company.name,
    niche: data.company.niche ?? '',
    timezone: data.timezone ?? (isTimeZone(detectedZone) ? detectedZone : DEFAULT_TIMEZONE),
    days: hours.days,
    opens: hours.opens,
    closes: hours.closes,
    team: data.answers.team,
    teamSize: data.answers.teamSize ?? 2,
    origins: data.answers.origins ?? ['whatsapp'],
    // Both are born off and cost nothing to leave there.
    wants: data.answers.wants ?? ['welcome', 'out_of_office'],
  }
}

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/

/**
 * What stops "Continuar" on a question, as a key under `Welcome`, or
 * null when the answer is fine. ("Pular" is never stopped.)
 */
export function stepProblem(step: WelcomeStepId, form: WelcomeForm): string | null {
  switch (step) {
    case 'company': {
      const name = form.name.trim()
      if (!name) return 'company.nameRequired'
      if (name.length > MAX_COMPANY_NAME) return 'company.nameTooLong'
      return null
    }
    case 'hours':
      if (form.days.length === 0) return 'hours.needDay'
      if (!CLOCK.test(form.opens) || !CLOCK.test(form.closes) || form.opens === form.closes) {
        return 'hours.sameTime'
      }
      return null
    case 'team':
      return form.team ? null : 'team.choose'
    default:
      return null
  }
}

/** A team is at least two people; the field may hold anything meanwhile. */
export function clampTeamSize(value: number): number {
  if (!Number.isFinite(value)) return 2
  return Math.min(Math.max(Math.round(value), 2), MAX_TEAM_SIZE)
}

/** The body of POST /api/setup/welcome: a skipped question is null. */
export function toSubmission(form: WelcomeForm, answered: WelcomeAnswered): Record<string, unknown> {
  return {
    company: answered.company ? { name: form.name.trim(), niche: form.niche || null } : null,
    // The zone is part of "Confira sua empresa".
    timezone: answered.company ? form.timezone : null,
    hours: answered.hours
      ? { days: [...form.days].sort((a, b) => a - b), opens: form.opens, closes: form.closes }
      : null,
    answers: serializeWelcomeAnswers({
      team: answered.team ? form.team : null,
      teamSize: answered.team && form.team === 'team' ? clampTeamSize(form.teamSize) : null,
      origins: answered.origins ? form.origins : null,
      wants: answered.wants ? form.wants : null,
    }),
  }
}

/** Tick or untick one item of a multiple-choice question. */
export function toggle<T>(list: readonly T[], item: T): T[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
}
