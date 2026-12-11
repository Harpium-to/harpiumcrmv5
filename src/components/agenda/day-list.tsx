'use client';

import { Ban, Check, Hourglass, Repeat } from 'lucide-react';

import { EVENT_STATUS_LABEL } from '@/lib/agenda/status';
import { addDays, zonedToUtc } from '@/lib/agenda/time';
import { cn } from '@/lib/utils';
import { ItemContextMenu, type ContextAction } from '@/components/ui/context-menu';
import type { AgendaCalendar, AgendaEvent } from '@/types';

import { CalendarAvatar } from './calendar-avatar';
import { eventLabel, eventSubtitle, eventTime } from './time-grid';

interface DayListProps {
  /** The agendas on screen, in the order they are shown. */
  calendars: AgendaCalendar[];
  events: AgendaEvent[];
  dayKey: string;
  now: Date;
  onOpenEvent: (event: AgendaEvent) => void;
  /** What a right-click on an appointment offers. */
  eventActions?: (event: AgendaEvent) => ContextAction[];
}

/** What is on a day, every professional together, in order of time. */
export function dayItems(calendars: AgendaCalendar[], events: AgendaEvent[], dayKey: string) {
  const byId = new Map(calendars.map((c) => [c.id, c]));
  return events
    .filter((event) => {
      const calendar = byId.get(event.calendar_id);
      if (!calendar) return false;
      const dayStart = zonedToUtc(dayKey, 0, calendar.timezone).getTime();
      const dayEnd = zonedToUtc(addDays(dayKey, 1), 0, calendar.timezone).getTime();
      return new Date(event.starts_at).getTime() < dayEnd && new Date(event.ends_at).getTime() > dayStart;
    })
    .sort(
      (a, b) =>
        new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime() ||
        calendars.findIndex((c) => c.id === a.calendar_id) - calendars.findIndex((c) => c.id === b.calendar_id),
    )
    .map((event) => ({ event, calendar: byId.get(event.calendar_id)! }));
}

/** The day as a list: time, professional, who, what — easy to read on a phone. */
export function DayList({ calendars, events, dayKey, now, onOpenEvent, eventActions }: DayListProps) {
  const items = dayItems(calendars, events, dayKey);
  if (items.length === 0) {
    return (
      <div className="surface rounded-3xl px-6 py-12 text-center text-sm text-muted-foreground">
        Nada marcado neste dia.
      </div>
    );
  }
  return (
    <ul className="surface divide-y divide-foreground/10 overflow-hidden rounded-3xl">
      {items.map(({ event, calendar }) => {
        const block = event.kind === 'block';
        const past = new Date(event.ends_at) < now;
        const subtitle = eventSubtitle(event);
        return (
          <li key={event.id}>
            <ItemContextMenu actions={eventActions?.(event) ?? []}>
            <button
              type="button"
              onClick={() => onOpenEvent(event)}
              className={cn(
                'flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-foreground/[0.04]',
                (past || event.status === 'cancelled') && 'opacity-60',
              )}
            >
              <span className="w-[6.5rem] shrink-0 text-sm tabular-nums text-muted-foreground">
                {eventTime(event, { zone: calendar.timezone, dayKey })}
              </span>
              <CalendarAvatar calendar={calendar} size="md" />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'flex items-center gap-1.5 truncate text-sm font-medium',
                    block && 'text-muted-foreground',
                    (event.status === 'cancelled' || event.status === 'no_show') && 'line-through',
                  )}
                >
                  {block ? <Ban className="size-3.5 shrink-0" /> : null}
                  {event.status === 'pending' ? <Hourglass className="size-3.5 shrink-0 text-amber-500" /> : null}
                  {event.status === 'confirmed' || event.status === 'done' ? (
                    <Check className="size-3.5 shrink-0 text-emerald-500" />
                  ) : null}
                  {event.series_id ? <Repeat className="size-3.5 shrink-0 text-muted-foreground" /> : null}
                  <span className="truncate">{eventLabel(event)}</span>
                  {subtitle ? <span className="truncate font-normal text-muted-foreground">· {subtitle}</span> : null}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {calendar.name}
                  {block ? '' : ` · ${EVENT_STATUS_LABEL[event.status]}`}
                </span>
              </span>
            </button>
            </ItemContextMenu>
          </li>
        );
      })}
    </ul>
  );
}
