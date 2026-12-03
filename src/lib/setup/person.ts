// ============================================================
// The person's own welcome — pure rules (docs/plano-primeiros-passos.md,
// Fase 4, migration 085).
//
// The company's welcome (./welcome.ts) asks the owner five questions
// and builds the CRM. This one is for the people who come in after:
// three short screens for an attendant or a viewer, once per person
// and per CRM — their name and photo, "Receber conversas", and where
// each thing is.
//
// Nothing here talks to the database: ./store.ts reads the row, the
// screens and the routes ask these functions what it means.
// ============================================================

import type { AccountRole } from '@/lib/auth/roles'

/** Where the three screens live. */
export const PERSON_WELCOME_PATH = '/boas-vindas/equipe'

/**
 * Where one person stands in one CRM.
 *   unavailable  migration 085 is not applied, or the person is here
 *                without a membership (the agency, by consent)
 *   open         never seen: a new attendant is taken to it
 *   exempt       was already in the CRM when the welcome was born
 *   seen         finished it, or closed it
 */
export type PersonWelcomeStatus = 'unavailable' | 'open' | 'exempt' | 'seen'

/** The person's row in account_members, as far as the welcome goes. */
export function parsePersonWelcome(row: unknown): PersonWelcomeStatus {
  if (!row || typeof row !== 'object') return 'unavailable'
  const r = row as Record<string, unknown>
  if (typeof r.welcomed_at === 'string' && r.welcomed_at) return 'seen'
  if (r.welcome_exempt === true) return 'exempt'
  return 'open'
}

export interface PersonViewer {
  role: AccountRole
  viaAgency: boolean
  /** The CRM is suspended: nothing new starts in it. */
  readOnly?: boolean
}

/**
 * Take this person to the three screens now. Only an attendant or a
 * viewer on their first visit: the owner and the administrators have
 * the first-steps list (and the owner the questions), and the agency
 * is not a member at all. Never twice.
 */
export function personWelcomeAutoOpen(status: PersonWelcomeStatus, viewer: PersonViewer): boolean {
  return (
    status === 'open' &&
    (viewer.role === 'agent' || viewer.role === 'viewer') &&
    !viewer.viaAgency &&
    !viewer.readOnly
  )
}

/** The screens, in order. */
export const PERSON_WELCOME_STEPS = ['you', 'receive', 'places'] as const
export type PersonWelcomeStep = (typeof PERSON_WELCOME_STEPS)[number]

/** The three places an attendant needs on the first day. */
export const PERSON_WELCOME_PLACES = ['inbox', 'leads', 'funnel'] as const
export type PersonWelcomePlace = (typeof PERSON_WELCOME_PLACES)[number]

/** What the three screens start from. */
export interface PersonWelcomeData {
  status: Exclude<PersonWelcomeStatus, 'unavailable'>
  role: AccountRole
  userId: string
  /** The CRM's name, for the first line. */
  crm: string
  name: string
  avatarUrl: string | null
  /**
   * "Receber conversas" as it stands. Null when the switch is not this
   * person's to flip: a viewer never receives, and before migration 076
   * there is no rotation.
   */
  receives: boolean | null
  /** The CRM is suspended: the switch is shown, not changed. */
  readOnly: boolean
}

/** A viewer watches; everyone else answers. */
export function answersConversations(role: AccountRole): boolean {
  return role !== 'viewer'
}

/**
 * Where "Começar" leaves the person: an attendant in front of the
 * conversations (the plan's test for this phase: they know where to
 * answer one without asking anybody), a viewer on the Painel.
 */
export function personWelcomeExit(role: AccountRole): string {
  return answersConversations(role) ? '/inbox' : '/dashboard'
}

/** A name worth saving: trimmed, with something in it, of a sane size. */
export function cleanPersonName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.replace(/\s+/g, ' ').trim()
  return name.length >= 1 && name.length <= 80 ? name : null
}
