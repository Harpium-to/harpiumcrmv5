// ============================================================
// The first-steps list of a CRM — pure, unit-testable, no I/O.
//
// docs/plano-primeiros-passos.md, Fase 1.
//
// Input is what account_setup_signals() (migration 083) says about
// the CRM, plus what people decided about the list (account_setup).
// Nobody marks a step "done": each step is done when the CRM shows
// it, so the list never claims something that is not there, and what
// the agency set up during implantação is already ticked when the
// owner arrives.
//
//   essencial     what the CRM needs to work at all. These are the
//                 ones counted in "2 de 4".
//   recomendado   what makes it worth more, in any order, never
//                 counted.
//
// Every step can be left for later. A CRM is `resolved` when each
// essential is done or left for later, and `complete` when they are
// all really done; only `complete` is written down, because that is
// what the agency will read.
//
// Since Fase 2 (migration 084) the list also knows the welcome
// questions (./welcome.ts): answering them is the first essential of
// a new CRM, and what was answered hides the steps that do not apply
// (nobody who attends alone is asked to invite a team). A question
// that was skipped hides nothing.
//
// Since Fase 3 the steps a new CRM cannot work without are done
// without leaving the list: the step opens in place (the QR code, the
// invite, the funnel's stages, the wait for the first message). The
// list says which steps can, for this person, right now (`inline`).
//
// Since Fase 5 (migration 086) a step the owner is stuck on can be
// handed to the agency: "Pedir ajuda da agência" opens a request the
// agency sees on its panel, one per step until it is resolved. The
// agency reads every CRM's list through ./agency-progress (numbers
// only), with the same rules as here.
//
// Words (title, why, button) live in messages/*.json under `Setup`,
// keyed by the step id.
// ============================================================

import { hasMinRole, type AccountRole } from '@/lib/auth/roles'
import { DEFAULT_PIPELINE_NAME, DEFAULT_PIPELINE_STAGES } from '@/lib/deals/default-pipeline'

import { personWelcomeAutoOpen, type PersonWelcomeStatus } from './person'
import {
  EMPTY_WELCOME_ANSWERS,
  parseWelcomeAnswers,
  type WelcomeAnswers,
  type WelcomeStatus,
} from './welcome'

export const SETUP_STEP_IDS = [
  'empresa',
  'whatsapp',
  'funil',
  'equipe',
  'teste',
  'automacoes',
  'leads',
  'agenda',
  'ia',
  'respostas',
  'setores',
] as const

export type SetupStepId = (typeof SETUP_STEP_IDS)[number]
export type SetupGroup = 'essencial' | 'recomendado'
export type SetupStatus = 'done' | 'pending' | 'skipped'

export function isSetupStepId(value: unknown): value is SetupStepId {
  return typeof value === 'string' && (SETUP_STEP_IDS as readonly string[]).includes(value)
}

/** One row of account_setup_signals(), in the app's own names. */
export interface SetupSignals {
  whatsappConnected: boolean
  instagramConnected: boolean
  pipelines: number
  /** The funnel, when the CRM has exactly one. */
  singlePipeline: { name: string; stages: string[] } | null
  dealsMoved: boolean
  members: number
  pendingInvites: number
  customerMessage: boolean
  activeAutomations: number
  hasLeads: boolean
  leadSourceOn: boolean
  calendarReady: boolean
  aiReady: boolean
  quickReplies: number
  teams: number
}

/** The welcome questions of a CRM: where they stand and what was said. */
export interface WelcomeState {
  status: WelcomeStatus
  answers: WelcomeAnswers
}

/** What people decided about the list (one row of account_setup). */
export interface SetupState {
  skipped: SetupStepId[]
  confirmed: SetupStepId[]
  hiddenAt: string | null
  essentialsDoneAt: string | null
  welcome: WelcomeState
}

export const EMPTY_SETUP_STATE: SetupState = {
  skipped: [],
  confirmed: [],
  hiddenAt: null,
  essentialsDoneAt: null,
  // Until 084 is applied there is no welcome, and the list is Fase 1's.
  welcome: { status: 'unavailable', answers: EMPTY_WELCOME_ANSWERS },
}

