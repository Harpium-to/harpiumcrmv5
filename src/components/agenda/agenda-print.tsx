'use client';

import { dayRanges, type HoursRow } from '@/lib/agenda/slots';
import { addDays, formatClock, formatDayLong, minutesOfDay, weekdayOf, zonedToUtc } from '@/lib/agenda/time';
import type { AgendaCalendar, AgendaEvent } from '@/types';

import { eventLabel, eventSubtitle } from './time-grid';

/** One row of the printed day: who is booked, per professional. */
export interface PrintRow {
  minute: number;
  /** Per agenda, in column order: what starts in this row, and whether one goes on from above. */
  cells: { starts: string[]; continues: boolean }[];
}

/**
 * The studio's paper sheet: one column per professional, one row every
 * `step` minutes, the client's name and the title ("Ana · 73C") where
 * the appointment starts. Rows cover the opening hours of the agendas
 * shown and anything booked outside them. Cancelled ones and blocks
 * are left out; a block still marks its rows as taken.
 */
export function printRows(
  calendars: AgendaCalendar[],
  hoursByCalendar: Record<string, HoursRow[]>,
  events: AgendaEvent[],
  dayKey: string,
  step = 30,
): PrintRow[] {
  let from = Infinity;
  let until = -Infinity;
  const weekday = weekdayOf(dayKey);
  for (const calendar of calendars) {
    for (const [start, end] of dayRanges(hoursByCalendar[calendar.id] ?? [], weekday)) {
      from = Math.min(from, start);
      until = Math.max(until, end);
    }
  }
  const mine = calendars.map((calendar) => {
    const dayStart = zonedToUtc(dayKey, 0, calendar.timezone).getTime();
    const dayEnd = zonedToUtc(addDays(dayKey, 1), 0, calendar.timezone).getTime();
    return events
      .filter(
        (e) =>
          e.calendar_id === calendar.id &&
          e.status !== 'cancelled' &&
          new Date(e.starts_at).getTime() < dayEnd &&
          new Date(e.ends_at).getTime() > dayStart,
      )
      .map((e) => {
        const start = Math.max(0, (new Date(e.starts_at).getTime() - dayStart) / 60000);
        const end = Math.min(24 * 60, (new Date(e.ends_at).getTime() - dayStart) / 60000);
        return { event: e, start, end };
      });
  });
  for (const list of mine) {
    for (const { event, start, end } of list) {
      if (event.kind === 'block') continue;
      from = Math.min(from, start);
      until = Math.max(until, end);
    }
  }
  if (!Number.isFinite(from)) return [];
  from = Math.floor(from / step) * step;
  until = Math.ceil(until / step) * step;

  const rows: PrintRow[] = [];
  for (let minute = from; minute < until; minute += step) {
    rows.push({
      minute,
      cells: mine.map((list) => {
        const starts = list
          .filter(({ event, start }) => event.kind === 'appointment' && start >= minute && start < minute + step)
          .sort((a, b) => a.start - b.start)
          .map(({ event, start }) => {
            const subtitle = eventSubtitle(event);
            const off = start % step !== 0 ? `${formatClock(start)} ` : '';
            return `${off}${eventLabel(event)}${subtitle ? ` · ${subtitle}` : ''}`;
          });
        const continues = list.some(({ start, end }) => start < minute && end > minute);
        return { starts, continues };
      }),
    });
  }
  return rows;
}

interface AgendaPrintProps {
  calendars: AgendaCalendar[];
  hoursByCalendar: Record<string, HoursRow[]>;
  events: AgendaEvent[];
  dayKey: string;
  /** A row every this many minutes. */
  step?: number;
  /** When the sheet was made, for the corner of the page. */
  now: Date;
}

/**
 * Only on paper ("Imprimir o dia"): the screen hides it, and the print
 * stylesheet hides everything else. A4 landscape (globals.css).
 */
export function AgendaPrint({ calendars, hoursByCalendar, events, dayKey, step = 30, now }: AgendaPrintProps) {
  const rows = printRows(calendars, hoursByCalendar, events, dayKey, step);
  const zone = calendars[0]?.timezone ?? 'America/Sao_Paulo';
  return (
    <div className="agenda-print hidden text-[10pt] leading-tight text-black print:block">
      <div className="mb-2 flex items-baseline justify-between">
        <h1 className="text-[13pt] font-semibold first-letter:uppercase">{formatDayLong(dayKey)}</h1>
        <span className="text-[8pt] text-neutral-500">
          Impresso às {formatClock(minutesOfDay(now, zone))}
        </span>
      </div>
      {rows.length === 0 ? (
        <p>Nada marcado e nenhum horário de atendimento neste dia.</p>
      ) : (
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr>
              <th className="w-[3.2rem] border border-neutral-400 px-1 py-1 text-left font-semibold">Hora</th>
              {calendars.map((calendar) => (
                <th key={calendar.id} className="border border-neutral-400 px-1.5 py-1 text-left font-semibold">
                  {calendar.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.minute} className="break-inside-avoid">
                <td className="border border-neutral-400 px-1 py-1 align-top tabular-nums">
                  {formatClock(row.minute)}
                </td>
                {row.cells.map((cell, index) => (
                  <td
                    key={calendars[index].id}
                    className="border border-neutral-400 px-1.5 py-1 align-top"
                    style={cell.continues && cell.starts.length === 0 ? { background: '#f1f1ef' } : undefined}
                  >
                    {cell.starts.join(' / ')}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
