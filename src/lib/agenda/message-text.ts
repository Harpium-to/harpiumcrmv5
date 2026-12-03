// ============================================================
// The words of the agenda's messages to the customer — pure, so the
// screen can show (and let someone edit) the exact text before it
// goes, and the sender (messages.ts) fills the same one.
// ============================================================

import { dayKeyOf, formatDayAndMonth, formatTime, safeTimeZone, weekdayLong, weekdayOf } from './time'

export const DEFAULT_CONFIRM_TEXT =
  'Olá, {nome}! Seu horário com {agenda} está marcado para {dia}, {data}, às {hora}.'

export const DEFAULT_REMINDER_TEXT =
  'Olá, {nome}! Passando para lembrar do seu horário com {agenda}: {dia}, {data}, às {hora}. Se não puder vir, é só avisar por aqui.'

/** 089: when an appointment is moved. */
export const DEFAULT_RESCHEDULE_TEXT =
  'Olá, {nome}! Seu horário com {agenda} foi remarcado para {dia}, {data}, às {hora}. Se não puder, é só responder aqui.'

/** What a message's text may use, in the order the form lists them. */
export const MESSAGE_VARIABLES = [
  'nome',
  'agenda',
  'dia',
  'data',
  'hora',
  'data_anterior',
  'hora_anterior',
  'repeticao',
] as const

export type MessageVars = Record<(typeof MESSAGE_VARIABLES)[number], string>

/** The words an appointment is described with, on the agenda's own clock. */
export function messageVars(input: {
  contactName: string | null | undefined
  calendarName: string
  startsAt: string
  timezone: string
  /** Where it was before it was moved (089), for {data_anterior} / {hora_anterior}. */
  previousStartsAt?: string | null
  /** How it repeats (089): "toda segunda às 06:00". */
  repeticao?: string | null
}): MessageVars {
  const zone = safeTimeZone(input.timezone)
  const start = new Date(input.startsAt)
  const dayKey = dayKeyOf(start, zone)
  const previous = input.previousStartsAt ? new Date(input.previousStartsAt) : null
  const previousDay = previous ? dayKeyOf(previous, zone) : null
  return {
    // First name only: "Olá, Ana Paula Souza Lima!" reads like a form.
    nome: (input.contactName ?? '').trim().split(/\s+/)[0] ?? '',
    agenda: input.calendarName,
    dia: weekdayLong(weekdayOf(dayKey)),
    data: formatDayAndMonth(dayKey),
    hora: formatTime(start, zone),
    data_anterior: previousDay ? formatDayAndMonth(previousDay) : '',
    hora_anterior: previous ? formatTime(previous, zone) : '',
    repeticao: input.repeticao ?? '',
  }
}

/**
 * Fill a message's `{variables}`. A contact saved without a name must
 * not get "Olá, !", so the gap an empty variable leaves is closed up.
 * Anything in braces that is not a variable is left as written.
 */
export function renderMessage(text: string, vars: MessageVars): string {
  const filled = text
    .replace(/\{(\w+)\}/g, (whole, key: string) =>
      key in vars ? vars[key as keyof MessageVars] : whole,
    )
    .replace(/,\s*([!.?])/g, '$1')
    .replace(/\s+([!.?,])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  // "{nome}, seu horário…" with no name would open on a comma.
  const opened = filled.replace(/^[\s,]+/, '')
  return opened === filled ? filled : opened.charAt(0).toUpperCase() + opened.slice(1)
}

/**
 * The confirmation of the first of a repeating appointment says how it
 * repeats, even when the agenda's text was written before repeats
 * existed and has no {repeticao}.
 */
export function withRepeat(text: string, repeticao: string | null | undefined): string {
  if (!repeticao || text.includes('{repeticao}')) return text
  return `${text.trim()} Esse horário se repete {repeticao}.`
}
