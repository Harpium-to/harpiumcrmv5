'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  Ban,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  ChevronLeft,
  ChevronRight,
  Hourglass,
  List,
  Loader2,
  Minus,
  Plus,
  Printer,
  Repeat,
  Settings2,
  Users,
  SquarePen,
  CircleCheck,
  CheckCheck,
  UserX,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { PillNav } from '@/components/ui/pill-nav';
import { Switch } from '@/components/ui/switch';
import {
  DEFAULT_HOUR_PX,
  nearestZoom,
  startStep,
  workingCalendars,
  ZOOM_LEVELS,
} from '@/lib/agenda/layout';
import { describeSeries } from '@/lib/agenda/recurrence';
import {
  busyOf,
  dayRanges,
  peakWithin,
  visibleRange,
  type HoursRow,
  type Interval,
  type Slot,
} from '@/lib/agenda/slots';
import { describeAgendaError, slotTakenMessage } from '@/lib/agenda/status';
import type {
  AgendaStore,
  CalendarsResult,
  EventWrite,
  SeriesAction,
  SeriesDay,
  SeriesInput,
  SeriesPatch,
  SeriesScope,
  TemplateOption,
} from '@/lib/agenda/store';
import {
  addDays,
  dayKeyOf,
  DEFAULT_TIMEZONE,
  formatDayLong,
  formatDayShort,
  formatTime,
  formatWeekRange,
  minutesOfDay,
  startOfWeek,
  weekdayOf,
  zonedToUtc,
} from '@/lib/agenda/time';
import { googleResultMessage } from '@/lib/google/oauth-flow';
import { cn } from '@/lib/utils';
import type {
  AgendaCalendar,
  AgendaEvent,
  AgendaSeries,
  GoogleBusyBlock,
  GoogleConnection,
} from '@/types';

import { AgendaPrint } from './agenda-print';
import { CalendarAvatar } from './calendar-avatar';
import { CalendarsDialog } from './calendars-dialog';
import { DayList } from './day-list';
import { AgendaTasks } from './agenda-tasks';
import { EventDialog, type EventSeed, type SaveOutcome } from './event-dialog';
import { FreeSlotsDialog } from './free-slots-dialog';
import type { GoogleAgendaActions } from './google-card';
import { RescheduleDialog, type ReschedulePrompt } from './reschedule-dialog';
import { eventLabel, TimeGrid, type EventMove, type GridColumn } from './time-grid';
import type { ContextAction } from '@/components/ui/context-menu';
import { useNovo } from '@/hooks/use-novo';
import { useLembrarAberto } from '@/hooks/use-lembrar-aberto';

/**
 * team  the day, one column per professional (the studio's sheet);
 *       "Dia" when only one agenda is shown
 * week  seven days; with several professionals, their appointments
 *       side by side in each day, each in its agenda's colour
 * list  the day as a list, every professional together, by time
 */
type View = 'team' | 'week' | 'list';

/** How often the screen re-reads the agenda while it is open. */
const REFRESH_MS = 60_000;

interface AgendaViewProps {
  store: AgendaStore;
  accountId: string | null;
  /** Agents and above: book, move, cancel, block. */
  canBook: boolean;
  /** Admins and above: create agendas and set their hours. */
  canManage: boolean;
  /** Deep link (/agenda?data=AAAA-MM-DD&evento=<id>): the day to open on… */
  linkDay?: string | null;
  /** …and the appointment to open once that week is loaded. */
  linkEventId?: string | null;
}

// ---- Choices remembered on this device ----
//
// Read after hydration (the server has no storage): useSyncExternalStore
// renders the server snapshot (null) first, then the saved value.

const noSubscribe = () => () => {};

function readStored(key: string): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // private window / blocked storage: the choice just isn't remembered
  }
}

/** The saved value until the person picks another. */
function usePreference(key: string): [string | null, (value: string) => void] {
  const stored = useSyncExternalStore(noSubscribe, () => readStored(key), () => null);
  const [chosen, setChosen] = useState<{ key: string; value: string } | null>(null);
  const set = useCallback(
    (value: string) => {
      setChosen({ key, value });
      writeStored(key, value);
    },
    [key],
  );
  return [chosen && chosen.key === key ? chosen.value : stored, set];
}