export interface SetupViewer {
  role: AccountRole
  /** The agency inside a client CRM: checking the setup is why it came. */
  viaAgency: boolean
  /** A suspended CRM: nothing can be saved, so nothing opens by itself. */
  readOnly?: boolean
  /**
   * Where this person's own welcome stands (./person.ts, migration
   * 085). Absent reads as "unavailable": there is none to show.
   */
  person?: PersonWelcomeStatus
  /**
   * The CRM's open requests for the agency's help (migration 086).
   * Absent reads as "not available yet": nobody is offered to ask.
   */
  help?: SetupHelpState
}

/** What the database says about asking the agency for help. */
export interface SetupHelpState {
  /** Migration 086 is applied. */
  available: boolean
  /** Steps with a request the agency has not resolved yet. */
  asked: SetupStepId[]
}

interface StepDef {
  id: SetupStepId
  group: SetupGroup
  /** The screen that already does this job. */
  href: string
  /** Rough time, shown beside the step. */
  minutes: number
  /** Lowest role the step is shown to. */
  minRole: AccountRole
  /**
   * A review step: "já está bom assim" counts as done. Says when there
   * is something to accept (nobody confirms a funnel that is not there).
   */
  confirmable?: (s: SetupSignals) => boolean
  /** Pointless until this other step is done. */
  needs?: SetupStepId
  /** Absent means it always applies. */
  applies?: (s: SetupSignals, state: SetupState) => boolean
  done: (s: SetupSignals, state: SetupState) => boolean
}

/**
 * What the welcome was told, once it was finished. `null` before that:
 * nothing is hidden on the strength of a question nobody answered.
 */
function answered(state: SetupState): WelcomeAnswers | null {
  return state.welcome.status === 'done' ? state.welcome.answers : null
}

/** The question was answered and none of these was ticked. */
function ruledOut<T extends string>(ticked: T[] | null | undefined, ...any: T[]): boolean {
  return !!ticked && !any.some((id) => ticked.includes(id))
}

/** The one funnel is still exactly what the CRM seeds on its own. */
export function isDefaultPipeline(p: { name: string; stages: string[] }): boolean {
  return (
    p.name === DEFAULT_PIPELINE_NAME &&
    p.stages.length === DEFAULT_PIPELINE_STAGES.length &&
    DEFAULT_PIPELINE_STAGES.every((d, i) => d.name === p.stages[i])
  )
}

/**
 * Someone set the funnel up: there is more than one, or the one there
 * is no longer the seeded default (an agency template counts — that is
 * the agency setting it up for the client).
 */
export function funnelCustomized(s: SetupSignals): boolean {
  if (s.pipelines > 1) return true
  return s.pipelines === 1 && s.singlePipeline !== null && !isDefaultPipeline(s.singlePipeline)
}

