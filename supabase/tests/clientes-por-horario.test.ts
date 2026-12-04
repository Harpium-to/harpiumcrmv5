// ============================================================
// Migration 092 — more than one client at the same time on an agenda.
//
// The spots fill up to the agenda's capacity and then the time is
// "ocupado" (23P01, as before); people who are never there together do
// not fill each other's spot; a block takes every spot; the same client
// twice at once is refused; repeating appointments count the same way.
// ============================================================

import { beforeAll, describe, expect, it } from 'vitest'

import { applyMigration, asUser, errorCode, sql } from './harness'
import { buildWorld, U, type World } from './world'

const M092 = '092_clientes_por_horario.sql'

describe('092 — clientes por horário', () => {
  let w: World
  const people: Record<string, string> = {}

  const newCalendar = async (name: string, capacity?: number) => {
    const [{ id }] = await asUser<{ id: string }>(
      w.db,
      U.alice,
      `INSERT INTO calendars (account_id, name, created_by) VALUES ($1, $2, auth.uid()) RETURNING id`,
      [w.A, name],
    )
    if (capacity) await asUser(w.db, U.alice, 'UPDATE calendars SET capacity = $2 WHERE id = $1', [id, capacity])
    return id
  }

  const book = (
    calendar: string,
    start: string,
    end: string,
    extra: { contact?: string | null; kind?: string } = {},
  ) =>
    asUser<{ id: string }>(
      w.db,
      U.bob,
      `INSERT INTO calendar_events (account_id, calendar_id, starts_at, ends_at, contact_id, kind, created_by)
       VALUES ($1, $2, $3::timestamptz, $4::timestamptz, $5, $6, auth.uid()) RETURNING id`,
      [w.A, calendar, start, end, extra.contact ?? null, extra.kind ?? 'appointment'],
    )

  /** The database's message, to tell "lotado" from "the same client". */
  const failure = async (p: Promise<unknown>) => {
    try {
      await p
      return null
    } catch (e) {
      const err = e as { code?: string; message?: string; detail?: string }
      return { code: err.code, message: err.message, detail: err.detail }
    }
  }

  beforeAll(async () => {
    w = await buildWorld()
    await sql(
      w.db,
      `INSERT INTO contacts (user_id, account_id, phone, name) VALUES
         ($1, $2, '5511900000011', 'Bia'),
         ($1, $2, '5511900000012', 'Caio'),
         ($1, $2, '5511900000013', 'Dani')`,
      [U.alice, w.A],
    )
    for (const r of await sql<{ id: string; name: string }>(
      w.db,
      `SELECT id, name FROM contacts WHERE account_id = $1`,
      [w.A],
    )) {
      people[r.name] = r.id
    }
  })

  it('a new agenda takes one at a time, as before', async () => {
    const cal = await newCalendar('Dr. João')
    expect(
      (await sql<{ capacity: number }>(w.db, 'SELECT capacity FROM calendars WHERE id = $1', [cal]))[0].capacity,
    ).toBe(1)
    await book(cal, '2030-01-07T13:00Z', '2030-01-07T14:00Z', { contact: people.Ana })
    expect(await errorCode(book(cal, '2030-01-07T13:30Z', '2030-01-07T14:30Z', { contact: people.Bia }))).toBe(
      '23P01',
    )
    // Back to back still fits.
    await book(cal, '2030-01-07T14:00Z', '2030-01-07T15:00Z', { contact: people.Bia })
  })

  it('keeps between 1 and 10 spots, set only by admins', async () => {
    const cal = await newCalendar('Sala')
    const set = (n: number) => sql(w.db, 'UPDATE calendars SET capacity = $2 WHERE id = $1', [cal, n])
    expect(await errorCode(set(0))).toBe('23514')
    expect(await errorCode(set(11))).toBe('23514')
    for (const u of [U.bob, U.carol, U.dave]) {
      await asUser(w.db, u, 'UPDATE calendars SET capacity = 5 WHERE id = $1', [cal])
    }
    expect(
      (await sql<{ capacity: number }>(w.db, 'SELECT capacity FROM calendars WHERE id = $1', [cal]))[0].capacity,
    ).toBe(1)
  })

  it('fills up to the capacity, then the time is taken', async () => {
    const cal = await newCalendar('Personal', 3)
    for (const name of ['Ana', 'Bia', 'Caio']) {
      await book(cal, '2030-01-08T13:00Z', '2030-01-08T14:00Z', { contact: people[name] })
    }
    const full = await failure(book(cal, '2030-01-08T13:00Z', '2030-01-08T14:00Z', { contact: people.Dani }))
    expect(full).toMatchObject({ code: '23P01', message: 'Esse horário já está lotado', detail: 'no_spot' })
    // A cancelled one frees its spot.
    await asUser(
      w.db,
      U.bob,
      `UPDATE calendar_events SET status = 'cancelled' WHERE calendar_id = $1 AND contact_id = $2`,
      [cal, people.Caio],
    )
    await book(cal, '2030-01-08T13:00Z', '2030-01-08T14:00Z', { contact: people.Dani })
  })

  it('counts who is there at the same time, not who touches the hour', async () => {
    const cal = await newCalendar('Dupla', 2)
    await book(cal, '2030-01-09T13:00Z', '2030-01-09T13:30Z', { contact: people.Ana })
    await book(cal, '2030-01-09T13:30Z', '2030-01-09T14:00Z', { contact: people.Bia })
    // Never more than one of them at once: the hour still has a spot.
    await book(cal, '2030-01-09T13:00Z', '2030-01-09T14:00Z', { contact: people.Caio })
    // 13:15 has Ana and Caio: full.
    expect(await errorCode(book(cal, '2030-01-09T13:15Z', '2030-01-09T13:45Z', { contact: people.Dani }))).toBe(
      '23P01',
    )
  })

  it('refuses the same client twice at the same time', async () => {
    const cal = await newCalendar('Turma', 4)
    await book(cal, '2030-01-10T13:00Z', '2030-01-10T14:00Z', { contact: people.Ana })
    const twice = await failure(book(cal, '2030-01-10T13:30Z', '2030-01-10T14:30Z', { contact: people.Ana }))
    expect(twice).toMatchObject({
      code: '23P01',
      message: 'Esse cliente já está marcado nesse horário',
      detail: 'same_contact',
    })
    // Without a contact (a title only), nothing to compare.
    await book(cal, '2030-01-10T13:00Z', '2030-01-10T14:00Z')
    await book(cal, '2030-01-10T13:00Z', '2030-01-10T14:00Z')
  })

  it('a block takes every spot, and only goes on an empty time', async () => {
    const cal = await newCalendar('Estúdio', 3)
    await book(cal, '2030-01-11T13:00Z', '2030-01-11T14:00Z', { contact: people.Ana })
    expect(await errorCode(book(cal, '2030-01-11T13:30Z', '2030-01-11T15:00Z', { kind: 'block' }))).toBe('23P01')
    await book(cal, '2030-01-11T15:00Z', '2030-01-11T16:00Z', { kind: 'block' })
    expect(await errorCode(book(cal, '2030-01-11T15:30Z', '2030-01-11T16:30Z', { contact: people.Bia }))).toBe(
      '23P01',
    )
  })

  it('moves count the others, not the one moving', async () => {
    const cal = await newCalendar('Box', 2)
    const [{ id: ana }] = await book(cal, '2030-01-14T13:00Z', '2030-01-14T14:00Z', { contact: people.Ana })
    await book(cal, '2030-01-14T13:00Z', '2030-01-14T14:00Z', { contact: people.Bia })
    const [{ id: caio }] = await book(cal, '2030-01-14T16:00Z', '2030-01-14T17:00Z', { contact: people.Caio })
    // Stretching itself is fine…
    await asUser(w.db, U.bob, `UPDATE calendar_events SET ends_at = '2030-01-14T14:30Z' WHERE id = $1`, [ana])
    // …moving a third person into the full hour is not.
    expect(
      await errorCode(
        asUser(
          w.db,
          U.bob,
          `UPDATE calendar_events SET starts_at = '2030-01-14T13:00Z', ends_at = '2030-01-14T14:00Z' WHERE id = $1`,
          [caio],
        ),
      ),
    ).toBe('23P01')
  })

  it('fewer spots later keep what was booked; new bookings follow the new number', async () => {
    const cal = await newCalendar('Aula', 3)
    await book(cal, '2030-01-15T13:00Z', '2030-01-15T14:00Z', { contact: people.Ana })
    const [{ id: bia }] = await book(cal, '2030-01-15T13:00Z', '2030-01-15T14:00Z', { contact: people.Bia })
    await asUser(w.db, U.alice, 'UPDATE calendars SET capacity = 1 WHERE id = $1', [cal])
    // Confirming or writing a note is not a new booking.
    await asUser(w.db, U.bob, `UPDATE calendar_events SET status = 'confirmed', notes = 'ok' WHERE id = $1`, [bia])
    expect(await errorCode(book(cal, '2030-01-15T13:00Z', '2030-01-15T14:00Z', { contact: people.Caio }))).toBe(
      '23P01',
    )
  })

  it('another CRM cannot ask about this agenda', async () => {
    const cal = await newCalendar('Privada', 2)
    expect(
      await errorCode(
        asUser(
          w.db,
          U.dave,
          `SELECT public.calendar_slot_conflict($1, '2030-01-16T13:00Z', '2030-01-16T14:00Z')`,
          [cal],
        ),
      ),
    ).toBe('42501')
    expect(
      await asUser<{ c: string | null }>(
        w.db,
        U.bob,
        `SELECT public.calendar_slot_conflict($1, '2030-01-16T13:00Z', '2030-01-16T14:00Z') AS c`,
        [cal],
      ),
    ).toEqual([{ c: null }])
  })

  it('repeating appointments count the spots too', async () => {
    const cal = await newCalendar('Pilates em grupo', 2)
    const d = new Date()
    d.setUTCDate(d.getUTCDate() + 21)
    while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1)
    const monday = d.toISOString().slice(0, 10)
    // 06:00 in São Paulo, the agenda's default clock.
    const at = (day: string) => `${day}T09:00Z`
    const next = new Date(`${monday}T00:00Z`)
    next.setUTCDate(next.getUTCDate() + 7)
    const nextMonday = next.toISOString().slice(0, 10)
    // The first Monday is full, the second has one spot left.
    await book(cal, at(monday), `${monday}T09:50Z`, { contact: people.Ana })
    await book(cal, at(monday), `${monday}T09:50Z`, { contact: people.Bia })
    await book(cal, at(nextMonday), `${nextMonday}T09:50Z`, { contact: people.Ana })

    const rows = await asUser<{ r_day: string; r_busy: boolean }>(
      w.db,
      U.bob,
      `SELECT r_day::text AS r_day, r_busy FROM calendar_series_create($1::jsonb, TRUE)`,
      [
        JSON.stringify({
          calendar_id: cal,
          contact_id: people.Caio,
          freq: 'weekly',
          weekdays: [1],
          start_date: monday,
          start_time: '06:00',
          duration_minutes: 50,
          max_count: 3,
        }),
      ],
    )
    expect(rows).toEqual([
      { r_day: monday, r_busy: true },
      { r_day: nextMonday, r_busy: false },
      { r_day: expect.any(String), r_busy: false },
    ])
  })

  it('applying it twice changes nothing', async () => {
    const cal = await newCalendar('De novo', 2)
    await book(cal, '2030-01-17T13:00Z', '2030-01-17T14:00Z', { contact: people.Ana })
    await applyMigration(w.db, M092)
    expect(
      (await sql<{ capacity: number }>(w.db, 'SELECT capacity FROM calendars WHERE id = $1', [cal]))[0].capacity,
    ).toBe(2)
    expect(
      await sql(
        w.db,
        `SELECT 1 FROM pg_constraint WHERE conname = 'calendar_events_no_overlap'`,
      ),
    ).toEqual([])
    await book(cal, '2030-01-17T13:00Z', '2030-01-17T14:00Z', { contact: people.Bia })
    expect(await errorCode(book(cal, '2030-01-17T13:00Z', '2030-01-17T14:00Z', { contact: people.Caio }))).toBe(
      '23P01',
    )
  }, 60_000)
})
