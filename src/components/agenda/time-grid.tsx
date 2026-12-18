'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Check, Hourglass, Repeat } from 'lucide-react';

import {
  assignLanes,
  canDrag,
  cardLines,
  columnRem,
  COLUMN_REM,
  DEFAULT_HOUR_PX,
  dragSnap,
  snapMinute,
  spotBadges,
  spotLanes,
  startStep,
} from '@/lib/agenda/layout';
import { dayRanges, type HoursRow } from '@/lib/agenda/slots';
import { EVENT_STATUS_LABEL } from '@/lib/agenda/status';
import { ItemContextMenu, type ContextAction } from '@/components/ui/context-menu';
import {
  addDays,
  formatClock,
  formatTime,
  minutesOfDay,
  weekdayOf,
  zonedToUtc,
} from '@/lib/agenda/time';
import { cn } from '@/lib/utils';
import type { AgendaCalendar, AgendaEvent, GoogleBusyBlock } from '@/types';

import { CalendarAvatar } from './calendar-avatar';

/** An event shorter than this is still tall enough to read and click. */
const MIN_EVENT_PX = 22;
/** How far the pointer travels before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 4;
/** On a touch screen a drag starts with a long press, so a swipe still scrolls. */
const LONG_PRESS_MS = 350;

export interface GridColumn {
  key: string;
  /**
   * The agendas whose events this column shows: one professional (the
   * team's day, or one agenda's week) or several (a week of the whole
   * team, side by side). A click books in the first one that is free.
   */
  calendars: AgendaCalendar[];
  /** The agenda-local day this column shows. */
  dayKey: string;
  /** The clock the column is read on (its first agenda's). */
  zone: string;
  /** Opening hours: the agenda's, or all of the column's agendas' together. */
  hours: HoursRow[];
  title: string;
  subtitle?: string;
  /** A dot of this colour beside the title: whose column it is. */
  color?: string;
  /**
   * The team's day: whose column it is, shown with their picture (091)
   * or initials, in place of the dot.
   */
  person?: Pick<AgendaCalendar, 'name' | 'color' | 'avatar_url'>;
  isToday: boolean;
}

/** Where a dragged appointment was dropped. */
export interface EventMove {
  calendarId: string;
  start: Date;
  end: Date;
}

interface TimeGridProps {
  columns: GridColumn[];
  events: AgendaEvent[];
  /** Every agenda by id: an event takes its own agenda's colour. */
  calendarsById: Record<string, AgendaCalendar>;
  /** Minutes since midnight the grid starts and ends at, in whole hours. */
  range: [number, number];
  now: Date;
  /** How tall an hour is (the zoom). */
  hourPx?: number;
  /** Viewers see the agenda but cannot click a slot to book it. */
  canBook: boolean;
  onPickSlot: (column: GridColumn, minute: number) => void;
  /** Dragged across empty time: book exactly that stretch. */
  onPickRange?: (column: GridColumn, startMinute: number, endMinute: number) => void;
  onOpenEvent: (event: AgendaEvent) => void;
  /** What a right-click on an event offers (empty: no menu). */
  eventActions?: (event: AgendaEvent) => ContextAction[];
  /** Dragged to another time, day or professional, or stretched. */
  onMoveEvent?: (event: AgendaEvent, move: EventMove) => void;
  /**
   * The column's title was clicked: on the team's day, that
   * professional's week; on the week, that day on its own.
   */
  onOpenColumn?: (column: GridColumn) => void;
  /** What is busy in the professional's Google Agenda (071): shown, not opened. */
  googleBusy?: GoogleBusyBlock[];
  /** The grid scrolls inside this height, with the names and the hours fixed. */
  maxHeight?: string;
}

/** Who or what an event is about, in one line. */
export function eventLabel(event: AgendaEvent): string {
  if (event.kind === 'block') return event.title?.trim() || 'Bloqueado';
  return (
    event.contact?.name?.trim() ||
    event.contact?.phone ||
    event.title?.trim() ||
    'Sem contato'
  );
}

