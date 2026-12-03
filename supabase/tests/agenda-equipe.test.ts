// ============================================================
// Migration 089 — agenda da equipe: telling the customer about a
// move, repeating appointments, and when free times start.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M089 = '089_agenda_equipe.sql'

const contactId = async (w: World, name: string) =>
  (await sql<{ id: string }>(w.db, 'SELECT id FROM contacts WHERE name = $1', [name]))[0].id

const newCalendar = async (w: World, name: string, account = w.A, user = U.alice) =>
  (
    await asUser<{ id: string }>(
      w.db,
      user,
      `INSERT INTO calendars (account_id, name, created_by) VALUES ($1, $2, auth.uid()) RETURNING id`,
      [account, name],
    )
  )[0].id

type Claim = { event_id: string; notification: string; message_text: string | null }

describe('089 — telling the customer about a move', () => {
  let w: World
  let cal: string
  let ana: string
  beforeAll(async () => {
    w = await buildWorld()
    cal = await newCalendar(w, 'Dr. João')
    ana = await contactId(w, 'Ana')
  })

  const claim = () => sql<Claim>(w.db, 'SELECT * FROM claim_calendar_notifications(50, NULL)')
  const kinds = async () => (await claim()).map((c) => c.notification)
  const setCalendar = (set: string, id = cal) => sql(w.db, `UPDATE calendars SET ${set} WHERE id = $1`, [id])
  const appointment = async (hoursAhead: number, setHoursAgo = 0) =>
    (
      await sql<{ id: string }>(
        w.db,
        `INSERT INTO calendar_events (account_id, calendar_id, contact_id, starts_at, ends_at, time_set_at)
         VALUES ($1, $2, $3,
                 NOW() + make_interval(hours => $4),
                 NOW() + make_interval(hours => $4, mins => 30),
                 NOW() - make_interval(hours => $5))
         RETURNING id`,
        [w.A, cal, ana, hoursAhead, setHoursAgo],
      )
    )[0].id
  const moveADay = (id: string) =>
    asUser(
      w.db,
      U.bob,
      `UPDATE calendar_events
       SET starts_at = starts_at + INTERVAL '1 day', ends_at = ends_at + INTERVAL '1 day'
       WHERE id = $1`,
      [id],
    )
  const row = async (id: string) =>
    (
      await sql<{
        starts_at: Date
        previous_starts_at: Date | null
        confirmation_at: Date | null
        reschedule_notice_at: Date | null
        reminder_at: Date | null
      }>(w.db, 'SELECT * FROM calendar_events WHERE id = $1', [id])
    )[0]
  const clear = () => sql(w.db, 'DELETE FROM calendar_events')

  it('a new agenda asks before telling', async () => {
    expect(await sql(w.db, 'SELECT reschedule_mode FROM calendars WHERE id = $1', [cal])).toEqual([
      { reschedule_mode: 'ask' },
    ])
  })

  it('a move keeps the confirmation the customer got and remembers where it was', async () => {
    await setCalendar(`confirm_enabled = TRUE`)
    const id = await appointment(48)
    expect(await kinds()).toEqual(['confirmation'])
    const before = await row(id)
    await moveADay(id)
    const after = await row(id)
    expect(after.previous_starts_at).toEqual(before.starts_at)
    expect(after.confirmation_at).toEqual(before.confirmation_at)
    // 'ask': the person who moved it decides; nothing goes on its own.
    expect(await kinds()).toEqual([])
    await clear()
  })

  it('on "auto" the customer is told it was moved — once, with the agenda’s text', async () => {
    await setCalendar(`reschedule_mode = 'auto', reschedule_text = 'Mudou, {nome}!'`)
    const id = await appointment(48)
    await claim()
    await moveADay(id)
    const got = await claim()
    expect(got.map((c) => [c.event_id, c.notification, c.message_text])).toEqual([
      [id, 'reschedule', 'Mudou, {nome}!'],
    ])
    expect(await claim()).toEqual([])
    // Moved again: one more notice, for the new time.
    await moveADay(id)
    expect(await kinds()).toEqual(['reschedule'])
    await clear()
  })

  it('moved minutes after booking, before anything went: the new time is confirmed instead', async () => {
    const id = await appointment(48)
    await moveADay(id)
    expect((await row(id)).previous_starts_at).toBeNull()
    expect(await kinds()).toEqual(['confirmation'])
    await clear()
  })

  it('an agenda without confirmations still tells about a move of an older booking', async () => {
    await setCalendar(`confirm_enabled = FALSE`)
    const id = await appointment(48, 2)
    await moveADay(id)
    expect((await row(id)).previous_starts_at).not.toBeNull()
    expect(await kinds()).toEqual(['reschedule'])
    await clear()
  })

  it('moving it to another professional is a move too', async () => {
    const other = await newCalendar(w, 'Dra. Rita')
    await setCalendar(`reschedule_mode = 'auto'`, other)
    const id = await appointment(48, 2)
    await asUser(w.db, U.bob, `UPDATE calendar_events SET calendar_id = $2 WHERE id = $1`, [id, other])
    const after = await row(id)
    expect(after.previous_starts_at).toEqual(after.starts_at)
    expect(await kinds()).toEqual(['reschedule'])
    await clear()
  })

  it('a title change is not a move', async () => {
    const id = await appointment(48, 2)
    await asUser(w.db, U.bob, `UPDATE calendar_events SET title = '73C' WHERE id = $1`, [id])
    expect((await row(id)).previous_starts_at).toBeNull()
    expect(await kinds()).toEqual([])
    await clear()
  })

  it('the reminder is due again for the new time', async () => {
    await setCalendar(`reminder_enabled = TRUE, reminder_hours = 24, reschedule_mode = 'off'`)
    const id = await appointment(20, 30)
    expect(await kinds()).toEqual(['reminder'])
    await moveADay(id)
    expect((await row(id)).reminder_at).toBeNull()
    // 'off': nothing about the move itself.
    expect(await kinds()).toEqual([])
    await setCalendar(`reminder_enabled = FALSE`)
    await clear()
  })

  it('moved twice before anyone was told: "before" is the time the customer knows', async () => {
    await setCalendar(`reschedule_mode = 'ask'`)
    const id = await appointment(48, 2)
    const original = (await row(id)).starts_at
    await moveADay(id)
    await moveADay(id)
    expect((await row(id)).previous_starts_at).toEqual(original)
    // Put back where it was: nothing to tell any more.
    await asUser(
      w.db,
      U.bob,
      `UPDATE calendar_events
       SET starts_at = starts_at - INTERVAL '2 days', ends_at = ends_at - INTERVAL '2 days'
       WHERE id = $1`,
      [id],
    )
    expect((await row(id)).previous_starts_at).toBeNull()
    await clear()
  })

  it('"Perguntar antes": told once when the person chooses to, whatever the mode', async () => {
    await setCalendar(`reschedule_mode = 'ask'`)
    const id = await appointment(48, 2)
    const one = (eventId: string) =>
      sql<Claim>(w.db, 'SELECT * FROM claim_calendar_reschedule($1)', [eventId])
    // Not moved: nothing to tell.
    expect(await one(id)).toEqual([])
    await moveADay(id)
    expect((await one(id)).map((c) => c.notification)).toEqual(['reschedule'])
    expect(await one(id)).toEqual([])
    expect(await kinds()).toEqual([])
    await clear()
  })

  it('only the server claims notices', async () => {
    const id = await appointment(48, 2)
    await moveADay(id)
    expect(await errorCode(asUser(w.db, U.bob, 'SELECT * FROM claim_calendar_reschedule($1)', [id]))).toBe(
      '42501',
    )
    await clear()
  })

  it('free times start every 5 to 240 minutes, or with each slot', async () => {
    await asUser(w.db, U.alice, `UPDATE calendars SET start_step_minutes = 60 WHERE id = $1`, [cal])
    expect(await sql(w.db, 'SELECT start_step_minutes FROM calendars WHERE id = $1', [cal])).toEqual([
      { start_step_minutes: 60 },
    ])
    expect(await errorCode(setCalendar(`start_step_minutes = 3`))).toBe('23514')
    await setCalendar(`start_step_minutes = NULL`)
  })

  it('agendas that confirmed bookings start on "auto"; a re-run keeps later choices', async () => {
    const fresh = await buildWorld()
    const confirming = await newCalendar(fresh, 'Confirma')
    const quiet = await newCalendar(fresh, 'Quieta')
    await sql(fresh.db, `UPDATE calendars SET confirm_enabled = TRUE WHERE id = $1`, [confirming])
    // As before 089: drop what it added to calendars, then run it.
    await sql(fresh.db, `ALTER TABLE calendars DROP COLUMN reschedule_mode`)
    await applyMigration(fresh.db, M089)
    const modes = () =>
      sql<{ name: string; reschedule_mode: string }>(
        fresh.db,
        'SELECT name, reschedule_mode FROM calendars ORDER BY name',
      )
    expect(await modes()).toEqual([
      { name: 'Confirma', reschedule_mode: 'auto' },
      { name: 'Quieta', reschedule_mode: 'ask' },
    ])
    await sql(fresh.db, `UPDATE calendars SET reschedule_mode = 'off' WHERE id = $1`, [confirming])
    await applyMigration(fresh.db, M089)
    expect((await modes())[0].reschedule_mode).toBe('off')
    void quiet
  }, 60_000)
})

