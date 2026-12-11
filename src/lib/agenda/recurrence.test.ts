import { describe, expect, it } from 'vitest'

import { messageVars, renderMessage, withRepeat, DEFAULT_RESCHEDULE_TEXT } from './message-text'
import { describeRule, describeSeries, nextRuleDay, presetRule, ruleDays } from './recurrence'

// 2030-01-07 is a Monday.
const MONDAY = '2030-01-07'

describe('describeRule', () => {
  it('weekly, on one or more days', () => {
    expect(describeRule(presetRule('weekly', MONDAY), MONDAY, 6 * 60)).toBe('toda segunda às 06:00')
    expect(describeRule({ freq: 'weekly', interval: 1, weekdays: [1, 3] }, MONDAY, 6 * 60)).toBe(
      'toda segunda e quarta às 06:00',
    )
    expect(describeRule({ freq: 'weekly', interval: 1, weekdays: [6] }, MONDAY, 9 * 60)).toBe(
      'todo sábado às 09:00',
    )
  })

  it('every few weeks, and monthly', () => {
    expect(describeRule(presetRule('biweekly', '2030-01-08'), '2030-01-08', 7 * 60 + 30)).toBe(
      'a cada 2 semanas, na terça, às 07:30',
    )
    expect(describeRule(presetRule('monthly', MONDAY), MONDAY, 9 * 60)).toBe('todo mês, no dia 7, às 09:00')
  })

  it('a stored series', () => {
    expect(
      describeSeries({
        freq: 'weekly',
        interval_count: 1,
        weekdays: [2, 4],
        start_date: '2030-01-08',
        start_time: '18:00:00',
      }),
    ).toBe('toda terça e quinta às 18:00')
  })
})

describe('ruleDays (same rule as calendar_series_dates)', () => {
  it('weekly on Monday and Wednesday', () => {
    expect(
      ruleDays({ freq: 'weekly', interval: 1, weekdays: [1, 3], until: null, count: null }, MONDAY, '2030-01-20'),
    ).toEqual(['2030-01-07', '2030-01-09', '2030-01-14', '2030-01-16'])
  })

  it('every 2 weeks, up to a number of times', () => {
    expect(
      ruleDays({ freq: 'weekly', interval: 2, weekdays: [1], until: null, count: 3 }, MONDAY, '2030-12-31'),
    ).toEqual(['2030-01-07', '2030-01-21', '2030-02-04'])
  })

  it('monthly skips a month without that day, and stops at the end date', () => {
    expect(
      ruleDays({ freq: 'monthly', interval: 1, weekdays: [], until: '2030-05-31', count: null }, '2030-01-31', '2030-12-31'),
    ).toEqual(['2030-01-31', '2030-03-31', '2030-05-31'])
  })
})

describe('the reschedule message', () => {
  const vars = messageVars({
    contactName: 'Ana Lúcia Souza',
    calendarName: 'Dra. Rita',
    startsAt: '2030-01-09T13:00:00Z',
    timezone: 'America/Sao_Paulo',
    previousStartsAt: '2030-01-07T12:00:00Z',
  })

  it('says the new time, and can say the old one', () => {
    expect(renderMessage(DEFAULT_RESCHEDULE_TEXT, vars)).toBe(
      'Olá, Ana! Seu horário com Dra. Rita foi remarcado para quarta-feira, 9 de janeiro, às 10:00. Se não puder, é só responder aqui.',
    )
    expect(renderMessage('Era {data_anterior} às {hora_anterior}.', vars)).toBe('Era 7 de janeiro às 09:00.')
  })

  it('the first of a repeating appointment says how it repeats', () => {
    expect(withRepeat('Marcado.', 'toda segunda às 06:00')).toBe(
      'Marcado. Esse horário se repete {repeticao}.',
    )
    expect(withRepeat('Marcado, {repeticao}.', 'toda segunda às 06:00')).toBe('Marcado, {repeticao}.')
    expect(withRepeat('Marcado.', null)).toBe('Marcado.')
  })
})

describe('nextRuleDay (repeating an appointment that already exists)', () => {
  it('weekly: the same weekday next week', () => {
    expect(nextRuleDay(presetRule('weekly', MONDAY), MONDAY)).toBe('2030-01-14')
  })

  it('every 2 weeks keeps the rhythm from the appointment\'s week', () => {
    expect(nextRuleDay(presetRule('biweekly', MONDAY), MONDAY)).toBe('2030-01-21')
  })

  it('several weekdays: the next one, even in the same week', () => {
    const rule = { freq: 'weekly' as const, interval: 1, weekdays: [1, 3, 5], until: null, count: null }
    expect(nextRuleDay(rule, MONDAY)).toBe('2030-01-09')
    expect(nextRuleDay(rule, '2030-01-11')).toBe('2030-01-14')
  })

  it('a weekday the appointment is not on still counts from its week', () => {
    const rule = { freq: 'weekly' as const, interval: 2, weekdays: [3], until: null, count: null }
    expect(nextRuleDay(rule, MONDAY)).toBe('2030-01-09')
    expect(nextRuleDay(rule, '2030-01-10')).toBe('2030-01-23')
  })

  it('monthly, skipping a month without the day', () => {
    expect(nextRuleDay(presetRule('monthly', '2030-01-15'), '2030-01-15')).toBe('2030-02-15')
    expect(nextRuleDay(presetRule('monthly', '2030-01-31'), '2030-01-31')).toBe('2030-03-31')
  })

  it('an end before the next day: nothing to repeat', () => {
    const rule = { ...presetRule('weekly', MONDAY), until: '2030-01-10' }
    expect(nextRuleDay(rule, MONDAY)).toBeNull()
    expect(nextRuleDay({ ...rule, until: '2030-01-14' }, MONDAY)).toBe('2030-01-14')
  })
})