function parseIds(raw: string | null): Set<string> {
  if (!raw) return new Set();
  try {
    const value = JSON.parse(raw);
    return new Set(Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
  } catch {
    return new Set();
  }
}

/**
 * When a new appointment should start if nobody picked a slot: the
 * next free-time start from now if `dayKey` is today, otherwise the
 * day's first opening (08:00 for an agenda with no hours that day).
 */
export function defaultStart(
  calendar: AgendaCalendar,
  hours: HoursRow[],
  dayKey: string,
  now: Date,
): Date {
  const zone = calendar.timezone;
  const step = startStep(calendar);
  if (dayKeyOf(now, zone) === dayKey) {
    const next = Math.ceil((minutesOfDay(now, zone) + 1) / step) * step;
    return zonedToUtc(dayKey, Math.min(next, 24 * 60 - step), zone);
  }
  const first = dayRanges(hours, weekdayOf(dayKey))[0]?.[0] ?? 8 * 60;
  return zonedToUtc(dayKey, first, zone);
}

/**
 * The hours the grid shows: the opening hours of what is on screen,
 * stretched to include any appointment booked outside them — an
 * encaixe at 19h must not be hidden below an 18h grid.
 */
export function gridRange(columns: GridColumn[], events: AgendaEvent[]): [number, number] {
  let [from, until] = visibleRange(columns.flatMap((c) => c.hours));
  for (const column of columns) {
    const zone = column.zone;
    const ids = new Set(column.calendars.map((c) => c.id));
    for (const event of events) {
      // A block may cover whole days; it does not decide the grid's size.
      if (event.kind === 'block' || !ids.has(event.calendar_id)) continue;
      const start = new Date(event.starts_at);
      const end = new Date(event.ends_at);
      if (dayKeyOf(start, zone) !== column.dayKey) continue;
      from = Math.min(from, Math.floor(minutesOfDay(start, zone) / 60) * 60);
      const endMinute =
        dayKeyOf(end, zone) === column.dayKey ? minutesOfDay(end, zone) : 24 * 60;
      until = Math.max(until, Math.ceil(endMinute / 60) * 60);
    }
  }
  return [from, until];
}

/** The row an existing event is written back as, with some fields changed. */
export function writeOf(event: AgendaEvent, patch: Partial<EventWrite> = {}): EventWrite {
  return {
    calendar_id: event.calendar_id,
    kind: event.kind,
    contact_id: event.contact_id,
    title: event.title,
    notes: event.notes,
    starts_at: event.starts_at,
    ends_at: event.ends_at,
    status: event.status,
    notify: event.notify,
    ...patch,
  };
}

/** The other events (not cancelled) a moved one would overlap in its agenda. */
function inTheWay(events: AgendaEvent[], event: Pick<AgendaEvent, 'id'>, move: EventMove): AgendaEvent[] {
  return events.filter(
    (e) =>
      e.id !== event.id &&
      e.calendar_id === move.calendarId &&
      e.status !== 'cancelled' &&
      new Date(e.starts_at) < move.end &&
      new Date(e.ends_at) > move.start,
  );
}

/**
 * What a moved appointment would land on in its agenda: the first
 * other event (not cancelled) it would overlap, or null.
 */
export function clashOf(
  events: AgendaEvent[],
  event: Pick<AgendaEvent, 'id'>,
  move: EventMove,
): AgendaEvent | null {
  return inTheWay(events, event, move)[0] ?? null;
}

/** Why a drop does not fit: what is there, or the 092 reason. */
export type MoveConflict =
  | { reason: 'full'; clash: AgendaEvent }
  | { reason: 'no_spot' | 'same_contact' };

/**
 * The database's rule (092), checked before asking it, so a drop on a
 * taken time says why at once. One spot, or a block being moved:
 * anything there is in the way. Several spots: a block there, the same
 * client already there, or every spot taken at some moment of it.
 */
export function moveConflict(
  events: AgendaEvent[],
  event: Pick<AgendaEvent, 'id' | 'kind' | 'contact_id'>,
  move: EventMove,
  capacity = 1,
): MoveConflict | null {
  const others = inTheWay(events, event, move);
  if (others.length === 0) return null;
  if (capacity <= 1 || event.kind === 'block') return { reason: 'full', clash: others[0] };
  const block = others.find((e) => e.kind === 'block');
  if (block) return { reason: 'full', clash: block };
  if (event.contact_id && others.some((e) => e.contact_id === event.contact_id)) {
    return { reason: 'same_contact' };
  }
  const peak = peakWithin(
    { start: move.start, end: move.end },
    others.map((e) => ({ start: new Date(e.starts_at), end: new Date(e.ends_at) })),
  );
  return peak >= capacity ? { reason: 'no_spot' } : null;
}

const firstNameOf = (event: AgendaEvent) =>
  (event.contact?.name?.trim() || event.contact?.phone || 'o cliente').split(/\s+/)[0];

const minutesBetween = (from: string | Date, to: string | Date) =>
  Math.round((new Date(to).getTime() - new Date(from).getTime()) / 60000);

export function AgendaView({
  store,
  accountId,
  canBook,
  canManage,
  linkDay = null,
  linkEventId = null,
}: AgendaViewProps) {
  const [data, setData] = useState<CalendarsResult | null>(null);
  const [events, setEvents] = useState<AgendaEvent[]>([]);
  const [eventsLoaded, setEventsLoaded] = useState(false);
  const [pending, setPending] = useState<AgendaEvent[]>([]);
  // What is busy in the professionals' Google Agenda (071), for the window.
  const [googleBusy, setGoogleBusy] = useState<GoogleBusyBlock[]>([]);
  // The rules of the repeating appointments on screen (089).
  const [seriesById, setSeriesById] = useState<Record<string, AgendaSeries>>({});
  const [anchor, setAnchor] = useState(() =>
    linkDay && /^\d{4}-\d{2}-\d{2}$/.test(linkDay)
      ? linkDay
      : dayKeyOf(new Date(), DEFAULT_TIMEZONE),
  );
  const linkedEventOpened = useRef(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const [now, setNow] = useState(() => new Date());

  const [seed, setSeed] = useState<EventSeed | null>(null);
  const [slotsOpen, setSlotsOpen] = useState(false);
  const [calendarsOpen, setCalendarsOpen] = useState(false);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);
  // Google Agenda (069): null until read, or when this server lacks it.
  const [googleConnections, setGoogleConnections] = useState<GoogleConnection[] | null>(null);
  // The agenda to open the form on, coming back from Google's sign-in.
  const [editingFromGoogle, setEditingFromGoogle] = useState<string | null>(null);
  // A move to tell the customer about ("Perguntar antes", 089).
  const [reschedule, setReschedule] = useState<ReschedulePrompt | null>(null);
  // A dragged occurrence of a series: only it, or it and the next ones?
  const [scopeMove, setScopeMove] = useState<{ event: AgendaEvent; move: EventMove } | null>(null);

  // How this person likes the agenda, on this device.
  const [storedView, setStoredView] = usePreference('harpium.agenda.view');
  const [dicas, toggleDicas] = useLembrarAberto('agenda.dicas');
  const [storedZoom, setStoredZoom] = usePreference('harpium.agenda.zoom');
  const [storedHidden, setStoredHidden] = usePreference(`harpium.agenda.hidden.${accountId ?? '-'}`);
  const [storedWorking, setStoredWorking] = usePreference(`harpium.agenda.working.${accountId ?? '-'}`);

  // Only the agenda form needs the templates, so they are read when it opens.
  useEffect(() => {
    if (!calendarsOpen) return;
    let cancelled = false;
    void store.loadTemplates().then((rows) => {
      if (!cancelled) setTemplates(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [calendarsOpen, store]);

  const allCalendars = useMemo(
    () => (data?.status === 'ready' ? data.calendars : []),
    [data],
  );
  const calendarsById = useMemo(
    () => Object.fromEntries(allCalendars.map((c) => [c.id, c])) as Record<string, AgendaCalendar>,
    [allCalendars],
  );
  const activeCalendars = useMemo(() => allCalendars.filter((c) => c.is_active), [allCalendars]);
  const hoursByCalendar = useMemo(() => {
    const map: Record<string, HoursRow[]> = {};
    if (data?.status === 'ready') {
      for (const row of data.hours) (map[row.calendar_id] ??= []).push(row);
    }
    return map;
  }, [data]);
  // Whether this server has 089 (known once the agendas were read).
  const teamAgenda = data?.status === 'ready' && store.supportsTeamAgenda();
  const calendarPhoto = data?.status === 'ready' && store.supportsCalendarPhoto();
  const calendarCapacity = data?.status === 'ready' && store.supportsCapacity();

  // The professionals on screen: the chips switch them off and on.
  const hidden = useMemo(() => parseIds(storedHidden), [storedHidden]);
  const shownCalendars = useMemo(() => {
    const shown = activeCalendars.filter((c) => !hidden.has(c.id));
    return shown.length > 0 ? shown : activeCalendars;
  }, [activeCalendars, hidden]);
  const someHidden = shownCalendars.length < activeCalendars.length;
  const view: View =
    storedView === 'team' || storedView === 'week' || storedView === 'list'
      ? storedView
      : activeCalendars.length > 1
        ? 'team'
        : 'week';
  const zoomValue = Number(storedZoom);
  const hourPx = storedZoom && Number.isFinite(zoomValue) ? nearestZoom(zoomValue) : DEFAULT_HOUR_PX;
  const onlyWorking = storedWorking !== '0';

  const setShown = (ids: string[]) =>
    setStoredHidden(JSON.stringify(activeCalendars.filter((c) => !ids.includes(c.id)).map((c) => c.id)));

  const reloadCalendars = useCallback(async () => {
    setData(await store.loadCalendars());
  }, [store]);

  useEffect(() => {
    let cancelled = false;
    void store.loadCalendars().then((result) => {
      if (!cancelled) setData(result);
    });
    return () => {
      cancelled = true;
    };
  }, [store]);

  // Only admins manage the Google link, so only they read the accounts.
  const reloadGoogle = useCallback(async () => {
    if (!canManage) return;
    setGoogleConnections(await store.loadGoogleConnections());
  }, [canManage, store]);

  useEffect(() => {
    void reloadGoogle();
  }, [reloadGoogle]);

  // Back from "Conectar com o Google": say how it went, reopen the
  // agenda's form, and clean the address so a reload does not repeat it.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const message = googleResultMessage(params.get('google'));
    if (!message) return;
    if (message.ok) toast.success(message.text);
    else toast.error(message.text);
    const agenda = params.get('agenda');
    if (agenda && canManage) {
      setEditingFromGoogle(agenda);
      setCalendarsOpen(true);
    }
    params.delete('google');
    params.delete('agenda');
    const rest = params.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`);
  }, [canManage]);

  // What the screen shows, and the window of events that feeds it.
  const zone = shownCalendars[0]?.timezone ?? DEFAULT_TIMEZONE;
  const weekStart = startOfWeek(anchor);
  const firstDay = view === 'week' ? weekStart : anchor;
  const dayCount = view === 'week' ? 7 : 1;
  // A day either side, so agendas in other zones are covered too.
  const windowFrom = useMemo(() => zonedToUtc(addDays(firstDay, -1), 0, zone), [firstDay, zone]);
  const windowTo = useMemo(
    () => zonedToUtc(addDays(firstDay, dayCount + 1), 0, zone),
    [dayCount, firstDay, zone],
  );

  const ready = data?.status === 'ready';
  const reloadEvents = useCallback(async () => {
    if (!ready) return;
    // What waits for approval is read on its own, whatever week is on
    // screen: a request for next month must not go unseen.
    const [rows, waiting, busy] = await Promise.all([
      store.loadEvents(windowFrom, windowTo),
      store.loadPending(new Date()),
      store.loadGoogleBusy(windowFrom, windowTo),
    ]);
    if (rows === null) {
      toast.error('Não consegui carregar os agendamentos.');
    } else {
      setEvents(rows);
      const seriesIds = [...new Set(rows.map((e) => e.series_id).filter((id): id is string => !!id))];
      if (seriesIds.length > 0) {
        const series = await store.loadSeries(seriesIds);
        setSeriesById((prev) => ({ ...prev, ...Object.fromEntries(series.map((s) => [s.id, s])) }));
      }
    }
    if (waiting !== null) setPending(waiting);
    setGoogleBusy(busy);
    setEventsLoaded(true);
  }, [ready, store, windowFrom, windowTo]);

  useEffect(() => {
    void reloadEvents();
  }, [reloadEvents]);

  const googleActions = useMemo<GoogleAgendaActions | null>(
    () =>
      googleConnections === null
        ? null
        : {
            connections: googleConnections,
            list: (connectionId) => store.listGoogleCalendars(connectionId),
            link: (calendarId, connectionId, googleCalendarId) =>
              store.linkGoogle(calendarId, connectionId, googleCalendarId),
            disconnect: (connectionId, deleteRemote) => store.disconnectGoogle(connectionId, deleteRemote),
            setShowBusy: (calendarId, show) => store.setGoogleShowBusy(calendarId, show),
            connectLink: (calendarId) => store.createGoogleConnectLink(calendarId),
            onChanged: async () => {
              await Promise.all([reloadCalendars(), reloadGoogle()]);
              await store.refreshGoogle();
              await reloadEvents();
            },
          },
    [googleConnections, reloadCalendars, reloadEvents, reloadGoogle, store],
  );

  // An agenda that shows Google: ask for a fresh read when the screen
  // opens (the server spaces the reads), then show what came.
  const showsGoogle = useMemo(
    () =>
      data?.status === 'ready' &&
      data.calendars.some((c) => c.google_connection_id && c.google_show_busy !== false),
    [data],
  );
  useEffect(() => {
    if (!showsGoogle) return;
    let cancelled = false;
    void store.refreshGoogle().then(() => {
      if (!cancelled) void reloadEvents();
    });
    return () => {
      cancelled = true;
    };
    // Once per opening, not on every week the person flips to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showsGoogle, store]);

  // Someone else on the team may be booking too: re-read on a timer
  // and whenever the tab comes back, and keep the "now" line moving.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      setNow(new Date());
      void reloadEvents();
    };
    const timer = setInterval(tick, REFRESH_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [reloadEvents]);

  const shownEvents = useMemo(
    () => (showCancelled ? events : events.filter((e) => e.status !== 'cancelled')),
    [events, showCancelled],
  );

  // The team's day: whoever attends that day (or has something booked).
  const teamCalendars = useMemo(() => {
    if (!onlyWorking) return shownCalendars;
    const working = workingCalendars(shownCalendars, hoursByCalendar, shownEvents, anchor);
    return working.length > 0 ? working : shownCalendars;
  }, [anchor, hoursByCalendar, onlyWorking, shownCalendars, shownEvents]);
  const offToday = shownCalendars.length - teamCalendars.length;

  const columns = useMemo<GridColumn[]>(() => {
    if (view === 'week') {
      const first = shownCalendars[0];
      if (!first) return [];
      const today = dayKeyOf(now, first.timezone);
      // Several professionals: one column a day, everyone's appointments
      // side by side, and the union of their opening hours.
      const hours = shownCalendars.flatMap((c) => hoursByCalendar[c.id] ?? []);
      return Array.from({ length: 7 }, (_, i) => {
        const dayKey = addDays(weekStart, i);
        return {
          key: dayKey,
          calendars: shownCalendars,
          dayKey,
          zone: first.timezone,
          hours,
          title: formatDayShort(dayKey),
          isToday: dayKey === today,
        };
      });
    }
    return teamCalendars.map((c) => {
      const dayStart = zonedToUtc(anchor, 0, c.timezone);
      const dayEnd = zonedToUtc(addDays(anchor, 1), 0, c.timezone);
      const count = shownEvents.filter(
        (e) =>
          e.calendar_id === c.id &&
          e.kind === 'appointment' &&
          e.status !== 'cancelled' &&
          new Date(e.starts_at) >= dayStart &&
          new Date(e.starts_at) < dayEnd,
      ).length;
      return {
        key: c.id,
        calendars: [c],
        dayKey: anchor,
        zone: c.timezone,
        hours: hoursByCalendar[c.id] ?? [],
        title: c.name,
        subtitle: count === 0 ? 'Nada marcado' : count === 1 ? '1 agendamento' : `${count} agendamentos`,
        color: teamCalendars.length > 1 ? c.color : undefined,
        person: c,
        isToday: anchor === dayKeyOf(now, c.timezone),
      };
    });
  }, [anchor, hoursByCalendar, now, shownCalendars, shownEvents, teamCalendars, view, weekStart]);

  const range = useMemo(() => gridRange(columns, shownEvents), [columns, shownEvents]);

  const loadBusy = useCallback(
    async (calendarId: string, from: Date, to: Date): Promise<Interval[] | null> => {
      const [rows, google] = await Promise.all([
        store.loadEvents(from, to),
        store.loadGoogleBusy(from, to),
      ]);
      if (rows === null) return null;
      return [
        ...busyOf(rows.filter((e) => e.calendar_id === calendarId)),
        // Busy in Google (071): never offered as free.
        ...google
          .filter((b) => b.calendar_id === calendarId)
          .map((b) => ({ start: new Date(b.starts_at), end: new Date(b.ends_at), full: true })),
      ];
    },
    [store],
  );

  // ---- What the buttons open ----

  // "Novo › Horário na agenda" in the top bar (C4).
  useNovo('horario', () => openNew('appointment'), canBook);

  function openNew(kind: 'appointment' | 'block') {
    const target = shownCalendars[0] ?? activeCalendars[0];
    if (!target) return;
    const start =
      kind === 'block'
        ? zonedToUtc(anchor, 0, target.timezone)
        : defaultStart(target, hoursByCalendar[target.id] ?? [], anchor, now);
    setSeed({
      key: `new-${kind}-${Date.now()}`,
      calendarId: target.id,
      kind,
      start,
      // A block starts out as the whole day on screen.
      end: kind === 'block' ? zonedToUtc(addDays(anchor, 1), 0, target.timezone) : undefined,
    });
  }

  /** A column of several professionals books with the first one free then. */
  /** The column's first agenda with room at that time (a spot left, 092). */
  function freeCalendarIn(column: GridColumn, start: Date, end: Date): AgendaCalendar {
    const newcomer = { id: '', kind: 'appointment' as const, contact_id: null };
    return (
      column.calendars.find(
        (c) => !moveConflict(events, newcomer, { calendarId: c.id, start, end }, c.capacity ?? 1),
      ) ?? column.calendars[0]
    );
  }

  function openSlot(column: GridColumn, minute: number) {
    const start = zonedToUtc(column.dayKey, minute, column.zone);
    const length = column.calendars[0]?.slot_minutes ?? 30;
    const target = freeCalendarIn(column, start, new Date(start.getTime() + length * 60000));
    setSeed({
      key: `slot-${column.key}-${minute}-${Date.now()}`,
      calendarId: target.id,
      kind: 'appointment',
      start,
    });
  }

  function openRange(column: GridColumn, startMinute: number, endMinute: number) {
    const start = zonedToUtc(column.dayKey, startMinute, column.zone);
    const end = zonedToUtc(column.dayKey, endMinute, column.zone);
    setSeed({
      key: `range-${column.key}-${startMinute}-${Date.now()}`,
      calendarId: freeCalendarIn(column, start, end).id,
      kind: 'appointment',
      start,
      duration: endMinute - startMinute,
    });
  }

  function openColumnWeek(column: GridColumn) {
    const calendar = column.calendars[0];
    if (!calendar) return;
    setShown([calendar.id]);
    setStoredView('week');
  }

  /** A day of the week was clicked: that day, on its own (the team's day view). */
  function openColumnDay(column: GridColumn) {
    setAnchor(column.dayKey);
    setStoredView('team');
  }

  // Open the linked appointment once its week has loaded.
  useEffect(() => {
    if (!linkEventId || linkedEventOpened.current || !eventsLoaded) return;
    const event = events.find((e) => e.id === linkEventId);
    if (!event) return;
    linkedEventOpened.current = true;
    openEvent(event);
  }, [events, eventsLoaded, linkEventId]);

  function openEvent(event: AgendaEvent, options: { repeat?: boolean } = {}) {
    setSeed({
      key: `event-${event.id}-${Date.now()}`,
      event,
      repeat: options.repeat,
      calendarId: event.calendar_id,
      kind: event.kind,
      start: new Date(event.starts_at),
      end: new Date(event.ends_at),
    });
  }

  // ---- Right-click on an appointment ----

  /** One appointment's status, straight from the menu (this one only). */
  async function setEventStatus(event: AgendaEvent, status: AgendaEvent['status'], done: string) {
    const error = await store.saveEvent(writeOf(event, { status }), event.id);
    await reloadEvents();
    if (error) {
      toast.error(describeAgendaError(error, 'Não consegui mudar o horário.'));
      return;
    }
    toast.success(done);
  }

  function eventActions(event: AgendaEvent): ContextAction[] {
    const open: ContextAction = { label: 'Abrir', icon: SquarePen, onSelect: () => openEvent(event) };
    if (!canBook || event.kind === 'block') return [open];
    const isStatus = (...list: AgendaEvent['status'][]) => list.includes(event.status);
    return [
      open,
      // An appointment on its own can start repeating (the form opens on "Repetir").
      teamAgenda &&
        !event.series_id &&
        !isStatus('cancelled', 'pending') && {
          label: 'Repetir…',
          icon: Repeat,
          onSelect: () => openEvent(event, { repeat: true }),
        },
      'separator',
      !isStatus('confirmed', 'done', 'cancelled') && {
        label: 'Confirmar presença',
        icon: CircleCheck,
        onSelect: () => void setEventStatus(event, 'confirmed', 'Presença confirmada.'),
      },
      !isStatus('done', 'cancelled') && {
        label: 'Marcar como atendido',
        icon: CheckCheck,
        onSelect: () => void setEventStatus(event, 'done', 'Marcado como atendido.'),
      },
      !isStatus('no_show', 'cancelled') && {
        label: 'Não compareceu',
        icon: UserX,
        onSelect: () => void setEventStatus(event, 'no_show', 'Marcado como falta.'),
      },
      'separator',
      !isStatus('cancelled') && {
        label: event.series_id ? 'Cancelar só este horário' : 'Cancelar horário',
        icon: XCircle,
        destructive: true,
        onSelect: () => {
          if (!window.confirm(`Cancelar ${eventLabel(event)}?`)) return;
          void setEventStatus(event, 'cancelled', 'Horário cancelado.');
        },
      },
    ];
  }

  function pickFreeSlot(target: AgendaCalendar, slot: Slot) {
    setSlotsOpen(false);
    setAnchor(slot.dayKey);
    if (!shownCalendars.some((c) => c.id === target.id)) setShown([...shownCalendars.map((c) => c.id), target.id]);
    setSeed({
      key: `free-${target.id}-${slot.start.toISOString()}`,
      calendarId: target.id,
      kind: 'appointment',
      start: slot.start,
    });
  }

  // ---- Moving: drag on the grid, or a new time in the form ----

  async function undoMove(before: AgendaEvent): Promise<boolean> {
    const error = await store.saveEvent(writeOf(before), before.id);
    await reloadEvents();
    if (error) {
      toast.error(describeAgendaError(error, 'Não consegui desfazer.'));
      return false;
    }
    toast.success('Remarcação desfeita.');
    return true;
  }

  /**
   * After a move was saved: say so, and tell the customer as the agenda
   * says — on its own ('auto'), asking first ('ask'), or not ('off').
   * `noticeId` is the appointment the customer may hear about (the one
   * moved, or the first of a series moved with "este e os próximos").
   */
  async function afterMove(before: AgendaEvent, noticeId: string | null, scope: 'this' | 'following') {
    const after = noticeId ? await store.loadEvent(noticeId) : null;
    const calendar = calendarsById[after?.calendar_id ?? before.calendar_id];
    const tellable = before.kind === 'appointment' && !!before.contact_id && before.notify;
    const name = firstNameOf(before);
    const undo =
      scope === 'this' ? { action: { label: 'Desfazer', onClick: () => void undoMove(before) } } : {};

    if (!teamAgenda) {
      // Before 089 the database confirms a moved appointment again, if the agenda confirms.
      if (tellable && calendar?.confirm_enabled) {
        toast.success(`Remarcado. ${name} recebe a confirmação do novo horário.`);
      } else {
        toast.success('Remarcado.', undo);
      }
      return;
    }
    if (!tellable || !after || !calendar) {
      toast.success('Remarcado.', undo);
      return;
    }
    if (!after.previous_starts_at) {
      // Moved minutes after booking, before its confirmation went: the
      // confirmation simply goes with the new time.
      if (calendar.confirm_enabled) {
        toast.success(`Remarcado. A confirmação para ${name} vai com o novo horário.`);
      } else {
        toast.success('Remarcado.', undo);
      }
      return;
    }
    const mode = calendar.reschedule_mode ?? 'ask';
    if (mode === 'auto') {
      toast.success(`Remarcado. ${name} recebe o aviso no WhatsApp.`);
      return;
    }
    if (mode === 'off') {
      toast.success('Remarcado. O cliente não foi avisado.', undo);
      return;
    }
    let repeatText: string | null = null;
    if (scope === 'following' && after.series_id) {
      const [series] = await store.loadSeries([after.series_id]);
      if (series) repeatText = describeSeries(series);
    }
    setReschedule({
      key: `${after.id}-${Date.now()}`,
      event: after,
      previousStartsAt: after.previous_starts_at,
      previousCalendarId: before.calendar_id,
      calendar,
      repeatText,
      canUndo: scope === 'this',
    });
  }

  function reportBusyDays(busy: string[]) {
    if (busy.length === 0) return;
    const days = busy.slice(0, 5).map((d) => formatDayShort(d)).join(', ');
    toast.warning(
      busy.length === 1
        ? `${days} ficou no horário antigo: o novo já estava ocupado.`
        : `${busy.length} dias ficaram no horário antigo, porque o novo já estava ocupado: ${days}${busy.length > 5 ? '…' : ''}.`,
    );
  }

  async function applyMove(event: AgendaEvent, move: EventMove, scope: 'this' | 'following') {
    const patch = {
      calendar_id: move.calendarId,
      starts_at: move.start.toISOString(),
      ends_at: move.end.toISOString(),
    };
    // Where it was dropped, right away; the database has the last word.
    setEvents((list) => list.map((e) => (e.id === event.id ? { ...e, ...patch } : e)));
    if (scope === 'following') {
      const delta = minutesBetween(event.starts_at, move.start);
      const length = minutesBetween(move.start, move.end);
      const seriesPatch: SeriesPatch = {};
      if (delta !== 0) seriesPatch.delta_minutes = delta;
      if (length !== minutesBetween(event.starts_at, event.ends_at)) seriesPatch.duration_minutes = length;
      if (move.calendarId !== event.calendar_id) seriesPatch.calendar_id = move.calendarId;
      const result = await store.applySeries(event.id, 'following', 'update', seriesPatch);
      await reloadEvents();
      if (!result.ok) {
        toast.error(describeAgendaError(result.error, 'Não consegui remarcar.'));
        return;
      }
      reportBusyDays(result.result.busy);
      await afterMove(event, result.result.notice, 'following');
      return;
    }
    const error = await store.saveEvent(writeOf(event, patch), event.id);
    await reloadEvents();
    if (error) {
      toast.error(describeAgendaError(error, 'Não consegui remarcar.'));
      return;
    }
    await afterMove(event, event.id, 'this');
  }

  function moveEvent(event: AgendaEvent, move: EventMove) {
    const conflict = moveConflict(events, event, move, calendarsById[move.calendarId]?.capacity ?? 1);
    if (conflict && conflict.reason !== 'full') {
      toast.error(slotTakenMessage(conflict.reason));
      return;
    }
    if (conflict) {
      const clash = conflict.clash;
      const owner = calendarsById[clash.calendar_id];
      const clashZone = owner?.timezone ?? zone;
      toast.error(
        `Horário ocupado: ${eventLabel(clash)}, ${formatTime(new Date(clash.starts_at), clashZone)} às ${formatTime(new Date(clash.ends_at), clashZone)}.`,
      );
      return;
    }
    if (event.series_id && teamAgenda) {
      setScopeMove({ event, move });
      return;
    }
    void applyMove(event, move, 'this');
  }

  // ---- The form's saves that are more than a save ----

  async function saveFromDialog(payload: EventWrite, id?: string): Promise<SaveOutcome> {
    const before = id ? events.find((e) => e.id === id) : undefined;
    const error = await store.saveEvent(payload, id);
    if (error) return error;
    await reloadEvents();
    const moved =
      before &&
      before.kind === 'appointment' &&
      payload.status !== 'cancelled' &&
      before.status !== 'cancelled' &&
      before.status !== 'pending' &&
      (new Date(payload.starts_at).getTime() !== new Date(before.starts_at).getTime() ||
        payload.calendar_id !== before.calendar_id);
    if (!moved) return null;
    // After the form has closed, so the two dialogs do not overlap.
    window.setTimeout(() => void afterMove(before, before.id, 'this'), 150);
    return 'quiet';
  }

  /** Before creating a repetition: none of its days, all taken, or some taken (ask). */
  function checkSeriesDays(days: SeriesDay[]): 'stay' | null {
    const total = days.length;
    const busy = days.filter((d) => d.busy);
    if (total === 0) {
      toast.error('Essa repetição não cai em nenhum dia. Confira os dias e até quando vai.');
      return 'stay';
    }
    if (busy.length === total) {
      toast.error('Todos os dias dessa repetição já estão ocupados nesse horário.');
      return 'stay';
    }
    if (busy.length > 0) {
      const list = busy.slice(0, 6).map((d) => formatDayShort(d.day)).join(', ');
      const ok = window.confirm(
        `${busy.length} de ${total} datas já estão ocupadas nesse horário (${list}${busy.length > 6 ? '…' : ''}). Marcar as outras ${total - busy.length}?`,
      );
      if (!ok) return 'stay';
    }
    return null;
  }

  /** "Repetir…" on an appointment that already exists: it becomes the first time. */
  async function repeatExisting(event: AgendaEvent, input: SeriesInput): Promise<SaveOutcome> {
    const dry = await store.repeatEvent(event.id, input, true);
    if (!dry.ok) return dry.error;
    if (checkSeriesDays(dry.days)) return 'stay';
    const created = await store.repeatEvent(event.id, input, false);
    if (!created.ok) return created.error;
    await reloadEvents();
    const booked = created.days.filter((d) => d.eventId).length;
    toast.success(
      booked === 1
        ? 'Repetição criada: mais 1 horário marcado.'
        : `Repetição criada: mais ${booked} horários marcados${input.max_count || input.until_date ? '' : '. O CRM segue marcando as próximas semanas'}.`,
    );
    return 'quiet';
  }

  async function createSeries(input: SeriesInput): Promise<SaveOutcome> {
    const dry = await store.createSeries(input, true);
    if (!dry.ok) return dry.error;
    if (checkSeriesDays(dry.days)) return 'stay';
    const created = await store.createSeries(input, false);
    if (!created.ok) return created.error;
    await reloadEvents();
    const booked = created.days.filter((d) => d.eventId).length;
    toast.success(
      booked === 1
        ? 'Marcado. As próximas datas vão sendo marcadas sozinhas.'
        : `${booked} horários marcados${input.max_count || input.until_date ? '' : '. O CRM segue marcando as próximas semanas'}.`,
    );
    return 'quiet';
  }

  async function applySeriesFromDialog(
    event: AgendaEvent,
    scope: SeriesScope,
    action: SeriesAction,
    patch: SeriesPatch,
  ): Promise<SaveOutcome> {
    const result = await store.applySeries(event.id, scope, action, patch);
    await reloadEvents();
    if (!result.ok) return result.error;
    const { changed, busy, notice } = result.result;
    reportBusyDays(busy);
    if (action === 'update' && (patch.delta_minutes || patch.calendar_id) && notice) {
      toast.success(changed === 1 ? '1 horário alterado.' : `${changed} horários alterados.`);
      window.setTimeout(() => void afterMove(event, notice, 'following'), 150);
      return 'quiet';
    }
    toast.success(
      action === 'delete'
        ? changed === 1
          ? '1 horário apagado.'
          : `${changed} horários apagados.`
        : action === 'cancel'
          ? changed === 1
            ? '1 horário cancelado.'
            : `${changed} horários cancelados.`
          : changed === 1
            ? '1 horário alterado.'
            : `${changed} horários alterados.`,
    );
    return 'quiet';
  }

  // ---- States before there is a grid to show ----

  if (data === null) {
    return (
      <div className="flex justify-center py-20">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (data.status === 'unavailable') {
    return (
      <Notice
        title="A agenda ainda não está disponível neste servidor"
        body="Falta aplicar a migration 067 no banco de dados. Depois disso esta tela funciona sem mais nenhum ajuste."
      />
    );
  }
  if (data.status === 'error') {
    return (
      <Notice title="Não consegui carregar a agenda" body="Recarregue a página para tentar de novo.">
        <Button size="sm" variant="outline" onClick={() => void reloadCalendars()}>
          Tentar de novo
        </Button>
      </Notice>
    );
  }

  const calendarsDialog = (
    <CalendarsDialog
      open={calendarsOpen}
      onClose={() => {
        setCalendarsOpen(false);
        setEditingFromGoogle(null);
      }}
      calendars={allCalendars}
      google={googleActions}
      initialEditing={editingFromGoogle}
      hoursByCalendar={hoursByCalendar}
      templates={templates}
      teamAgenda={teamAgenda}
      calendarPhoto={calendarPhoto}
      calendarCapacity={calendarCapacity}
      onSave={async (values, hours, id) => {
        const error = await store.saveCalendar(values, hours, id);
        // Reload even on failure: the agenda may exist without its hours.
        await reloadCalendars();
        return error;
      }}
      onSetActive={async (id, active) => {
        const error = await store.setCalendarActive(id, active);
        if (!error) await reloadCalendars();
        return error;
      }}
      onDelete={async (id) => {
        const error = await store.deleteCalendar(id);
        if (!error) await Promise.all([reloadCalendars(), reloadEvents()]);
        return error;
      }}
    />
  );

  if (activeCalendars.length === 0) {
    return (
      <>
        <Notice
          title={
            allCalendars.length === 0 ? 'Nenhuma agenda ainda' : 'Todas as agendas estão arquivadas'
          }
          body={
            canManage
              ? 'Crie uma agenda para cada profissional, sala ou serviço que atende com hora marcada. Você define os dias e horários de atendimento de cada uma.'
              : 'Peça a um administrador do CRM para criar a agenda dos profissionais.'
          }
        >
          {canManage ? (
            <Button size="sm" onClick={() => setCalendarsOpen(true)}>
              <CalendarPlus className="size-3.5" />
              {allCalendars.length === 0 ? 'Criar a primeira agenda' : 'Ver agendas'}
            </Button>
          ) : null}
        </Notice>
        {calendarsDialog}
      </>
    );
  }

  const step = view === 'week' ? 7 : 1;
  const today = dayKeyOf(now, zone);
  const zoomIndex = ZOOM_LEVELS.indexOf(hourPx as (typeof ZOOM_LEVELS)[number]);
  const dayViewLabel = shownCalendars.length > 1 ? 'Equipe' : 'Dia';

  return (
    <div className="space-y-3">
      <div className="space-y-3" data-print="hide">
        {/* ---- Toolbar ---- */}
        <div className="flex flex-wrap items-center gap-2">
          <PillNav
            ariaLabel="Visão"
            value={view}
            onChange={(v) => setStoredView(v)}
            items={[
              { value: 'team', label: dayViewLabel, icon: shownCalendars.length > 1 ? Users : CalendarClock },
              { value: 'week', label: 'Semana', icon: CalendarDays },
              { value: 'list', label: 'Lista', icon: List },
            ]}
          />

          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={view === 'week' ? 'Semana anterior' : 'Dia anterior'}
              onClick={() => setAnchor((a) => addDays(a, -step))}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={view === 'week' ? startOfWeek(today) === weekStart : today === anchor}
              onClick={() => setAnchor(today)}
            >
              Hoje
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={view === 'week' ? 'Próxima semana' : 'Próximo dia'}
              onClick={() => setAnchor((a) => addDays(a, step))}
            >
              <ChevronRight className="size-4" />
            </Button>
          </div>

          <label className="relative flex min-w-0 cursor-pointer items-center">
            <span className="truncate text-sm font-medium first-letter:uppercase">
              {view === 'week' ? formatWeekRange(weekStart) : formatDayLong(anchor)}
            </span>
            {/* The label is the button; the native field only supplies the picker. */}
            <input
              type="date"
              value={anchor}
              aria-label="Ir para a data"
              onChange={(e) => {
                if (e.target.value) setAnchor(e.target.value);
              }}
              className="absolute inset-0 cursor-pointer opacity-0"
            />
          </label>

          {!eventsLoaded ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" />
          ) : null}

          <div className="ml-auto flex flex-wrap items-center gap-2">
            {view !== 'list' ? (
              <div className="flex items-center rounded-full border border-border" role="group" aria-label="Zoom">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Diminuir"
                  title="Diminuir"
                  disabled={zoomIndex <= 0}
                  onClick={() => setStoredZoom(String(ZOOM_LEVELS[Math.max(0, zoomIndex - 1)]))}
                >
                  <Minus className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Aumentar"
                  title="Aumentar"
                  disabled={zoomIndex >= ZOOM_LEVELS.length - 1}
                  onClick={() =>
                    setStoredZoom(String(ZOOM_LEVELS[Math.min(ZOOM_LEVELS.length - 1, zoomIndex + 1)]))
                  }
                >
                  <Plus className="size-3.5" />
                </Button>
              </div>
            ) : null}
            {view !== 'week' ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Imprimir o dia"
                title="Imprimir o dia"
                onClick={() => window.print()}
              >
                <Printer className="size-4" />
              </Button>
            ) : null}
            <Button variant="outline" size="sm" onClick={() => setSlotsOpen(true)}>
              <CalendarClock className="size-3.5" />
              Horários livres
            </Button>
            {canBook ? (
              <>
                <Button variant="outline" size="sm" onClick={() => openNew('block')}>
                  <Ban className="size-3.5" />
                  Bloquear
                </Button>
                <Button size="sm" onClick={() => openNew('appointment')}>
                  <CalendarPlus className="size-3.5" />
                  Agendar
                </Button>
              </>
            ) : null}
            {canManage ? (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Agendas e horários de atendimento"
                title="Agendas e horários de atendimento"
                onClick={() => setCalendarsOpen(true)}
              >
                <Settings2 className="size-4" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* ---- Who is on screen ---- */}
        {activeCalendars.length > 1 ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {activeCalendars.map((c) => {
              const on = shownCalendars.some((s) => s.id === c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  data-active={on}
                  title="Clique para mostrar ou esconder. Dois cliques: só este."
                  onClick={() => {
                    const ids = shownCalendars.map((s) => s.id);
                    // The last one on stays on: an empty agenda helps nobody.
                    if (on && ids.length === 1) return;
                    setShown(on ? ids.filter((id) => id !== c.id) : [...ids, c.id]);
                  }}
                  onDoubleClick={() => setShown([c.id])}
                  className={cn('chip flex items-center gap-1.5 px-3 py-1 text-xs', !on && 'opacity-60')}
                >
                  <CalendarAvatar calendar={c} size="sm" className={cn(!on && 'grayscale')} />
                  {c.name}
                </button>
              );
            })}
            {someHidden ? (
              <button
                type="button"
                onClick={() => setShown(activeCalendars.map((c) => c.id))}
                className="px-1 text-xs text-primary hover:underline"
              >
                Mostrar todos
              </button>
            ) : null}
            {view === 'team' && shownCalendars.length > 1 ? (
              <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                <Switch
                  checked={onlyWorking}
                  onCheckedChange={(checked) => setStoredWorking(checked ? '1' : '0')}
                  aria-label="Só quem atende no dia"
                />
                Só quem atende no dia
                {onlyWorking && offToday > 0 ? ` (${offToday} de folga)` : ''}
              </label>
            ) : null}
          </div>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CalendarAvatar calendar={activeCalendars[0]} size="sm" />
            {activeCalendars[0].name}
          </p>
        )}

        {/* Google refused a stored access (G3): say so where admins look. */}
        {canManage && googleConnections?.some((c) => c.status === 'needs_reconnect') ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm">
            <span>
              Reconecte o Google Agenda de{' '}
              {googleConnections
                .filter((c) => c.status === 'needs_reconnect')
                .map((c) => c.email)
                .join(', ')}
              : enquanto isso, nada vai para o Google e os compromissos de lá não aparecem aqui.
            </span>
            <Button size="sm" variant="outline" onClick={() => setCalendarsOpen(true)}>
              Resolver
            </Button>
          </div>
        ) : null}

        {pending.length > 0 ? (
          <div className="surface flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2.5">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <Hourglass className="size-3.5 text-amber-500" />
              Aguardando aprovação ({pending.length})
            </span>
            {pending.map((event) => {
              const owner = calendarsById[event.calendar_id];
              const ownerZone = owner?.timezone ?? DEFAULT_TIMEZONE;
              const start = new Date(event.starts_at);
              return (
                <button
                  key={event.id}
                  type="button"
                  onClick={() => {
                    // Show its day too, so it is seen where it sits.
                    setAnchor(dayKeyOf(start, ownerZone));
                    if (owner && !shownCalendars.some((c) => c.id === owner.id)) {
                      setShown([...shownCalendars.map((c) => c.id), owner.id]);
                    }
                    openEvent(event);
                  }}
                  className="chip px-3 py-1 text-xs"
                >
                  {eventLabel(event)} · {formatDayShort(dayKeyOf(start, ownerZone))}{' '}
                  {formatTime(start, ownerZone)}
                  {activeCalendars.length > 1 && owner ? ` · ${owner.name}` : ''}
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Another day or view fades in instead of jumping (Fase 3b). */}
        <div key={`${view}:${firstDay}`} className="motion-fade">
          {view === 'list' ? (
            <DayList
              calendars={shownCalendars}
              events={shownEvents}
              dayKey={anchor}
              now={now}
              onOpenEvent={openEvent}
              eventActions={eventActions}
            />
          ) : (
            <TimeGrid
              columns={columns}
              events={shownEvents}
              calendarsById={calendarsById}
              range={range}
              now={now}
              hourPx={hourPx}
              canBook={canBook}
              onPickSlot={openSlot}
              onPickRange={openRange}
              onOpenEvent={openEvent}
              eventActions={eventActions}
              onMoveEvent={moveEvent}
              onOpenColumn={
                view === 'week'
                  ? openColumnDay
                  : view === 'team' && teamCalendars.length > 1
                    ? openColumnWeek
                    : undefined
              }
              googleBusy={googleBusy}
            />
          )}
        </div>

        {/* Tasks due on these days (C1), beside the appointments. */}
        <div data-print="hide">
          <AgendaTasks firstDay={firstDay} dayCount={dayCount} />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-muted-foreground">
          {/* The how-to stays folded until asked for (Fase 3b). */}
          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={toggleDicas}
              aria-expanded={dicas}
              className="flex items-center gap-1 hover:text-foreground"
            >
              <ChevronRight className={cn('size-3 transition-transform duration-200', dicas && 'rotate-90')} />
              Como usar
            </button>
            {dicas ? (
              <p className="motion-enter mt-1">
                {view === 'list'
                  ? 'Clique em um horário para abrir.'
                  : canBook
                    ? `Clique em um horário vazio para marcar, ou arraste para marcar de um horário a outro. Arraste um agendamento para remarcar${view === 'team' && teamCalendars.length > 1 ? ' ou passar para outro profissional' : ''}, ou puxe a borda de baixo para mudar a duração.`
                    : 'A área mais escura fica fora do horário de atendimento.'}
              </p>
            ) : null}
          </div>
          <label className="flex cursor-pointer items-center gap-2">
            <Switch
              checked={showCancelled}
              onCheckedChange={setShowCancelled}
              aria-label="Mostrar cancelados"
            />
            Mostrar cancelados
          </label>
        </div>
      </div>

      {/* Only on paper: "Imprimir o dia". */}
      {view !== 'week' ? (
        <AgendaPrint
          calendars={teamCalendars}
          hoursByCalendar={hoursByCalendar}
          events={events}
          dayKey={anchor}
          step={Math.min(30, ...teamCalendars.map((c) => startStep(c)))}
          now={now}
        />
      ) : null}

      <EventDialog
        seed={seed}
        onClose={() => setSeed(null)}
        // The event's own agenda stays selectable even if archived since.
        calendars={
          seed?.event && !activeCalendars.some((c) => c.id === seed.event?.calendar_id)
            ? allCalendars.filter((c) => c.is_active || c.id === seed.event?.calendar_id)
            : activeCalendars
        }
        hoursByCalendar={hoursByCalendar}
        googleBusy={googleBusy}
        accountId={accountId}
        canBook={canBook}
        onSave={saveFromDialog}
        onDelete={async (id) => {
          const error = await store.deleteEvent(id);
          if (!error) await reloadEvents();
          return error;
        }}
        onCreateSeries={teamAgenda ? createSeries : undefined}
        onRepeatEvent={teamAgenda ? repeatExisting : undefined}
        onSeriesApply={teamAgenda ? applySeriesFromDialog : undefined}
        seriesById={seriesById}
      />

      <RescheduleDialog
        prompt={reschedule}
        calendarsById={calendarsById}
        onClose={() => setReschedule(null)}
        onSend={async (eventId, text) => {
          const outcome = await store.sendReschedule(eventId, text);
          await reloadEvents();
          return outcome;
        }}
        onUndo={async (prompt) => {
          const before = {
            ...prompt.event,
            calendar_id: prompt.previousCalendarId,
            starts_at: prompt.previousStartsAt,
            ends_at: new Date(
              new Date(prompt.previousStartsAt).getTime() +
                (new Date(prompt.event.ends_at).getTime() - new Date(prompt.event.starts_at).getTime()),
            ).toISOString(),
          };
          return undoMove(before);
        }}
      />

      <MoveScopeDialog
        pending={scopeMove}
        series={scopeMove?.event.series_id ? (seriesById[scopeMove.event.series_id] ?? null) : null}
        onClose={() => setScopeMove(null)}
        onChoose={(scope) => {
          const chosen = scopeMove;
          setScopeMove(null);
          if (chosen) void applyMove(chosen.event, chosen.move, scope);
        }}
      />

      <FreeSlotsDialog
        open={slotsOpen}
        onClose={() => setSlotsOpen(false)}
        calendars={activeCalendars}
        hoursByCalendar={hoursByCalendar}
        initialCalendarId={shownCalendars[0]?.id ?? null}
        loadBusy={loadBusy}
        canBook={canBook}
        onPick={pickFreeSlot}
      />

      {calendarsDialog}
    </div>
  );
}

/** A dragged occurrence of a repeating appointment: only it, or the next ones too? */
function MoveScopeDialog({
  pending,
  series,
  onClose,
  onChoose,
}: {
  pending: { event: AgendaEvent; move: EventMove } | null;
  series: AgendaSeries | null;
  onClose: () => void;
  onChoose: (scope: 'this' | 'following') => void;
}) {
  return (
    <Dialog open={pending !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Mudar só este ou os próximos também?</DialogTitle>
          <DialogDescription>
            {series ? `Este horário se repete ${describeSeries(series)}. ` : 'Este horário se repete. '}
            Os que já aconteceram ficam como estão.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Voltar
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onChoose('following')}>
            Este e os próximos
          </Button>
          <Button type="button" size="sm" onClick={() => onChoose('this')}>
            Só este
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Notice({
  title,
  body,
  children,
}: {
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="surface mx-auto mt-6 flex max-w-md flex-col items-center gap-3 rounded-3xl px-6 py-10 text-center">
      <span className="flex size-11 items-center justify-center rounded-full bg-primary/10">
        <CalendarDays className="size-5 text-primary" />
      </span>
      <h2 className="text-base font-medium">{title}</h2>
      <p className="text-sm text-muted-foreground">{body}</p>
      {children}
    </div>
  );
}