// Order is the order on screen: the path a new CRM walks.
const STEPS: readonly StepDef[] = [
  {
    id: 'empresa',
    group: 'essencial',
    href: '/boas-vindas',
    minutes: 3,
    minRole: 'admin',
    // CRMs from before the welcome keep the list they had (they can
    // still answer, from Ajuda); once answered it shows as done.
    applies: (_s, state) => ['open', 'later', 'done'].includes(state.welcome.status),
    done: (_s, state) => state.welcome.status === 'done',
  },
  {
    id: 'whatsapp',
    group: 'essencial',
    href: '/settings?tab=whatsapp',
    minutes: 5,
    minRole: 'admin',
    done: (s) => s.whatsappConnected,
  },
  {
    id: 'funil',
    group: 'essencial',
    href: '/pipelines',
    minutes: 3,
    minRole: 'admin',
    confirmable: (s) => s.pipelines > 0,
    // The default funnel is created without anyone asking (the first
    // message does it), so existing is not enough: it has to have been
    // set up, be in use, or been looked at and accepted.
    done: (s, state) =>
      s.pipelines > 0 &&
      (funnelCustomized(s) || s.dealsMoved || state.confirmed.includes('funil')),
  },
  {
    id: 'equipe',
    group: 'essencial',
    href: '/settings?tab=members',
    minutes: 2,
    minRole: 'admin',
    // "Só eu": not asked to invite anyone — unless they already did.
    applies: (s, state) =>
      answered(state)?.team !== 'solo' || s.members > 1 || s.pendingInvites > 0,
    done: (s) => s.members > 1 || s.pendingInvites > 0,
  },
  {
    id: 'teste',
    group: 'essencial',
    href: '/inbox',
    minutes: 2,
    minRole: 'viewer',
    needs: 'whatsapp',
    done: (s) => s.customerMessage,
  },
  {
    id: 'automacoes',
    group: 'recomendado',
    href: '/automations',
    minutes: 5,
    minRole: 'admin',
    applies: (s, state) =>
      s.activeAutomations > 0 ||
      !ruledOut(answered(state)?.wants, 'welcome', 'out_of_office', 'follow_up'),
    done: (s) => s.activeAutomations > 0,
  },
  {
    id: 'leads',
    group: 'recomendado',
    href: '/leads',
    minutes: 5,
    minRole: 'admin',
    applies: (s, state) =>
      s.hasLeads || s.leadSourceOn || !ruledOut(answered(state)?.origins, 'site', 'meta_ads', 'quiz'),
    done: (s) => s.hasLeads || s.leadSourceOn,
  },
  {
    id: 'agenda',
    group: 'recomendado',
    href: '/agenda',
    minutes: 5,
    minRole: 'admin',
    applies: (s, state) => s.calendarReady || !ruledOut(answered(state)?.wants, 'agenda'),
    done: (s) => s.calendarReady,
  },
  {
    id: 'ia',
    group: 'recomendado',
    href: '/agents?tab=setup',
    minutes: 10,
    minRole: 'admin',
    applies: (s, state) => s.aiReady || !ruledOut(answered(state)?.wants, 'ia'),
    done: (s) => s.aiReady,
  },
  {
    id: 'respostas',
    group: 'recomendado',
    href: '/settings?tab=quick-replies',
    minutes: 3,
    minRole: 'agent',
    done: (s) => s.quickReplies > 0,
  },
  {
    id: 'setores',
    group: 'recomendado',
    href: '/settings?tab=atendimento',
    minutes: 5,
    minRole: 'admin',
    // Setores only help once there is someone to split the work with:
    // three people here, or a team of three on its way.
    applies: (s, state) => {
      const a = answered(state)
      return (
        s.members >= 3 || s.teams > 0 || (a?.team === 'team' && (a.teamSize ?? 0) >= 3)
      )
    },
    done: (s) => s.teams > 0,
  },
]

const CONFIRMABLE = new Set<SetupStepId>(STEPS.filter((d) => d.confirmable).map((d) => d.id))

/**
 * The steps done without leaving the list (Fase 3), and when each one
 * can be: connecting, inviting and accepting the funnel write to the
 * CRM, so they are for who may (never in a suspended CRM); the test
 * only watches, but has nothing to watch before WhatsApp is connected.
 */
const INLINE: Partial<
  Record<SetupStepId, (c: { canWrite: boolean; waits: boolean; canConfirm: boolean }) => boolean>
> = {
  whatsapp: (c) => c.canWrite,
  funil: (c) => c.canWrite && c.canConfirm,
  equipe: (c) => c.canWrite,
  teste: (c) => !c.waits,
}

export interface SetupStep {
  id: SetupStepId
  group: SetupGroup
  status: SetupStatus
  href: string
  minutes: number
  /** A pending step that should wait for this one first. */
  waitsFor: SetupStepId | null
  /** "Já está bom assim" is on offer right now. */
  canConfirm: boolean
  /** This person can do it right here, without leaving the list. */
  inline: boolean
}

/** The one funnel of the CRM, as the funnel step shows it for review. */
export interface SetupFunnel {
  name: string
  stages: string[]
}