/** The title, when it says something the label does not already. */
export function eventSubtitle(event: AgendaEvent): string {
  if (event.kind === 'block') return '';
  const title = event.title?.trim() ?? '';
  return title && title !== eventLabel(event) ? title : '';
}

/**
 * "09:00 – 09:30", or "Dia inteiro" for an event that covers the whole
 * of the column's day — the clock times of a week of férias say
 * nothing useful on a Wednesday in the middle of it.
 */
export function eventTime(
  event: Pick<AgendaEvent, 'starts_at' | 'ends_at'>,
  column: Pick<GridColumn, 'zone' | 'dayKey'>,
): string {
  const zone = column.zone;
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  const dayStart = zonedToUtc(column.dayKey, 0, zone);
  const dayEnd = zonedToUtc(addDays(column.dayKey, 1), 0, zone);
  if (start <= dayStart && end >= dayEnd) return 'Dia inteiro';
  return `${formatTime(start, zone)} – ${formatTime(end, zone)}`;
}

/**
 * The spots of a column (092): those of its agenda when it shows one,
 * 1 when it mixes several (a week of the whole team), where the lanes
 * just follow what overlaps.
 */
export function columnCapacity(column: Pick<GridColumn, 'calendars'>): number {
  return column.calendars.length === 1 ? Math.max(1, column.calendars[0].capacity ?? 1) : 1;
}

export interface Placed {
  event: AgendaEvent;
  top: number;
  height: number;
  /** Side by side with what it overlaps: its lane, of how many. */
  lane: number;
  lanes: number;
}

/**
 * Where a column's events sit, in pixels from the top of the grid.
 * An event that runs past the column's day (a week of férias) is cut
 * to the part that falls inside it. Events at the same time (a week
 * of several professionals) share the width.
 */
export function placeEvents(
  column: Pick<GridColumn, 'calendars' | 'zone' | 'dayKey'>,
  events: AgendaEvent[],
  range: [number, number],
  hourPx: number = DEFAULT_HOUR_PX,
): Placed[] {
  const perMinute = hourPx / 60;
  const ids = new Set(column.calendars.map((c) => c.id));
  const dayStart = zonedToUtc(column.dayKey, 0, column.zone).getTime();
  const dayEnd = zonedToUtc(addDays(column.dayKey, 1), 0, column.zone).getTime();
  const [from, until] = range;

  const inside: { event: AgendaEvent; start: number; end: number; full: boolean }[] = [];
  for (const event of events) {
    if (!ids.has(event.calendar_id)) continue;
    const start = new Date(event.starts_at).getTime();
    const end = new Date(event.ends_at).getTime();
    if (end <= dayStart || start >= dayEnd) continue;
    const startMinute = Math.max(from, (Math.max(start, dayStart) - dayStart) / 60000);
    const endMinute = Math.min(until, (Math.min(end, dayEnd) - dayStart) / 60000);
    if (endMinute <= startMinute) continue;
    // A card is never shorter than MIN_EVENT_PX, so it takes that much
    // room when deciding what sits beside what.
    inside.push({
      event,
      start: startMinute,
      end: Math.max(endMinute, startMinute + MIN_EVENT_PX / perMinute),
      full: event.kind === 'block',
    });
  }

  // An agenda with several spots keeps a lane per spot (092): one
  // student of three takes a third, the free spots show as free space.
  return assignLanes(inside, spotLanes(columnCapacity(column))).map(({ item, lane, lanes }) => {
    const realEnd = Math.min(
      until,
      (Math.min(new Date(item.event.ends_at).getTime(), dayEnd) - dayStart) / 60000,
    );
    return {
      event: item.event,
      top: (item.start - from) * perMinute,
      height: Math.max((realEnd - item.start) * perMinute, MIN_EVENT_PX),
      lane,
      lanes,
    };
  });
}

/**
 * "2 de 3" / "lotado" over each busy stretch of an agenda with several
 * spots (092), in pixels from the top of the grid. None for a one-spot
 * agenda or a column that mixes agendas.
 */
