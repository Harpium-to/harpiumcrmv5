import { describe, expect, it } from 'vitest';

import type { AgendaCalendar, AgendaEvent } from '@/types';

import { printRows } from './agenda-print';
import { clashOf, defaultStart, gridRange, moveConflict, writeOf } from './agenda-view';
import { dayItems } from './day-list';
import { splitContactEvents } from './contact-appointments';
import { cleanSearchTerm, contactLine } from './contact-picker';
import { spotsText } from './public-booking';
import { eventLabel, eventTime, placeEvents, placeSpots, type GridColumn } from './time-grid';

const SP = 'America/Sao_Paulo';
const MONDAY = '2030-01-07';

const calendar: AgendaCalendar = {
  id: 'c1',
  account_id: 'a',
  name: 'Dr. João',
  color: '#3b82f6',
  slot_minutes: 30,
  timezone: SP,
  is_active: true,
  confirm_enabled: false,
  confirm_text: null,
  confirm_template: null,
  confirm_template_language: null,
  reminder_enabled: false,
  reminder_hours: 24,
  reminder_text: null,
  reminder_template: null,
  reminder_template_language: null,
  public_enabled: false,
  public_auto_confirm: true,
  public_token: 'p'.repeat(64),
  feed_enabled: false,
  feed_token: 'f'.repeat(64),
  created_at: '',
};

const WEEK = [
  { weekday: 1, starts: '08:00:00', ends: '12:00:00' },
  { weekday: 1, starts: '14:00:00', ends: '18:00:00' },
];

const column: GridColumn = {
  key: MONDAY,
  calendars: [calendar],
  dayKey: MONDAY,
  zone: SP,
  hours: WEEK,
  title: 'seg, 7 jan',
  isToday: false,
};

const rita: AgendaCalendar = { ...calendar, id: 'c2', name: 'Dra. Rita', color: '#e11d48' };

/** A week's day with both professionals in one column. */
const both: GridColumn = { ...column, calendars: [calendar, rita] };

/** The tests below were written for 56px an hour. */
const PX = 56;

const event = (start: string, end: string, extra: Partial<AgendaEvent> = {}): AgendaEvent => ({
  id: `${start}-${end}`,
  calendar_id: 'c1',
  kind: 'appointment',
  contact_id: null,
  title: null,
  notes: null,
  // São Paulo wall-clock times, to keep the cases readable.
  starts_at: new Date(`${start}:00-03:00`).toISOString(),
  ends_at: new Date(`${end}:00-03:00`).toISOString(),
  status: 'scheduled',
  source: 'team',
  notify: true,
  confirmation_at: null,
  confirmation_error: null,
  reminder_at: null,
  reminder_error: null,
  created_at: '',
  ...extra,
});

describe('placeEvents', () => {
  const range: [number, number] = [8 * 60, 18 * 60];

  it('puts an event where its time is, an hour being 56px', () => {
    const [placed] = placeEvents(column, [event(`${MONDAY}T09:00`, `${MONDAY}T10:00`)], range, PX);
    expect(placed.top).toBe(56);
    expect(placed.height).toBe(56);
  });

  it('is taller at a bigger zoom', () => {
    const [placed] = placeEvents(column, [event(`${MONDAY}T09:00`, `${MONDAY}T09:30`)], range, 80);
    expect(placed.top).toBe(80);
    expect(placed.height).toBe(40);
  });

  it('puts two professionals at the same time side by side', () => {
    const placed = placeEvents(
      both,
      [
        event(`${MONDAY}T09:00`, `${MONDAY}T10:00`),
        event(`${MONDAY}T09:30`, `${MONDAY}T10:00`, { calendar_id: 'c2' }),
        event(`${MONDAY}T11:00`, `${MONDAY}T11:30`, { calendar_id: 'c2' }),
      ],
      range,
      PX,
    );
    expect(placed.map((p) => [p.lane, p.lanes])).toEqual([
      [0, 2],
      [1, 2],
      [0, 1],
    ]);
  });

  it('keeps a very short event tall enough to click', () => {
    const [placed] = placeEvents(column, [event(`${MONDAY}T09:00`, `${MONDAY}T09:05`)], range, PX);
    expect(placed.height).toBe(22);
  });

  it('cuts a block that runs for days to the part inside this day', () => {
    const block = event('2030-01-05T00:00', '2030-01-12T00:00', { kind: 'block' });
    const [placed] = placeEvents(column, [block], range, PX);
    expect(placed.top).toBe(0);
    expect(placed.height).toBe(10 * 56);
  });

  it('leaves out other days and other agendas', () => {
    expect(
      placeEvents(
        column,
        [
          event('2030-01-08T09:00', '2030-01-08T10:00'),
          event(`${MONDAY}T09:00`, `${MONDAY}T10:00`, { calendar_id: 'c2' }),
          event(`${MONDAY}T06:00`, `${MONDAY}T07:00`), // before the grid starts
        ],
        range,
        PX,
      ),
    ).toEqual([]);
  });
});