export interface SetupSummary {
  /** The steps this person sees, in order. */
  steps: SetupStep[]
  /** Essentials done, of those this person sees and nobody left for later. */
  done: number
  total: number
  /** Minutes left in the essentials still pending. */
  minutesLeft: number
  /** Every essential is really done — a fact about the CRM, whoever asks. */
  complete: boolean
  /** Every essential is done or was left for later. */
  resolved: boolean
  hidden: boolean
  completedAt: string | null
  /** The Painel card and the top-bar chip are shown to this person. */
  showCard: boolean
  /** This person may leave steps for later, confirm and hide the list. */
  canManage: boolean
  /** What "Conferir o funil" reviews; null when there is nothing to accept. */
  funnel: SetupFunnel | null
  welcome: {
    status: WelcomeStatus
    /**
     * Take this person to the questions now: the owner's first entry
     * in a new CRM. Never the agency, never an admin, never twice.
     */
    autoOpen: boolean
  }
  /**
   * The person's own welcome (Fase 4): three screens for whoever comes
   * in as an attendant or a viewer. `autoOpen` takes them there on the
   * first visit, once.
   */
  person: {
    status: PersonWelcomeStatus
    autoOpen: boolean
  }
  /**
   * "Pedir ajuda da agência" (Fase 5). `canAsk` is for the CRM's own
   * owner and administrators — never the agency itself, never in a
   * suspended CRM. `asked` are the steps already waiting for the agency.
   */
  help: {
    canAsk: boolean
    asked: SetupStepId[]
  }
}

export function computeSetup(
  signals: SetupSignals,
  state: SetupState,
  viewer: SetupViewer,
): SetupSummary {
  const skipped = new Set(state.skipped)
  const all = STEPS.filter((d) => !d.applies || d.applies(signals, state)).map((d) => {
    const done = d.done(signals, state)
    const status: SetupStatus = done ? 'done' : skipped.has(d.id) ? 'skipped' : 'pending'
    return { def: d, done, status }
  })
  const doneIds = new Set(all.filter((x) => x.done).map((x) => x.def.id))

  const essentials = all.filter((x) => x.def.group === 'essencial')
  const complete = essentials.every((x) => x.done)
  const resolved = essentials.every((x) => x.status !== 'pending')

  const canManage = hasMinRole(viewer.role, 'admin')
  const visible = all.filter((x) => viewer.viaAgency || hasMinRole(viewer.role, x.def.minRole))

  const canWrite = canManage && !viewer.readOnly
  const steps: SetupStep[] = visible.map(({ def, status }) => {
    const waitsFor =
      status === 'pending' && def.needs && !doneIds.has(def.needs) ? def.needs : null
    const canConfirm = status !== 'done' && !!def.confirmable?.(signals)
    return {
      id: def.id,
      group: def.group,
      status,
      href: def.href,
      minutes: def.minutes,
      waitsFor,
      canConfirm,
      inline: INLINE[def.id]?.({ canWrite, waits: waitsFor !== null, canConfirm }) ?? false,
    }
  })

  const counted = steps.filter((s) => s.group === 'essencial' && s.status !== 'skipped')
  const pending = counted.filter((s) => s.status === 'pending')
  const hidden = state.hiddenAt !== null

  return {
    steps,
    done: counted.length - pending.length,
    total: counted.length,
    minutesLeft: pending.reduce((sum, s) => sum + s.minutes, 0),
    complete,
    resolved,
    hidden,
    completedAt: state.essentialsDoneAt,
    showCard:
      (canManage || viewer.viaAgency) && !hidden && !resolved && state.essentialsDoneAt === null,
    canManage,
    funnel: canManage ? signals.singlePipeline : null,
    welcome: {
      status: state.welcome.status,
      autoOpen:
        state.welcome.status === 'open' &&
        viewer.role === 'owner' &&
        !viewer.viaAgency &&
        !viewer.readOnly,
    },
    person: {
      status: viewer.person ?? 'unavailable',
      autoOpen: personWelcomeAutoOpen(viewer.person ?? 'unavailable', viewer),
    },
    help: {
      canAsk: !!viewer.help?.available && canWrite && !viewer.viaAgency,
      asked: viewer.help?.asked ?? [],
    },
  }
}

/**
 * Where the list goes after a step is finished in place: the next
 * essential still pending that can be done here too. Null when the
 * rest needs another screen, or nothing is left.
 */
export function nextInlineStepId(steps: SetupStep[]): SetupStepId | null {
  return (
    steps.find(
      (s) => s.group === 'essencial' && s.status === 'pending' && s.inline && s.waitsFor === null,
    )?.id ?? null
  )
}

// ------------------------------------------------------------
// Reading the database's answer
// ------------------------------------------------------------

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0

