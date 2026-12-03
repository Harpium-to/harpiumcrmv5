// ============================================================
// The first-steps list: reading and writing it (migrations 083–086).
//
// The rules are in ./steps.ts; this file only talks to the database,
// always with the caller's own session, so RLS decides who may write.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'

import { isMissingColumn, isMissingFunction, isMissingTable } from '@/lib/auth/account-context'
import { isAccountRole } from '@/lib/auth/roles'

import { parseBusinessHours, type BusinessHours } from './hours'
import {
  answersConversations,
  parsePersonWelcome,
  type PersonWelcomeData,
  type PersonWelcomeStatus,
} from './person'
import {
  isSetupStepId,
  parseSetupSignals,
  parseSetupState,
  type SetupHelpState,
  type SetupSignals,
  type SetupState,
  type SetupStepId,
} from './steps'

export interface SetupData {
  signals: SetupSignals
  state: SetupState
}

const LIST_COLUMNS = 'skipped, confirmed, hidden_at, essentials_done_at'
// Since 084. Read together so the list and the welcome never disagree.
const WELCOME_COLUMNS = `${LIST_COLUMNS}, welcome_answers, welcome_done_at, welcome_later_at, welcome_exempt`

/**
 * The list's row, with the welcome when migration 084 is applied.
 * Before it the welcome columns do not exist: the row is read as 083
 * left it and the welcome reads as "unavailable", so deploying the
 * code ahead of the migration changes nothing.
 */