describe('089 — the days a rule falls on', () => {
  let w: World
  beforeAll(async () => {
    w = await buildWorld()
  })
  const days = async (freq: string, interval: number, weekdays: number[] | null, start: string, from: string, to: string) =>
    (
      await sql<{ d: string }>(
        w.db,
        `SELECT d::text AS d FROM calendar_series_dates($1, $2, $3::smallint[], $4::date, $5::date, $6::date) AS d`,
        [freq, interval, weekdays, start, from, to],
      )
    ).map((r) => r.d)

  it('weekly, on the chosen weekdays', async () => {
    // 2031-01-06 is a Monday.
    expect(await days('weekly', 1, [1, 3], '2031-01-06', '2031-01-06', '2031-01-19')).toEqual([
      '2031-01-06',
      '2031-01-08',
      '2031-01-13',
      '2031-01-15',
    ])
  })

  it('every 2 weeks, counted from the first week', async () => {
    expect(await days('weekly', 2, [2], '2031-01-07', '2031-01-01', '2031-02-10')).toEqual([
      '2031-01-07',
      '2031-01-21',
      '2031-02-04',
    ])
    // Asked from the middle: the same weeks.
    expect(await days('weekly', 2, [2], '2031-01-07', '2031-01-15', '2031-02-10')).toEqual([
      '2031-01-21',
      '2031-02-04',
    ])
  })

  it('monthly skips a month without that day', async () => {
    expect(await days('monthly', 1, null, '2031-01-31', '2031-01-01', '2031-06-30')).toEqual([
      '2031-01-31',
      '2031-03-31',
      '2031-05-31',
    ])
  })
})