describe('eventTime / eventLabel', () => {
  it('shows the clock on the agenda’s zone', () => {
    expect(eventTime(event(`${MONDAY}T09:00`, `${MONDAY}T09:30`), column)).toBe('09:00 – 09:30');
  });

  it('says "Dia inteiro" when the event covers the whole day', () => {
    expect(eventTime(event('2030-01-05T00:00', '2030-01-12T00:00'), column)).toBe('Dia inteiro');
    expect(eventTime(event(`${MONDAY}T00:00`, '2030-01-08T00:00'), column)).toBe('Dia inteiro');
  });

  it('names an appointment by contact, then phone, then title', () => {
    const base = event(`${MONDAY}T09:00`, `${MONDAY}T09:30`, { title: 'Retorno' });
    expect(eventLabel({ ...base, contact: { id: 'k', name: 'Ana', phone: '55119' } })).toBe('Ana');
    expect(eventLabel({ ...base, contact: { id: 'k', name: null, phone: '55119' } })).toBe('55119');
    expect(eventLabel(base)).toBe('Retorno');
    expect(eventLabel({ ...base, title: null })).toBe('Sem contato');
  });

  it('names a block by its reason', () => {
    const block = event(`${MONDAY}T12:00`, `${MONDAY}T14:00`, { kind: 'block' });
    expect(eventLabel(block)).toBe('Bloqueado');
    expect(eventLabel({ ...block, title: 'Férias' })).toBe('Férias');
  });
});

describe('gridRange', () => {
  it('is the opening hours when everything fits inside them', () => {
    expect(gridRange([column], [event(`${MONDAY}T09:00`, `${MONDAY}T09:30`)])).toEqual([480, 1080]);
  });

  it('stretches to show an encaixe outside them', () => {
    expect(
      gridRange(
        [column],
        [event(`${MONDAY}T06:30`, `${MONDAY}T07:00`), event(`${MONDAY}T19:00`, `${MONDAY}T19:30`)],
      ),
    ).toEqual([360, 1200]);
  });

  it('a column of several professionals stretches for any of them', () => {
    expect(gridRange([both], [event(`${MONDAY}T19:00`, `${MONDAY}T20:00`, { calendar_id: 'c2' })])).toEqual([
      480, 1200,
    ]);
    expect(gridRange([column], [event(`${MONDAY}T19:00`, `${MONDAY}T20:00`, { calendar_id: 'c2' })])).toEqual([
      480, 1080,
    ]);
  });

  it('is not stretched by a block or by another day', () => {
    expect(
      gridRange(
        [column],
        [
          event('2030-01-05T00:00', '2030-01-12T00:00', { kind: 'block' }),
          event('2030-01-08T21:00', '2030-01-08T22:00'),
        ],
      ),
    ).toEqual([480, 1080]);
  });
});

describe('defaultStart', () => {
  const at = (time: string) => new Date(`${MONDAY}T${time}:00-03:00`);

  it('today: the next slot from now', () => {
    expect(defaultStart(calendar, WEEK, MONDAY, at('09:10')).toISOString()).toBe(
      at('09:30').toISOString(),
    );
    // Exactly on a boundary still moves on: that slot has already begun.
    expect(defaultStart(calendar, WEEK, MONDAY, at('09:30')).toISOString()).toBe(
      at('10:00').toISOString(),
    );
  });

  it('another day: when the agenda opens', () => {
    expect(defaultStart(calendar, WEEK, '2030-01-14', at('09:10')).toISOString()).toBe(
      new Date('2030-01-14T08:00:00-03:00').toISOString(),
    );
  });

  it('a 50-minute agenda whose times start on the hour', () => {
    const fifty = { ...calendar, slot_minutes: 50, start_step_minutes: 60 };
    expect(defaultStart(fifty, WEEK, MONDAY, at('09:10')).toISOString()).toBe(at('10:00').toISOString());
  });

  it('a day the agenda is closed: 08:00', () => {
    expect(defaultStart(calendar, WEEK, '2030-01-08', at('09:10')).toISOString()).toBe(
      new Date('2030-01-08T08:00:00-03:00').toISOString(),
    );
  });
});

describe('contact search', () => {
  it('drops what would rewrite the filter', () => {
    expect(cleanSearchTerm('  ana,phone.eq.(1)%  ')).toBe('ana phone.eq. 1');
    expect(cleanSearchTerm('Ana   Souza')).toBe('Ana Souza');
  });

  it('shows a contact as name and phone', () => {
    expect(contactLine({ id: 'k', name: 'Ana', phone: '55119' })).toBe('Ana · 55119');
    expect(contactLine({ id: 'k', name: null, phone: '55119' })).toBe('55119');
    expect(contactLine({ id: 'k', name: ' ', phone: null })).toBe('Contato sem nome');
  });
});