async function loadState(supabase: SupabaseClient, accountId: string): Promise<SetupState | null> {
  const row = await supabase
    .from('account_setup')
    .select(WELCOME_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()
  if (!row.error) return parseSetupState(row.data, true)
  if (isMissingTable(row.error)) return null
  if (!isMissingColumn(row.error)) throw row.error

  const old = await supabase
    .from('account_setup')
    .select(LIST_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()
  if (old.error) {
    if (isMissingTable(old.error)) return null
    throw old.error
  }
  return parseSetupState(old.data, false)
}

/**
 * What the list needs to know about a CRM. `null` means migration 083
 * is not applied yet: the list does not exist, and the screens that
 * show it stay as they were.
 */
export async function loadSetup(
  supabase: SupabaseClient,
  accountId: string,
): Promise<SetupData | null> {
  const [signals, state] = await Promise.all([
    supabase.rpc('account_setup_signals', { p_account_id: accountId }),
    loadState(supabase, accountId),
  ])
  if (signals.error) {
    if (isMissingFunction(signals.error)) return null
    throw signals.error
  }
  if (!state) return null
  return { signals: parseSetupSignals(signals.data), state }
}

/** The company's opening hours and time zone (084). */
export interface CompanyHours {
  hours: BusinessHours | null
  timezone: string | null
}

/**
 * The hours a CRM keeps. Nothing saved, or 084 not applied, reads as
 * "no hours" — never as an error: the callers are the automation
 * engine and the welcome, and neither should stop over this.
 */
export async function loadCompanyHours(
  supabase: SupabaseClient,
  accountId: string,
): Promise<CompanyHours> {
  const { data, error } = await supabase
    .from('account_setup')
    .select('business_hours, timezone')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) {
    if (!isMissingColumn(error) && !isMissingTable(error)) {
      console.error('[setup] could not read the opening hours:', error)
    }
    return { hours: null, timezone: null }
  }
  const row = (data ?? {}) as { business_hours?: unknown; timezone?: unknown }
  return {
    hours: parseBusinessHours(row.business_hours),
    timezone: typeof row.timezone === 'string' && row.timezone ? row.timezone : null,
  }
}

/**
 * Save what a person decided: steps left for later, steps confirmed
 * and whether the list is hidden. `hiddenBy` is only written when the
 * action was hiding or showing, so it keeps saying who hid it.
 */
export async function saveSetupChoices(
  supabase: SupabaseClient,
  accountId: string,
  state: SetupState,
  hiddenBy?: string | null,
): Promise<void> {
  const { error } = await supabase.from('account_setup').upsert(
    {
      account_id: accountId,
      skipped: state.skipped,
      confirmed: state.confirmed,
      hidden_at: state.hiddenAt,
      ...(hiddenBy === undefined ? {} : { hidden_by: hiddenBy }),
    },
    { onConflict: 'account_id' },
  )
  if (error) throw error
}

/**
 * Write down the first time every essential was done. Only this
 * column: a choice saved at the same moment is not overwritten. A
 * refusal (a suspended CRM, say) is not an error worth showing — the
 * next read tries again.
 */
export async function markEssentialsDone(
  supabase: SupabaseClient,
  accountId: string,
  nowIso: string,
): Promise<boolean> {
  const { error } = await supabase
    .from('account_setup')
    .upsert({ account_id: accountId, essentials_done_at: nowIso }, { onConflict: 'account_id' })
  if (error) console.error('[setup] could not record the essentials as done:', error)
  return !error
}

/**
 * "Configurar depois": the questions stop opening by themselves and
 * stay as a step of the list. Only this column is written.
 */
export async function deferWelcome(
  supabase: SupabaseClient,
  accountId: string,
  nowIso: string,
): Promise<void> {
  const { error } = await supabase
    .from('account_setup')
    .upsert({ account_id: accountId, welcome_later_at: nowIso }, { onConflict: 'account_id' })
  if (error) throw error
}

/** What the "Fazer um teste" step watches while it waits. */
export interface TestWatch {
  /** The conversation of the last message a customer sent, if any. */
  conversationId: string | null
  /**
   * The number to send the test to, in digits, when this CRM is paired
   * by QR code. The official number is not kept here (Meta has it).
   */
  number: string | null
}

/**
 * Has a customer's message arrived, and where. Read as the person
 * asking (RLS): a conversation they cannot open is not offered to them.
 * Never throws: a failed read is "nothing yet", and the next one tries
 * again.
 */
export async function loadTestWatch(
  supabase: SupabaseClient,
  accountId: string,
): Promise<TestWatch> {
  const [message, paired] = await Promise.all([
    supabase
      .from('messages')
      .select('conversation_id, conversations!inner(account_id)')
      .eq('conversations.account_id', accountId)
      .eq('sender_type', 'customer')
      .order('created_at', { ascending: false })
      .limit(1),
    supabase
      .from('uazapi_config')
      .select('paired_phone, enabled')
      .eq('account_id', accountId)
      .maybeSingle(),
  ])
  if (message.error) console.error('[setup] could not look for the first message:', message.error)

  const first = (message.data as { conversation_id?: unknown }[] | null)?.[0]
  const row = paired.data as { paired_phone?: unknown; enabled?: unknown } | null
  const digits =
    row?.enabled === true && typeof row.paired_phone === 'string'
      ? row.paired_phone.replace(/\D/g, '')
      : ''
  return {
    conversationId: typeof first?.conversation_id === 'string' ? first.conversation_id : null,
    number: digits || null,
  }
}

// ------------------------------------------------------------
// The person's own welcome (Fase 4, migration 085)
// ------------------------------------------------------------

/**
 * Where this person's welcome stands in this CRM. Never throws: the
 * welcome is a courtesy riding on the list's answer, and must not take
 * the list down with it. Before 085, without a membership (the agency
 * inside a client CRM) or on a failed read there is none to show.
 */
export async function loadPersonWelcome(
  supabase: SupabaseClient,
  accountId: string,
  userId: string,
): Promise<PersonWelcomeStatus> {
  try {
    const { data, error } = await supabase
      .from('account_members')
      .select('welcomed_at, welcome_exempt')
      .eq('account_id', accountId)
      .eq('user_id', userId)
      .maybeSingle()
    if (error) {
      if (!isMissingColumn(error)) console.error('[setup] could not read the person\'s welcome:', error)
      return 'unavailable'
    }
    return parsePersonWelcome(data)
  } catch (err) {
    console.error('[setup] could not read the person\'s welcome:', err)
    return 'unavailable'
  }
}

/**
 * What the three screens start from: the membership (role, "Receber
 * conversas", the welcome) and the person's name and photo. `null`
 * when there is no welcome for this person here — migration 085 is
 * not applied, or they have no membership.
 */
export async function loadPersonWelcomeData(
  supabase: SupabaseClient,
  ctx: { accountId: string; userId: string; crm: string; readOnly: boolean },
): Promise<PersonWelcomeData | null> {
  const [member, profile] = await Promise.all([
    supabase
      .from('account_members')
      .select('role, receives_conversations, welcomed_at, welcome_exempt')
      .eq('account_id', ctx.accountId)
      .eq('user_id', ctx.userId)
      .maybeSingle(),
    supabase.from('profiles').select('full_name, avatar_url').eq('user_id', ctx.userId).maybeSingle(),
  ])
  if (member.error) {
    if (isMissingColumn(member.error)) return null
    throw member.error
  }
  const status = parsePersonWelcome(member.data)
  const row = member.data as { role?: unknown; receives_conversations?: unknown } | null
  if (status === 'unavailable' || !row || !isAccountRole(row.role)) return null
  if (profile.error) throw profile.error

  const who = profile.data as { full_name?: unknown; avatar_url?: unknown } | null
  return {
    status,
    role: row.role,
    userId: ctx.userId,
    crm: ctx.crm,
    name: typeof who?.full_name === 'string' ? who.full_name : '',
    avatarUrl: typeof who?.avatar_url === 'string' && who.avatar_url ? who.avatar_url : null,
    receives: answersConversations(row.role) ? row.receives_conversations !== false : null,
    readOnly: ctx.readOnly,
  }
}

/**
 * "I have seen it", on the person's own membership. False when the
 * welcome does not exist yet (before 085); a refusal is thrown.
 */
export async function markPersonWelcomed(
  supabase: SupabaseClient,
  accountId: string,
): Promise<boolean> {
  const { error } = await supabase.rpc('account_member_mark_welcomed', { p_account_id: accountId })
  if (!error) return true
  if (isMissingFunction(error)) return false
  throw error
}

// ------------------------------------------------------------
// "Pedir ajuda da agência" (Fase 5, migration 086)
// ------------------------------------------------------------

const NO_HELP: SetupHelpState = { available: false, asked: [] }

/**
 * The steps this CRM asked the agency about and the agency has not
 * resolved yet. Never throws: before 086 (or on a failed read) nobody
 * is offered to ask, and the list itself carries on.
 */
export async function loadSetupHelp(
  supabase: SupabaseClient,
  accountId: string,
): Promise<SetupHelpState> {
  try {
    const { data, error } = await supabase
      .from('setup_help_requests')
      .select('step')
      .eq('account_id', accountId)
      .is('resolved_at', null)
    if (error) {
      if (!isMissingTable(error)) console.error('[setup] could not read the help requests:', error)
      return NO_HELP
    }
    const asked = ((data ?? []) as { step?: unknown }[])
      .map((r) => r.step)
      .filter(isSetupStepId)
    return { available: true, asked }
  } catch (err) {
    console.error('[setup] could not read the help requests:', err)
    return NO_HELP
  }
}

/**
 * Ask the agency for help with one step. Asking twice is the same
 * request. False when the request does not exist yet (before 086); a
 * refusal (an attendant, the agency itself, a suspended CRM) is thrown.
 */
export async function requestSetupHelp(
  supabase: SupabaseClient,
  accountId: string,
  step: SetupStepId,
): Promise<boolean> {
  const { error } = await supabase.rpc('account_setup_request_help', {
    p_account_id: accountId,
    p_step: step,
  })
  if (!error) return true
  if (isMissingFunction(error)) return false
  throw error
}