describe('089 — repeating appointments', () => {
  let w: World
  let cal: string
  let ana: string
  /** A Monday three weeks from now ("YYYY-MM-DD"). */
  let monday: string
  beforeAll(async () => {
    w = await buildWorld()
    cal = await newCalendar(w, 'Pilates')
    ana = await contactId(w, 'Ana')
    const d = new Date()
    d.setUTCDate(d.getUTCDate() + 21)
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1)
    monday = d.toISOString().slice(0, 10)
  })

  type Created = { r_series: string | null; r_day: string; r_busy: boolean; r_event: string | null }
  const create = (user: string, patch: Record<string, unknown> = {}, dryRun = false) =>
    asUser<Created>(
      w.db,
      user,
      `SELECT r_series, r_day::text AS r_day, r_busy, r_event FROM calendar_series_create($1::jsonb, $2)`,
      [
        JSON.stringify({
          calendar_id: cal,
          contact_id: ana,
          title: '73C',
          freq: 'weekly',
          weekdays: [1, 3],
          start_date: monday,
          start_time: '06:00',
          duration_minutes: 50,
          max_count: 6,
          ...patch,
        }),
        dryRun,
      ],
    )
  const events = (seriesId: string) =>
    sql<{ id: string; local: string; status: string; reschedule_notice_at: Date | null; previous_starts_at: Date | null }>(
      w.db,
      `SELECT id, to_char(starts_at AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI') AS local,
              status, reschedule_notice_at, previous_starts_at
       FROM calendar_events WHERE series_id = $1 ORDER BY starts_at`,
      [seriesId],
    )
  const apply = (user: string, eventId: string, scope: string, action: string, patch: object = {}) =>
    asUser<{ r_changed: number; r_busy: string[]; r_notice: string | null }>(
      w.db,
      user,
      `SELECT r_changed, r_busy::text[] AS r_busy, r_notice FROM calendar_series_apply($1, $2, $3, $4::jsonb)`,
      [eventId, scope, action, JSON.stringify(patch)],
    )
  const wednesday = () => {
    const d = new Date(`${monday}T12:00:00Z`)
    d.setUTCDate(d.getUTCDate() + 2)
    return d.toISOString().slice(0, 10)
  }

  let series: string

  it('a dry run says which days are taken and books nothing', async () => {
    // Someone already has the first Wednesday at 06:20.
    await sql(
      w.db,
      `INSERT INTO calendar_events (account_id, calendar_id, starts_at, ends_at)
       VALUES ($1, $2, ($3::date + TIME '06:20') AT TIME ZONE 'America/Sao_Paulo',
                        ($3::date + TIME '06:40') AT TIME ZONE 'America/Sao_Paulo')`,
      [w.A, cal, wednesday()],
    )
    const rows = await create(U.bob, {}, true)
    expect(rows).toHaveLength(6)
    expect(rows.filter((r) => r.r_busy).map((r) => r.r_day)).toEqual([wednesday()])
    expect(rows.every((r) => r.r_series === null && r.r_event === null)).toBe(true)
    expect(await sql(w.db, 'SELECT id FROM calendar_series')).toEqual([])
  })

  it('creates the free days, skips the taken one, and counts it', async () => {
    const rows = await create(U.bob)
    series = rows[0].r_series!
    expect(rows.filter((r) => r.r_event).length).toBe(5)
    const got = await events(series)
    expect(got.map((e) => e.local)).toEqual(
      rows.filter((r) => !r.r_busy).map((r) => `${r.r_day} 06:00`),
    )
    expect(
      await sql(w.db, 'SELECT generated_count, title, start_time::text FROM calendar_series WHERE id = $1', [series]),
    ).toEqual([{ generated_count: 6, title: '73C', start_time: '06:00:00' }])
  })

  it('viewers and other CRMs cannot create one', async () => {
    expect(await errorCode(create(U.carol))).toBe('42501')
    expect(await errorCode(create(U.dave))).toBe('P0002')
    expect(await asUser(w.db, U.dave, 'SELECT id FROM calendar_series')).toEqual([])
  })

  it('only the first occurrence is confirmed', async () => {
    await sql(w.db, `UPDATE calendars SET confirm_enabled = TRUE WHERE id = $1`, [cal])
    const claimed = await sql<Claim>(w.db, 'SELECT * FROM claim_calendar_notifications(50, NULL)')
    const first = (await events(series))[0]
    expect(claimed.map((c) => [c.event_id, c.notification])).toEqual([[first.id, 'confirmation']])
    await sql(w.db, `UPDATE calendars SET confirm_enabled = FALSE WHERE id = $1`, [cal])
  })

  it('"este e os próximos": later ones move, earlier stay, the customer hears once', async () => {
    const before = await events(series)
    const pivot = before[2]
    // A block where the last one would land.
    const last = before[before.length - 1].local.slice(0, 10)
    await sql(
      w.db,
      `INSERT INTO calendar_events (account_id, calendar_id, kind, starts_at, ends_at)
       VALUES ($1, $2, 'block', ($3::date + TIME '07:00') AT TIME ZONE 'America/Sao_Paulo',
                                ($3::date + TIME '07:30') AT TIME ZONE 'America/Sao_Paulo')`,
      [w.A, cal, last],
    )
    const [res] = await apply(U.bob, pivot.id, 'following', 'update', { delta_minutes: 60 })
    expect(res.r_busy).toEqual([last])
    expect(res.r_changed).toBe(before.length - 3)
    expect(res.r_notice).toBe(pivot.id)
    const after = await events(series)
    expect(after.map((e) => e.local.slice(11))).toEqual(['06:00', '06:00', '07:00', '07:00', '06:00'])
    // Only the first moved one is left to tell.
    expect(after.filter((e) => e.previous_starts_at && !e.reschedule_notice_at).map((e) => e.id)).toEqual([
      pivot.id,
    ])
    expect(
      await sql(w.db, 'SELECT start_time::text, title FROM calendar_series WHERE id = $1', [series]),
    ).toEqual([{ start_time: '07:00:00', title: '73C' }])
  })

  it('"todos" changes the title of every one still ahead', async () => {
    const [first] = await events(series)
    await apply(U.bob, first.id, 'all', 'update', { title: '74A' })
    expect(
      await sql(w.db, `SELECT DISTINCT title FROM calendar_events WHERE series_id = $1`, [series]),
    ).toEqual([{ title: '74A' }])
  })

  it('cancelling "este e os próximos" stops the series', async () => {
    const all = await events(series)
    await apply(U.bob, all[3].id, 'following', 'cancel')
    expect((await events(series)).map((e) => e.status)).toEqual([
      'scheduled',
      'scheduled',
      'scheduled',
      'cancelled',
      'cancelled',
    ])
    expect(
      (await sql<{ ended_at: Date | null }>(w.db, 'SELECT ended_at FROM calendar_series WHERE id = $1', [series]))[0]
        .ended_at,
    ).not.toBeNull()
  })

  it('a one-off appointment is not a series; viewers cannot change one', async () => {
    const [one] = await sql<{ id: string }>(
      w.db,
      `SELECT id FROM calendar_events WHERE series_id IS NULL AND kind = 'appointment' LIMIT 1`,
    )
    expect(await errorCode(apply(U.bob, one.id, 'all', 'cancel'))).toBe('P0002')
    const [first] = await events(series)
    expect(await errorCode(apply(U.carol, first.id, 'all', 'cancel'))).toBe('42501')
  })

  it('the scheduler keeps a never-ending series 12 weeks ahead', async () => {
    const rows = await create(U.bob, { weekdays: [5], start_time: '18:00', max_count: null, title: 'Fixo' })
    const id = rows[0].r_series!
    const count = async () =>
      (await sql<{ n: number }>(w.db, 'SELECT count(*)::int AS n FROM calendar_events WHERE series_id = $1', [id]))[0].n
    const created = await count()
    expect(created).toBeGreaterThanOrEqual(12)
    // As if it had been created a month ago: the last four weeks are not there yet.
    await sql(
      w.db,
      `DELETE FROM calendar_events WHERE series_id = $1
         AND starts_at > (SELECT MAX(starts_at) FROM calendar_events WHERE series_id = $1) - INTERVAL '27 days'`,
      [id],
    )
    await sql(
      w.db,
      `UPDATE calendar_series SET generated_until = generated_until - 28, generated_count = generated_count - 4 WHERE id = $1`,
      [id],
    )
    expect(await count()).toBe(created - 4)
    const [{ n }] = await sql<{ n: number }>(w.db, 'SELECT calendar_series_extend() AS n')
    expect(n).toBe(4)
    expect(await count()).toBe(created)
    // Nothing more to do now.
    expect((await sql<{ n: number }>(w.db, 'SELECT calendar_series_extend() AS n'))[0].n).toBe(0)
    expect(await errorCode(asUser(w.db, U.bob, 'SELECT calendar_series_extend()'))).toBe('42501')
  })
})