describe('splitContactEvents', () => {
  const now = new Date(`${MONDAY}T12:00:00-03:00`);

  it('lists what is coming soonest first, and the recent past newest first', () => {
    const events = [
      event('2030-01-20T09:00', '2030-01-20T09:30'),
      event('2030-01-08T09:00', '2030-01-08T09:30'),
      event('2030-01-02T09:00', '2030-01-02T09:30', { status: 'done' }),
      event('2030-01-05T09:00', '2030-01-05T09:30', { status: 'no_show' }),
    ];
    const { upcoming, past } = splitContactEvents(events, now);
    expect(upcoming.map((e) => e.starts_at.slice(0, 10))).toEqual(['2030-01-08', '2030-01-20']);
    expect(past.map((e) => e.starts_at.slice(0, 10))).toEqual(['2030-01-05', '2030-01-02']);
  });

  it('one that is happening right now is still coming', () => {
    const { upcoming } = splitContactEvents([event(`${MONDAY}T11:45`, `${MONDAY}T12:15`)], now);
    expect(upcoming).toHaveLength(1);
  });

  it('a cancelled future one is history, and history keeps only the last three', () => {
    const { upcoming, past } = splitContactEvents(
      [
        event('2030-01-20T09:00', '2030-01-20T09:30', { status: 'cancelled' }),
        event('2030-01-01T09:00', '2030-01-01T09:30'),
        event('2030-01-02T09:00', '2030-01-02T09:30'),
        event('2030-01-03T09:00', '2030-01-03T09:30'),
      ],
      now,
    );
    expect(upcoming).toEqual([]);
    expect(past.map((e) => e.starts_at.slice(0, 10))).toEqual([
      '2030-01-20',
      '2030-01-03',
      '2030-01-02',
    ]);
  });
});

describe('spots on the grid and the public link (092)', () => {
  const trio = { ...calendar, capacity: 3 };
  const column = { calendars: [trio], zone: SP, dayKey: MONDAY };
  const range: [number, number] = [8 * 60, 18 * 60];
  const PX = 60;
  const one = (id: string, from: string, to: string, extra: Partial<AgendaEvent> = {}) =>
    event(`${MONDAY}T${from}`, `${MONDAY}T${to}`, { id, ...extra });

  it('a lane per spot: one student of three takes a third', () => {
    const placed = placeEvents(column, [one('a', '09:00', '10:00'), one('b', '09:00', '10:00')], range, PX);
    expect(placed.map((p) => [p.lane, p.lanes])).toEqual([
      [0, 3],
      [1, 3],
    ]);
    // A one-spot agenda: still the whole width for one.
    expect(placeEvents({ ...column, calendars: [calendar] }, [one('a', '09:00', '10:00')], range, PX)[0].lanes).toBe(1);
  });

  it('"2 de 3", then "lotado"; cancelled ones free their spot', () => {
    const two = [one('a', '09:00', '10:00'), one('b', '09:00', '10:00')];
    expect(placeSpots(column, two, range, PX)).toEqual([
      { key: 'spot-540', top: 60, used: 2, capacity: 3, full: false },
    ]);
    const three = [...two, one('c', '09:30', '10:00')];
    expect(placeSpots(column, three, range, PX)[0]).toMatchObject({ used: 3, full: true });
    const cancelled = [...two, one('c', '09:30', '10:00', { status: 'cancelled' })];
    expect(placeSpots(column, cancelled, range, PX)[0]).toMatchObject({ used: 2, full: false });
    // No badge on a one-spot agenda, or a column that mixes agendas.
    expect(placeSpots({ ...column, calendars: [calendar] }, two, range, PX)).toEqual([]);
    expect(placeSpots({ ...column, calendars: [trio, { ...trio, id: 'c2' }] }, two, range, PX)).toEqual([]);
  });

  it('the public link says how many places are left', () => {
    expect(spotsText(undefined)).toBeNull();
    expect(spotsText(2)).toBe('2 vagas');
    expect(spotsText(1)).toBe('última vaga');
  });
});