export function placeSpots(
  column: Pick<GridColumn, 'calendars' | 'zone' | 'dayKey'>,
  events: AgendaEvent[],
  range: [number, number],
  hourPx: number = DEFAULT_HOUR_PX,
): { key: string; top: number; used: number; capacity: number; full: boolean }[] {
  const capacity = columnCapacity(column);
  if (capacity <= 1) return [];
  const perMinute = hourPx / 60;
  const calendarId = column.calendars[0].id;
  const dayStart = zonedToUtc(column.dayKey, 0, column.zone).getTime();
  const dayEnd = zonedToUtc(addDays(column.dayKey, 1), 0, column.zone).getTime();
  const [from, until] = range;
  const items: { start: number; end: number; full: boolean }[] = [];
  for (const event of events) {
    // What holds a spot: the database's count (092) leaves out only the cancelled.
    if (event.calendar_id !== calendarId || event.status === 'cancelled') continue;
    const start = new Date(event.starts_at).getTime();
    const end = new Date(event.ends_at).getTime();
    if (end <= dayStart || start >= dayEnd) continue;
    const startMinute = Math.max(from, (Math.max(start, dayStart) - dayStart) / 60000);
    const endMinute = Math.min(until, (Math.min(end, dayEnd) - dayStart) / 60000);
    if (endMinute <= startMinute) continue;
    items.push({ start: startMinute, end: endMinute, full: event.kind === 'block' });
  }
  return spotBadges(items, capacity).map((badge) => ({
    key: `spot-${badge.start}`,
    top: (badge.start - from) * perMinute,
    used: badge.used,
    capacity,
    full: badge.full,
  }));
}

/**
 * Where a column's Google busy times sit — the same cut to the column's
 * day as placeEvents, for blocks that only show.
 */
export function placeBusy(
  column: Pick<GridColumn, 'calendars' | 'zone' | 'dayKey'>,
  blocks: GoogleBusyBlock[],
  range: [number, number],
  hourPx: number = DEFAULT_HOUR_PX,
): { key: string; top: number; height: number; allDay: boolean }[] {
  const perMinute = hourPx / 60;
  const ids = new Set(column.calendars.map((c) => c.id));
  const dayStart = zonedToUtc(column.dayKey, 0, column.zone).getTime();
  const dayEnd = zonedToUtc(addDays(column.dayKey, 1), 0, column.zone).getTime();
  const [from, until] = range;
  const placed: { key: string; top: number; height: number; allDay: boolean }[] = [];
  for (const block of blocks) {
    if (!ids.has(block.calendar_id)) continue;
    const start = new Date(block.starts_at).getTime();
    const end = new Date(block.ends_at).getTime();
    if (end <= dayStart || start >= dayEnd) continue;
    const startMinute = Math.max(from, (Math.max(start, dayStart) - dayStart) / 60000);
    const endMinute = Math.min(until, (Math.min(end, dayEnd) - dayStart) / 60000);
    if (endMinute <= startMinute) continue;
    placed.push({
      key: `${block.calendar_id}-${block.starts_at}-${block.ends_at}`,
      top: (startMinute - from) * perMinute,
      height: Math.max((endMinute - startMinute) * perMinute, MIN_EVENT_PX),
      allDay: block.all_day,
    });
  }
  return placed;
}

/** The parts of [from, until] none of the column's agendas attends on a weekday. */
function closedStretches(
  hours: HoursRow[],
  weekday: number,
  [from, until]: [number, number],
): [number, number][] {
  const closed: [number, number][] = [];
  let cursor = from;
  for (const [start, end] of dayRanges(hours, weekday)) {
    if (start > cursor) closed.push([cursor, Math.min(start, until)]);
    cursor = Math.max(cursor, end);
  }
  if (cursor < until) closed.push([cursor, until]);
  return closed.filter(([a, b]) => b > a);
}

/** What is being dragged right now, in grid minutes, for the outline drawn under the pointer. */
type Drag =
  | { mode: 'create'; columnKey: string; from: number; to: number }
  | { mode: 'move' | 'resize'; event: AgendaEvent; columnKey: string; from: number; to: number };