/** account_setup_signals() → SetupSignals. Anything missing reads as "not there". */
export function parseSetupSignals(raw: unknown): SetupSignals {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const single = r.single_pipeline as { name?: unknown; stages?: unknown } | null | undefined
  return {
    whatsappConnected: r.whatsapp_connected === true,
    instagramConnected: r.instagram_connected === true,
    pipelines: count(r.pipelines),
    singlePipeline:
      single && typeof single === 'object' && typeof single.name === 'string'
        ? {
            name: single.name,
            stages: Array.isArray(single.stages)
              ? single.stages.filter((s): s is string => typeof s === 'string')
              : [],
          }
        : null,
    dealsMoved: r.deals_moved === true,
    members: count(r.members),
    pendingInvites: count(r.pending_invites),
    customerMessage: r.customer_message === true,
    activeAutomations: count(r.active_automations),
    hasLeads: r.has_leads === true,
    leadSourceOn: r.lead_source_on === true,
    calendarReady: r.calendar_ready === true,
    aiReady: r.ai_ready === true,
    quickReplies: count(r.quick_replies),
    teams: count(r.teams),
  }
}

const stepIds = (v: unknown): SetupStepId[] =>
  Array.isArray(v) ? [...new Set(v.filter(isSetupStepId))] : []

const isoOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/**
 * Where the welcome stands. Done wins over everything (a CRM from
 * before the welcome may still answer it); a CRM with no row yet is
 * a new one, waiting for its owner.
 */
function welcomeStatus(r: Record<string, unknown>): WelcomeStatus {
  if (isoOrNull(r.welcome_done_at)) return 'done'
  if (r.welcome_exempt === true) return 'exempt'
  if (isoOrNull(r.welcome_later_at)) return 'later'
  return 'open'
}

/**
 * A row of account_setup → SetupState. No row is the empty state.
 * `welcomeAvailable` says the row was read with the welcome columns
 * (migration 084 is applied); without it there is no welcome.
 */
export function parseSetupState(row: unknown, welcomeAvailable = false): SetupState {
  const r = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>
  return {
    skipped: stepIds(r.skipped),
    confirmed: stepIds(r.confirmed).filter((id) => CONFIRMABLE.has(id)),
    hiddenAt: isoOrNull(r.hidden_at),
    essentialsDoneAt: isoOrNull(r.essentials_done_at),
    welcome: welcomeAvailable
      ? { status: welcomeStatus(r), answers: parseWelcomeAnswers(r.welcome_answers) }
      : EMPTY_SETUP_STATE.welcome,
  }
}

// ------------------------------------------------------------
// What a person can do to the list
// ------------------------------------------------------------

export type SetupAction =
  | { type: 'skip'; step: SetupStepId }
  | { type: 'resume'; step: SetupStepId }
  | { type: 'confirm'; step: SetupStepId }
  | { type: 'hide' }
  | { type: 'show' }
  /** "Pedir ajuda da agência" — leaves the list as it is (Fase 5). */
  | { type: 'help'; step: SetupStepId }

/** The body of PATCH /api/setup, or null when it asks for nothing valid. */
export function parseSetupAction(body: unknown): SetupAction | null {
  if (!body || typeof body !== 'object') return null
  const { action, step } = body as { action?: unknown; step?: unknown }
  if (action === 'hide' || action === 'show') return { type: action }
  if (action !== 'skip' && action !== 'resume' && action !== 'confirm' && action !== 'help') {
    return null
  }
  if (!isSetupStepId(step)) return null
  if (action === 'confirm' && !CONFIRMABLE.has(step)) return null
  return { type: action, step }
}

export function applySetupAction(state: SetupState, action: SetupAction, nowIso: string): SetupState {
  const without = (list: SetupStepId[], id: SetupStepId) => list.filter((x) => x !== id)
  switch (action.type) {
    case 'skip':
      return { ...state, skipped: [...without(state.skipped, action.step), action.step] }
    case 'resume':
      return { ...state, skipped: without(state.skipped, action.step) }
    case 'confirm':
      // Confirming is the opposite of leaving for later.
      return {
        ...state,
        confirmed: [...without(state.confirmed, action.step), action.step],
        skipped: without(state.skipped, action.step),
      }
    case 'hide':
      return { ...state, hiddenAt: state.hiddenAt ?? nowIso }
    case 'show':
      return { ...state, hiddenAt: null }
    case 'help':
      // Asking is the agency's business, not the list's.
      return state
  }
}
