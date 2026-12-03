import { describe, expect, it } from 'vitest'

import { DEFAULT_BUSINESS_HOURS } from './hours'
import { EMPTY_WELCOME_ANSWERS, parseWelcomeSubmission, type WelcomeData } from './welcome'
import {
  clampTeamSize,
  formFromData,
  NOTHING_ANSWERED,
  stepProblem,
  toggle,
  toSubmission,
  WELCOME_STEPS,
  type WelcomeAnswered,
  type WelcomeForm,
} from './welcome-form'

const NEW: WelcomeData = {
  status: 'open',
  company: { name: 'Clínica Sol', niche: 'medical_clinic', currency: 'BRL' },
  timezone: null,
  hours: null,
  answers: EMPTY_WELCOME_ANSWERS,
}

const ALL: WelcomeAnswered = { company: true, hours: true, team: true, origins: true, wants: true }

describe('where the questions start', () => {
  it('asks five questions, the company first', () => {
    expect(WELCOME_STEPS).toEqual(['company', 'hours', 'team', 'origins', 'wants'])
  })

  it('a new CRM starts from what the agency filled in and what most companies answer', () => {
    expect(formFromData(NEW, 'America/Manaus')).toEqual({
      name: 'Clínica Sol',
      niche: 'medical_clinic',
      timezone: 'America/Manaus',
      days: [1, 2, 3, 4, 5],
      opens: '08:00',
      closes: '18:00',
      team: null,
      teamSize: 2,
      origins: ['whatsapp'],
      wants: ['welcome', 'out_of_office'],
    })
  })

  it('falls back to Brasília when the device does not say where it is', () => {
    expect(formFromData(NEW, null).timezone).toBe('America/Sao_Paulo')
    expect(formFromData(NEW, 'Lua/Mar').timezone).toBe('America/Sao_Paulo')
  })

  it('answering again starts from what was answered, not from the suggestions', () => {
    const form = formFromData(
      {
        ...NEW,
        status: 'done',
        company: { name: 'Sol', niche: null, currency: 'BRL' },
        timezone: 'America/Cuiaba',
        hours: { days: [6], opens: '09:00', closes: '13:00' },
        answers: { team: 'team', teamSize: 4, origins: [], wants: ['ia'] },
      },
      'America/Sao_Paulo',
    )
    expect(form).toMatchObject({
      niche: '',
      timezone: 'America/Cuiaba',
      days: [6],
      opens: '09:00',
      closes: '13:00',
      team: 'team',
      teamSize: 4,
      // "Nothing ticked" was an answer: it is not replaced by a suggestion.
      origins: [],
      wants: ['ia'],
    })
  })
})

describe('what stops "Continuar"', () => {
  const form = (over: Partial<WelcomeForm> = {}): WelcomeForm => ({
    ...formFromData(NEW, null),
    ...over,
  })

  it('the suggested answers are all fine, except the one only the person knows', () => {
    const f = form()
    expect(stepProblem('company', f)).toBeNull()
    expect(stepProblem('hours', f)).toBeNull()
    expect(stepProblem('origins', f)).toBeNull()
    expect(stepProblem('wants', f)).toBeNull()
    expect(stepProblem('team', f)).toBe('team.choose')
  })

  it('a company needs a name of a sane size', () => {
    expect(stepProblem('company', form({ name: '   ' }))).toBe('company.nameRequired')
    expect(stepProblem('company', form({ name: 'a'.repeat(81) }))).toBe('company.nameTooLong')
    expect(stepProblem('company', form({ niche: '' }))).toBeNull()
  })

  it('hours need a day and two different times', () => {
    expect(stepProblem('hours', form({ days: [] }))).toBe('hours.needDay')
    expect(stepProblem('hours', form({ opens: '08:00', closes: '08:00' }))).toBe('hours.sameTime')
    expect(stepProblem('hours', form({ opens: '' }))).toBe('hours.sameTime')
    // Across midnight is a real answer.
    expect(stepProblem('hours', form({ opens: '18:00', closes: '02:00' }))).toBeNull()
  })

  it('nothing ticked is an answer to the multiple-choice questions', () => {
    expect(stepProblem('origins', form({ origins: [] }))).toBeNull()
    expect(stepProblem('wants', form({ wants: [] }))).toBeNull()
  })
})

describe('what is sent', () => {
  const form: WelcomeForm = {
    name: '  Clínica Sol ',
    niche: 'medical_clinic',
    timezone: 'America/Sao_Paulo',
    days: [5, 1, 3],
    opens: '09:00',
    closes: '17:00',
    team: 'team',
    teamSize: 3,
    origins: ['whatsapp', 'site'],
    wants: ['welcome', 'ia'],
  }

  it('everything answered', () => {
    expect(toSubmission(form, ALL)).toEqual({
      company: { name: 'Clínica Sol', niche: 'medical_clinic' },
      timezone: 'America/Sao_Paulo',
      hours: { days: [1, 3, 5], opens: '09:00', closes: '17:00' },
      answers: { team: 'team', team_size: 3, origins: ['whatsapp', 'site'], wants: ['welcome', 'ia'] },
    })
  })

  it('a skipped question sends nothing of what was on the screen', () => {
    expect(toSubmission(form, NOTHING_ANSWERED)).toEqual({
      company: null,
      timezone: null,
      hours: null,
      answers: {},
    })
  })

  it('"Só eu" sends no team size, whatever the field held', () => {
    const body = toSubmission({ ...form, team: 'solo', teamSize: 9 }, ALL)
    expect(body.answers).toMatchObject({ team: 'solo' })
    expect(body.answers).not.toHaveProperty('team_size')
  })

  it('no segment chosen leaves the segment as it is', () => {
    expect(toSubmission({ ...form, niche: '' }, ALL).company).toEqual({ name: 'Clínica Sol', niche: null })
  })

  it('is always something the server accepts', () => {
    for (const answered of [ALL, NOTHING_ANSWERED, { ...ALL, hours: false }, { ...NOTHING_ANSWERED, wants: true }]) {
      const parsed = parseWelcomeSubmission(JSON.parse(JSON.stringify(toSubmission(form, answered))))
      expect(parsed.ok).toBe(true)
    }
    const defaults = parseWelcomeSubmission(toSubmission(formFromData(NEW, null), { ...ALL, team: false }))
    expect(defaults.ok && defaults.value.hours).toEqual(DEFAULT_BUSINESS_HOURS)
  })
})

describe('small helpers', () => {
  it('a team is between two people and the limit', () => {
    expect(clampTeamSize(1)).toBe(2)
    expect(clampTeamSize(3.4)).toBe(3)
    expect(clampTeamSize(100000)).toBe(500)
    expect(clampTeamSize(Number.NaN)).toBe(2)
  })

  it('toggle ticks and unticks without touching the input', () => {
    const list = ['a', 'b'] as const
    expect(toggle(list, 'b')).toEqual(['a'])
    expect(toggle(list, 'c')).toEqual(['a', 'b', 'c'])
    expect(list).toEqual(['a', 'b'])
  })
})