/** A press that may turn into a drag. */
interface Gesture {
  kind: 'create' | 'move' | 'resize';
  column: GridColumn;
  event?: AgendaEvent;
  /** Where in the event the pointer took hold (move), in minutes from its start. */
  offset: number;
  /** The minute pressed (create) or the event's own minutes (move, resize). */
  anchor: number;
  duration: number;
  x: number;
  y: number;
  touch: boolean;
  active: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * The agenda's grid: time down the side, one column per day (a week)
 * or per professional (the team's day). It draws, reports clicks and
 * drags — what a column is, and what a drop does, is the caller's
 * business.
 */
export function TimeGrid({
  columns,
  events,
  calendarsById,
  range,
  now,
  hourPx = DEFAULT_HOUR_PX,
  canBook,
  onPickSlot,
  onPickRange,
  onOpenEvent,
  eventActions,
  onMoveEvent,
  onOpenColumn,
  googleBusy = [],
  maxHeight = 'calc(100vh - 15rem)',
}: TimeGridProps) {
  const [from, until] = range;
  const perMinute = hourPx / 60;
  const hourMarks: number[] = [];
  for (let m = from; m < until; m += 60) hourMarks.push(m);
  const bodyHeight = (until - from) * perMinute;

  const scroller = useRef<HTMLDivElement>(null);
  const columnEls = useRef(new Map<string, HTMLDivElement>());
  const gesture = useRef<Gesture | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const suppressClickUntil = useRef(0);
  const [drag, setDragState] = useState<Drag | null>(null);
  const setDrag = (next: Drag | null) => {
    dragRef.current = next;
    setDragState(next);
  };

  // Open on the first appointment on screen (an hour mark at or before
  // it), so the day starts where the work starts; scrolling up shows
  // the earlier hours. With no appointment: on "now" when today is on
  // screen, otherwise at the top. Blocks (férias, almoço) do not count.
  const todayVisible = columns.some((c) => c.isToday);
  const firstZone = columns[0]?.zone;
  const dayKeys = columns.map((c) => c.dayKey).join(',');
  const firstAppointment = useMemo(() => {
    const appointments = events.filter((e) => e.kind !== 'block' && e.status !== 'cancelled');
    let first: number | null = null;
    for (const column of columns) {
      for (const placed of placeEvents(column, appointments, range, hourPx)) {
        const minute = from + placed.top / perMinute;
        if (first === null || minute < first) first = minute;
      }
    }
    return first;
  }, [columns, events, range, hourPx, from, perMinute]);
  // Moved to the first appointment once per set of days: events that
  // arrive after the grid (still loading) may still move it there, but
  // a later re-read never pulls the view away from where you are.
  const placedFor = useRef<string | null>(null);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (placedFor.current === dayKeys) return;
    if (firstAppointment !== null) {
      const hourMark = Math.floor(firstAppointment / 60) * 60;
      el.scrollTop = Math.max(0, (hourMark - from) * perMinute);
      placedFor.current = dayKeys;
      return;
    }
    const nowMinute = todayVisible && firstZone ? minutesOfDay(new Date(), firstZone) : null;
    el.scrollTop =
      nowMinute !== null && nowMinute > from && nowMinute < until
        ? Math.max(0, (nowMinute - from - 60) * perMinute)
        : 0;
    // Only when the days on screen change or their first appointment
    // appears, not on every re-read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayKeys, firstAppointment]);

  // ---- Dragging ----

  const minuteAt = (clientY: number, column: GridColumn) => {
    const el = columnEls.current.get(column.key);
    if (!el) return from;
    return from + (clientY - el.getBoundingClientRect().top) / perMinute;
  };

  const columnAt = (clientX: number): GridColumn => {
    let best = gesture.current?.column ?? columns[0];
    let bestDistance = Infinity;
    for (const column of columns) {
      const rect = columnEls.current.get(column.key)?.getBoundingClientRect();
      if (!rect) continue;
      if (clientX >= rect.left && clientX < rect.right) return column;
      const distance = Math.min(Math.abs(clientX - rect.left), Math.abs(clientX - rect.right));
      if (distance < bestDistance) {
        bestDistance = distance;
        best = column;
      }
    }
    return best;
  };

  const clampStart = (start: number, duration: number) =>
    Math.max(from, Math.min(start, until - duration));

  function follow(clientX: number, clientY: number) {
    const g = gesture.current;
    if (!g) return;
    const snap = dragSnap(startStep(g.column.calendars[0]));
    if (g.kind === 'create') {
      const at = minuteAt(clientY, g.column);
      const a = Math.floor(g.anchor / snap) * snap;
      const b = snapMinute(at, snap);
      const start = Math.max(from, Math.min(a, b));
      const end = Math.min(until, Math.max(a + snap, b));
      setDrag({ mode: 'create', columnKey: g.column.key, from: start, to: Math.max(end, start + snap) });
    } else if (g.kind === 'move' && g.event) {
      // In the team's day a column is a professional: dropping there
      // hands the appointment over. Elsewhere only the day and time move.
      const target = columnAt(clientX);
      const start = clampStart(snapMinute(minuteAt(clientY, target) - g.offset, snap), g.duration);
      setDrag({ mode: 'move', event: g.event, columnKey: target.key, from: start, to: start + g.duration });
    } else if (g.kind === 'resize' && g.event) {
      const end = Math.min(until, Math.max(g.anchor + snap, snapMinute(minuteAt(clientY, g.column), snap)));
      setDrag({ mode: 'resize', event: g.event, columnKey: g.column.key, from: g.anchor, to: end });
    }
  }

  function finish() {
    const g = gesture.current;
    const done = dragRef.current;
    gesture.current = null;
    setDrag(null);
    if (!g || !g.active || !done) return;
    suppressClickUntil.current = Date.now() + 400;
    const target = columns.find((c) => c.key === done.columnKey) ?? g.column;
    if (done.mode === 'create') {
      onPickRange?.(target, done.from, done.to);
      return;
    }
    const event = done.event;
    if (!onMoveEvent) return;
    const start = zonedToUtc(target.dayKey, done.from, target.zone);
    const end = zonedToUtc(target.dayKey, done.to, target.zone);
    const calendarId = target.calendars.some((c) => c.id === event.calendar_id)
      ? event.calendar_id
      : target.calendars[0].id;
    if (
      start.getTime() === new Date(event.starts_at).getTime() &&
      end.getTime() === new Date(event.ends_at).getTime() &&
      calendarId === event.calendar_id
    ) {
      return;
    }
    onMoveEvent(event, { calendarId, start, end });
  }

  useEffect(() => {
    function onMove(e: PointerEvent) {
      const g = gesture.current;
      if (!g) return;
      const moved = Math.hypot(e.clientX - g.x, e.clientY - g.y);
      if (!g.active) {
        if (g.touch) {
          // Moved before the long press: it is a scroll, not a drag.
          if (moved > 8) cancel();
          return;
        }
        if (moved < DRAG_THRESHOLD_PX) return;
        g.active = true;
      }
      follow(e.clientX, e.clientY);
    }
    function onUp() {
      if (gesture.current?.timer) clearTimeout(gesture.current.timer);
      finish();
    }
    function cancel() {
      if (gesture.current?.timer) clearTimeout(gesture.current.timer);
      gesture.current = null;
      setDrag(null);
    }
    // While a touch drag is on, the page must not scroll under it.
    function onTouchMove(e: TouchEvent) {
      if (gesture.current?.active) e.preventDefault();
    }
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('touchmove', onTouchMove);
    };
  });

  function press(e: React.PointerEvent, next: Omit<Gesture, 'x' | 'y' | 'touch' | 'active' | 'timer'>) {
    const touch = e.pointerType === 'touch';
    const g: Gesture = { ...next, x: e.clientX, y: e.clientY, touch, active: false, timer: null };
    if (touch) {
      g.timer = setTimeout(() => {
        if (gesture.current !== g) return;
        g.active = true;
        navigator.vibrate?.(15);
        follow(g.x, g.y);
      }, LONG_PRESS_MS);
    }
    gesture.current = g;
  }

  const ghost = drag;

  // A column with several spots side by side is wider (092); the others
  // share what is left. The header and the body use the same weights.
  const widthOf = (column: GridColumn) => columnRem(columnCapacity(column));
  const growOf = (column: GridColumn) => ({ flex: `${widthOf(column) / COLUMN_REM} 1 0%` });
  const gridRem = 3.5 + columns.reduce((sum, column) => sum + widthOf(column), 0);

  return (
    <div className="surface overflow-hidden rounded-3xl">
      <div ref={scroller} className="overflow-auto overscroll-contain" style={{ maxHeight }}>
        <div style={{ minWidth: `${gridRem}rem` }}>
          {/* ---- Column headers: fixed while the hours scroll ---- */}
          <div className="sticky top-0 z-30 flex border-b border-foreground/10 bg-card">
            <div className="sticky left-0 z-10 w-14 shrink-0 bg-card" />
            {columns.map((column) => {
              const heading = column.person ? (
                <div className="flex min-w-0 items-center justify-center gap-2">
                  <CalendarAvatar calendar={column.person} size="md" />
                  <div className="min-w-0 text-left">
                    <p
                      className={cn(
                        'truncate text-sm font-medium',
                        column.isToday ? 'text-primary' : 'text-foreground',
                      )}
                    >
                      {column.title}
                    </p>
                    {column.subtitle ? (
                      <p className="truncate text-xs text-muted-foreground">{column.subtitle}</p>
                    ) : null}
                  </div>
                </div>
              ) : (
                <>
                  <p
                    className={cn(
                      'flex items-center justify-center gap-1.5 truncate text-sm font-medium',
                      column.isToday ? 'text-primary' : 'text-foreground',
                    )}
                  >
                    {column.color ? (
                      <span
                        aria-hidden
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: column.color }}
                      />
                    ) : null}
                    <span className="truncate">{column.title}</span>
                  </p>
                  {column.subtitle ? (
                    <p className="truncate text-xs text-muted-foreground">{column.subtitle}</p>
                  ) : null}
                </>
              );
              return (
                <div
                  key={column.key}
                  className="min-w-0 border-l border-foreground/10 text-center"
                  style={growOf(column)}
                >
                  {onOpenColumn ? (
                    <button
                      type="button"
                      onClick={() => onOpenColumn(column)}
                      title={
                        column.person ? `Ver a semana de ${column.title}` : `Ver só ${column.title}`
                      }
                      className="w-full px-2 py-2.5 transition-colors hover:bg-foreground/[0.04]"
                    >
                      {heading}
                    </button>
                  ) : (
                    <div className="px-2 py-2.5">{heading}</div>
                  )}
                </div>
              );
            })}
          </div>