describe('moving by dragging', () => {
  const ana = event(`${MONDAY}T09:00`, `${MONDAY}T09:30`, { id: 'ana', contact_id: 'k1', title: '73C' });
  const bia = event(`${MONDAY}T10:00`, `${MONDAY}T10:30`, { id: 'bia' });
  const at = (time: string) => new Date(`${MONDAY}T${time}:00-03:00`);

  it('lands on a free time', () => {
    expect(clashOf([ana, bia], ana, { calendarId: 'c1', start: at('09:30'), end: at('10:00') })).toBeNull();
  });

  it('says what is in the way', () => {
    expect(clashOf([ana, bia], ana, { calendarId: 'c1', start: at('09:45'), end: at('10:15') })?.id).toBe('bia');
  });

  it('another professional, or a cancelled one, is not in the way', () => {
    expect(clashOf([ana, bia], ana, { calendarId: 'c2', start: at('10:00'), end: at('10:30') })).toBeNull();
    const cancelled = { ...bia, status: 'cancelled' as const };
    expect(clashOf([ana, cancelled], ana, { calendarId: 'c1', start: at('10:00'), end: at('10:30') })).toBeNull();
  });

  it('on an agenda with several spots, fits beside others until they run out (092)', () => {
    const caio = event(`${MONDAY}T10:00`, `${MONDAY}T10:30`, { id: 'caio', contact_id: 'k3' });
    const move = { calendarId: 'c1', start: at('10:00'), end: at('10:30') };
    // One spot: Bia is in the way, as before.
    expect(moveConflict([ana, bia], ana, move)).toEqual({ reason: 'full', clash: bia });
    // Two spots: Ana fits beside Bia…
    expect(moveConflict([ana, bia], ana, move, 2)).toBeNull();
    // …but not beside Bia and Caio.
    expect(moveConflict([ana, bia, caio], ana, move, 2)).toEqual({ reason: 'no_spot' });
    expect(moveConflict([ana, bia, caio], ana, move, 3)).toBeNull();
  });

  it('several spots: a block or the same client is still in the way (092)', () => {
    const block = event(`${MONDAY}T10:00`, `${MONDAY}T11:00`, { id: 'blk', kind: 'block' });
    const move = { calendarId: 'c1', start: at('10:00'), end: at('10:30') };
    expect(moveConflict([ana, block], ana, move, 3)).toEqual({ reason: 'full', clash: block });
    const anaAgain = event(`${MONDAY}T10:00`, `${MONDAY}T10:30`, { id: 'ana2', contact_id: 'k1' });
    expect(moveConflict([ana, anaAgain], ana, move, 3)).toEqual({ reason: 'same_contact' });
    // A block only goes on an empty time.
    expect(moveConflict([block, bia], block, { calendarId: 'c1', start: at('09:00'), end: at('10:15') }, 3)).toEqual({
      reason: 'full',
      clash: bia,
    });
  });

  it('writes back everything else as it was', () => {
    expect(writeOf(ana, { starts_at: 'x', ends_at: 'y' })).toEqual({
      calendar_id: 'c1',
      kind: 'appointment',
      contact_id: 'k1',
      title: '73C',
      notes: null,
      starts_at: 'x',
      ends_at: 'y',
      status: 'scheduled',
      notify: true,
    });
  });
});

describe('the day as a list, and on paper', () => {
  const ana = event(`${MONDAY}T09:00`, `${MONDAY}T09:50`, {
    id: 'ana',
    contact: { id: 'k', name: 'Ana Lúcia', phone: null },
    title: '73C',
  });
  const rui = event(`${MONDAY}T09:00`, `${MONDAY}T09:30`, {
    id: 'rui',
    calendar_id: 'c2',
    contact: { id: 'r', name: 'Rui', phone: null },
  });
  const late = event(`${MONDAY}T08:15`, `${MONDAY}T08:45`, { id: 'late', calendar_id: 'c2', title: 'Avaliação' });

  it('lists everyone by time, the professionals in screen order at the same time', () => {
    expect(dayItems([calendar, rita], [rui, ana, late], MONDAY).map((i) => i.event.id)).toEqual([
      'late',
      'ana',
      'rui',
    ]);
    expect(dayItems([calendar], [rui, ana], MONDAY).map((i) => i.event.id)).toEqual(['ana']);
  });

  it('prints a row every half hour, name and title where it starts', () => {
    const rows = printRows([calendar, rita], { c1: WEEK, c2: WEEK }, [ana, rui, late], MONDAY);
    expect(rows[0].minute).toBe(8 * 60);
    expect(rows[rows.length - 1].minute).toBe(17 * 60 + 30);
    const at = (minute: number) => rows.find((r) => r.minute === minute)!;
    expect(at(8 * 60).cells.map((c) => c.starts)).toEqual([[], ['08:15 Avaliação']]);
    expect(at(9 * 60).cells.map((c) => c.starts)).toEqual([['Ana Lúcia · 73C'], ['Rui']]);
    // Ana's 50 minutes go on into the next row.
    expect(at(9 * 60 + 30).cells.map((c) => c.continues)).toEqual([true, false]);
  });

  it('prints nothing for a day nobody attends and nothing is booked', () => {
    expect(printRows([calendar], { c1: WEEK }, [], '2030-01-08')).toEqual([]);
  });
});