          {/* ---- Body ---- */}
          <div className="flex">
            <div className="sticky left-0 z-20 w-14 shrink-0 bg-card" style={{ height: bodyHeight }}>
              {hourMarks.map((minute) => (
                <span
                  key={minute}
                  className="absolute right-2 -translate-y-1/2 text-[11px] tabular-nums text-muted-foreground first:translate-y-0.5"
                  style={{ top: (minute - from) * perMinute }}
                >
                  {formatClock(minute)}
                </span>
              ))}
            </div>

            {columns.map((column) => {
              const zone = column.zone;
              const step = startStep(column.calendars[0]);
              const nowMinute = column.isToday ? minutesOfDay(now, zone) : null;
              const placed = placeEvents(column, events, range, hourPx);
              const ghostHere = ghost && ghost.columnKey === column.key ? ghost : null;
              return (
                <div
                  key={column.key}
                  ref={(el) => {
                    if (el) columnEls.current.set(column.key, el);
                    else columnEls.current.delete(column.key);
                  }}
                  data-testid={`agenda-column-${column.key}`}
                  className={cn(
                    'relative min-w-0 border-l border-foreground/10 select-none',
                    canBook && 'cursor-pointer',
                  )}
                  style={{ height: bodyHeight, ...growOf(column) }}
                  onPointerDown={(e) => {
                    if (!canBook || !onPickRange || e.button !== 0) return;
                    press(e, {
                      kind: 'create',
                      column,
                      offset: 0,
                      anchor: minuteAt(e.clientY, column),
                      duration: 0,
                    });
                  }}
                  onClick={(e) => {
                    if (!canBook || Date.now() < suppressClickUntil.current) return;
                    const offset = minuteAt(e.clientY, column) - from;
                    const minute = from + Math.floor(offset / step) * step;
                    onPickSlot(column, Math.max(from, Math.min(minute, until - step)));
                  }}
                >
                  {/* Hour lines, and a fainter one at the half hour. */}
                  {hourMarks.map((minute) => (
                    <span key={minute}>
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 h-px bg-foreground/[0.08]"
                        style={{ top: (minute - from) * perMinute }}
                      />
                      {hourPx >= 64 ? (
                        <span
                          aria-hidden
                          className="pointer-events-none absolute inset-x-0 h-px bg-foreground/[0.035]"
                          style={{ top: (minute + 30 - from) * perMinute }}
                        />
                      ) : null}
                    </span>
                  ))}

                  {/* Outside opening hours: dimmed, still clickable (um encaixe). */}
                  {closedStretches(column.hours, weekdayOf(column.dayKey), range).map(
                    ([start, end]) => (
                      <span
                        key={start}
                        aria-hidden
                        className="agenda-closed pointer-events-none absolute inset-x-0"
                        style={{
                          top: (start - from) * perMinute,
                          height: (end - start) * perMinute,
                        }}
                      />
                    ),
                  )}

                  {/* Busy in Google Agenda (071): shown under the CRM's own
                      events, never opened — clicking there books, with a warning. */}
                  {placeBusy(column, googleBusy, range, hourPx).map(({ key, top, height, allDay }) => (
                    <span
                      key={key}
                      aria-label="Ocupado no Google Agenda"
                      className="agenda-block pointer-events-none absolute flex items-start overflow-hidden rounded-lg border border-dashed border-foreground/20 px-2 py-1 text-[11px] leading-tight text-muted-foreground"
                      style={{ top: top + 1, height: height - 2, left: 4, right: 4 }}
                    >
                      <span className="truncate">{allDay ? 'Ocupado o dia todo (Google)' : 'Ocupado (Google)'}</span>
                    </span>
                  ))}

                  {placed.map(({ event, top, height, lane, lanes }) => {
                    const block = event.kind === 'block';
                    const cancelled = event.status === 'cancelled';
                    const awaiting = event.status === 'pending';
                    const label = eventLabel(event);
                    const subtitle = eventSubtitle(event);
                    const time = eventTime(event, column);
                    const color = calendarsById[event.calendar_id]?.color ?? column.color ?? '#3b82f6';
                    const agendaName = calendarsById[event.calendar_id]?.name;
                    const lines = cardLines(height - 2);
                    const draggable = canBook && !!onMoveEvent && canDrag(event, zone);
                    const lifted = ghost && 'event' in ghost && ghost.event.id === event.id;
                    return (
                      <ItemContextMenu key={event.id} actions={eventActions?.(event) ?? []}>
                      <button
                        type="button"
                        title={[
                          time,
                          label,
                          subtitle,
                          column.calendars.length > 1 ? agendaName : '',
                          block ? '' : EVENT_STATUS_LABEL[event.status],
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          if (!draggable || e.button !== 0) return;
                          const start = minutesOfDay(new Date(event.starts_at), zone);
                          const end = start + (new Date(event.ends_at).getTime() - new Date(event.starts_at).getTime()) / 60000;
                          press(e, {
                            kind: 'move',
                            column,
                            event,
                            offset: minuteAt(e.clientY, column) - start,
                            anchor: start,
                            duration: end - start,
                          });
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (Date.now() < suppressClickUntil.current) return;
                          onOpenEvent(event);
                        }}
                        className={cn(
                          'absolute flex flex-col items-stretch justify-start overflow-hidden rounded-lg px-2 py-1 text-left text-xs leading-[14px] transition-[filter,opacity] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                          block ? 'agenda-block text-muted-foreground' : 'text-foreground',
                          draggable && 'cursor-grab active:cursor-grabbing',
                          event.status === 'done' && 'opacity-60',
                          // Held, not yet agreed: an outline instead of a solid fill.
                          awaiting && 'outline-dashed outline-1 -outline-offset-1 outline-current',
                          cancelled && 'opacity-45',
                          lifted && 'opacity-30',
                        )}
                        style={{
                          top: top + 1,
                          height: height - 2,
                          left: `calc(${(lane * 100) / lanes}% + 3px)`,
                          width: `calc(${100 / lanes}% - 6px)`,
                          ...(block
                            ? {}
                            : {
                                backgroundColor: `color-mix(in oklab, ${color} ${awaiting ? 10 : 22}%, var(--card))`,
                                boxShadow: `inset 3px 0 0 ${color}`,
                              }),
                        }}
                      >
                        <span
                          className={cn(
                            'flex min-w-0 items-center gap-1 font-semibold',
                            (cancelled || event.status === 'no_show') && 'line-through',
                          )}
                        >
                          {block ? <Ban className="size-3 shrink-0" /> : null}
                          {awaiting ? <Hourglass className="size-3 shrink-0" /> : null}
                          {event.status === 'confirmed' || event.status === 'done' ? (
                            <Check className="size-3 shrink-0" />
                          ) : null}
                          {event.series_id ? <Repeat className="size-3 shrink-0 opacity-70" /> : null}
                          <span className="truncate">
                            {label}
                            {lines === 1 && subtitle ? (
                              <span className="font-normal opacity-80"> · {subtitle}</span>
                            ) : null}
                          </span>
                        </span>
                        {lines >= 2 ? (
                          <span className="block truncate text-[11px] opacity-85">
                            {subtitle || time}
                          </span>
                        ) : null}
                        {lines >= 3 && subtitle ? (
                          <span className="block truncate text-[11px] opacity-70">{time}</span>
                        ) : null}
                        {draggable && height >= 30 ? (
                          // Pull the bottom edge to change how long it lasts.
                          <span
                            aria-hidden
                            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              if (e.button !== 0) return;
                              const start = minutesOfDay(new Date(event.starts_at), zone);
                              press(e, { kind: 'resize', column, event, offset: 0, anchor: start, duration: 0 });
                            }}
                          />
                        ) : null}
                      </button>
                      </ItemContextMenu>
                    );
                  })}

                  {/* Several spots (092): how many are taken at each busy
                      stretch, on its top line at the right. */}
                  {placeSpots(column, events, range, hourPx).map(({ key, top, used, capacity, full }) => (
                    <span
                      key={key}
                      className={cn(
                        'pointer-events-none absolute right-1 z-10 -translate-y-1/2 rounded-full border bg-card px-1.5 text-[10px] leading-[14px] font-medium whitespace-nowrap tabular-nums shadow-sm',
                        full
                          ? 'border-amber-400/50 text-amber-400'
                          : 'border-foreground/15 text-muted-foreground',
                      )}
                      // Never under the names at the very top of the grid.
                      style={{ top: Math.max(top, 8) }}
                    >
                      {full ? 'lotado' : `${used} de ${capacity}`}
                    </span>
                  ))}

                  {ghostHere ? (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute z-20 overflow-hidden rounded-lg border-2 border-dashed border-primary bg-primary-soft-2 px-2 py-1 text-[11px] leading-[14px] font-medium text-foreground shadow-lg"
                      style={{
                        top: (ghostHere.from - from) * perMinute + 1,
                        height: Math.max((ghostHere.to - ghostHere.from) * perMinute - 2, MIN_EVENT_PX),
                        left: 3,
                        right: 3,
                      }}
                    >
                      <span className="block tabular-nums">
                        {formatClock(ghostHere.from)} – {formatClock(ghostHere.to)}
                      </span>
                      {'event' in ghostHere ? (
                        <span className="block truncate opacity-80">{eventLabel(ghostHere.event)}</span>
                      ) : null}
                    </div>
                  ) : null}

                  {nowMinute !== null && nowMinute >= from && nowMinute <= until ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                      style={{ top: (nowMinute - from) * perMinute }}
                    >
                      <span className="-ml-1 size-2 rounded-full bg-destructive" />
                      <span className="h-px flex-1 bg-destructive" />
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
