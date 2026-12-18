'use client';

import { useState } from 'react';
import Link from 'next/link';
import { CalendarCheck, CalendarPlus, ExternalLink, Loader2, Repeat, Trash2 } from 'lucide-react';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { withinHours, type HoursRow } from '@/lib/agenda/slots';
import {
  describeAgendaError,
  EVENT_STATUS_LABEL,
  EVENT_STATUS_STEPS,
  formatDuration,
  SLOT_OPTIONS,
} from '@/lib/agenda/status';
import {
  describeRule,
  describeSeries,
  nextRuleDay,
  presetRule,
  type RepeatPreset,
  type RepeatRule,
} from '@/lib/agenda/recurrence';
import type {
  EventWrite,
  SeriesAction,
  SeriesInput,
  SeriesPatch,
  SeriesScope,
  WriteError,
} from '@/lib/agenda/store';
import { googleCalendarUrl } from '@/lib/tasks/calendar';
import {
  formatDayAndMonth,
  formatDayShort,
  formatTime,
  fromLocalInput,
  dayKeyOf,
  parseClock,
  toLocalInput,
  weekdayOf,
  weekdayShort,
} from '@/lib/agenda/time';
import type {
  AgendaCalendar,
  AgendaEvent,
  AgendaEventKind,
  AgendaEventStatus,
  AgendaSeries,
  GoogleBusyBlock,
} from '@/types';

import { ContactPicker, type PickedContact } from './contact-picker';
import { OptionSelect } from './option-select';

/** What the dialog opens with: an existing event, or a slot to fill. */
export interface EventSeed {
  /** Changes whenever the dialog should start over — it is the form's key. */
  key: string;
  event?: AgendaEvent;
  calendarId: string;
  kind: AgendaEventKind;
  start: Date;
  /** Blocks only; appointments take the agenda's slot length. */
  end?: Date;
  /** How long a new appointment lasts (dragged across the grid); else the agenda's default. */
  duration?: number;
  /** Booking from a contact's record or conversation: already chosen. */
  contact?: PickedContact;
  /** "Repetir…" from the right-click menu: an existing appointment opens on "Repetir". */
  repeat?: boolean;
}

/**
 * What saving answered: an error, null (saved — the form says so),
 * 'quiet' (saved, and the caller says what happened: a move it tells
 * the customer about, a repeat it created) or 'stay' (nothing saved,
 * the caller already said why; the form stays open).
 */
export type SaveOutcome = WriteError | 'quiet' | 'stay';

interface EventDialogProps {
  seed: EventSeed | null;
  onClose: () => void;
  calendars: AgendaCalendar[];
  hoursByCalendar: Record<string, HoursRow[]>;
  /** Busy in the professionals' Google Agenda (071): booking over it warns. */
  googleBusy?: GoogleBusyBlock[];
  accountId: string | null;
  /** Viewers open an event to read it; nothing is editable. */
  canBook: boolean;
  onSave: (payload: EventWrite, id?: string) => Promise<SaveOutcome>;
  onDelete: (id: string) => Promise<WriteError>;
  /** Repeating appointments (089): offered when this is given. */
  onCreateSeries?: (input: SeriesInput) => Promise<SaveOutcome>;
  /**
   * Repeating an appointment that already exists (it stays as the first
   * time; `input` starts on the next day): offered when this is given.
   */
  onRepeatEvent?: (event: AgendaEvent, input: SeriesInput) => Promise<SaveOutcome>;
  /** "Este e os próximos" / "Todos" of a series (089). */
  onSeriesApply?: (
    event: AgendaEvent,
    scope: SeriesScope,
    action: SeriesAction,
    patch: SeriesPatch,
  ) => Promise<SaveOutcome>;
  /** The rules of the series on screen, by id, for "Repete toda segunda às 06:00". */
  seriesById?: Record<string, AgendaSeries>;
}

const WEEKDAY_INITIALS = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function EventDialog({ seed, onClose, ...rest }: EventDialogProps) {
  return (
    <Dialog open={seed !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-h-[calc(100vh-2rem)] overflow-y-auto sm:max-w-md">
        {/* Keyed by the seed so opening another slot starts a fresh form. */}
        {seed ? <EventForm key={seed.key} seed={seed} onClose={onClose} {...rest} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EventForm({
  seed,
  onClose,
  calendars,
  hoursByCalendar,
  googleBusy = [],
  accountId,
  canBook,
  onSave,
  onDelete,
  onCreateSeries,
  onRepeatEvent,
  onSeriesApply,
  seriesById = {},
}: EventDialogProps & { seed: EventSeed }) {
  const editing = seed.event;
  const seedCalendar = calendars.find((c) => c.id === seed.calendarId);
  const seedZone = seedCalendar?.timezone ?? 'America/Sao_Paulo';

  const [calendarId, setCalendarId] = useState(seed.calendarId);
  const [kind, setKind] = useState<AgendaEventKind>(seed.kind);
  const [contact, setContact] = useState<PickedContact | null>(
    editing?.contact ?? seed.contact ?? null,
  );
  const [notify, setNotify] = useState(editing?.notify ?? true);
  const [title, setTitle] = useState(editing?.title ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [startLocal, setStartLocal] = useState(toLocalInput(seed.start, seedZone));
  const [duration, setDuration] = useState(() => {
    if (editing) {
      const ms = new Date(editing.ends_at).getTime() - new Date(editing.starts_at).getTime();
      return Math.max(5, Math.round(ms / 60000));
    }
    return seed.duration ?? seedCalendar?.slot_minutes ?? 30;
  });
  const [endLocal, setEndLocal] = useState(() =>
    toLocalInput(
      seed.end ?? new Date(seed.start.getTime() + 60 * 60000),
      seedZone,
    ),
  );
  const [status, setStatus] = useState<AgendaEventStatus>(editing?.status ?? 'scheduled');
  const [busy, setBusy] = useState<'save' | 'cancel' | 'delete' | null>(null);
  // Repeating (089), for a new appointment or one on its own.
  const [repeat, setRepeat] = useState<RepeatPreset>(seed.repeat ? 'weekly' : 'none');
  const [customDays, setCustomDays] = useState<number[]>(() => [
    weekdayOf(dayKeyOf(seed.start, seedZone)),
  ]);
  const [customInterval, setCustomInterval] = useState(1);
  const [ends, setEnds] = useState<'never' | 'until' | 'count'>('never');
  const [untilDay, setUntilDay] = useState('');
  const [times, setTimes] = useState(10);
  // An occurrence of a series: which ones a change, a cancel or a delete is for.
  const [askScope, setAskScope] = useState<
    { action: 'save' | 'cancel' | 'delete'; status: AgendaEventStatus } | null
  >(null);
  const series = editing?.series_id ? (seriesById[editing.series_id] ?? null) : null;

  const calendar = calendars.find((c) => c.id === calendarId) ?? seedCalendar;
  const zone = calendar?.timezone ?? seedZone;
  const block = kind === 'block';
  const cancelled = editing?.status === 'cancelled';
  // Reserved by an AI agent that may not book on its own (067).
  const awaiting = editing?.status === 'pending';
  const readOnly = !canBook;

  const durationOptions = [...new Set([...SLOT_OPTIONS, calendar?.slot_minutes ?? 30, duration])]
    .sort((a, b) => a - b)
    .map((m) => ({ value: String(m), label: formatDuration(m) }));

  // Booking outside the opening hours is allowed, but worth saying.
  const startDay = startLocal.slice(0, 10);
  const startMinute = parseClock(startLocal.slice(11));
  const outsideHours =
    !block &&
    startLocal.length >= 16 &&
    !withinHours(hoursByCalendar[calendarId] ?? [], startDay, startMinute, startMinute + duration);

  // Busy in the professional's Google Agenda (071): allowed, but said.
  const pickedStart = startLocal.length >= 16 ? fromLocalInput(startLocal, zone) : null;
  const pickedEnd = pickedStart
    ? block
      ? fromLocalInput(endLocal, zone)
      : new Date(pickedStart.getTime() + duration * 60000)
    : null;
  const overGoogle =
    !cancelled &&
    !!pickedStart &&
    !!pickedEnd &&
    googleBusy.some(
      (b) =>
        b.calendar_id === calendarId &&
        new Date(b.starts_at) < pickedEnd &&
        new Date(b.ends_at) > pickedStart,
    );

  // An appointment that exists and is not in a series yet can start repeating.
  const repeatsExisting =
    !!editing && !editing.series_id && !block && !cancelled && !awaiting && !readOnly && !!onRepeatEvent;
  const canRepeat = (!editing && !block && !!onCreateSeries) || repeatsExisting;
  const repeatRule: RepeatRule | null =
    repeat === 'none' || startLocal.length < 16
      ? null
      : repeat === 'custom'
        ? {
            freq: 'weekly',
            interval: customInterval,
            weekdays: customDays.length > 0 ? customDays : [weekdayOf(startDay)],
            until: null,
            count: null,
          }
        : presetRule(repeat, startDay);
  const repeatOptions =
    startLocal.length >= 16
      ? [
          { value: 'none', label: 'Não se repete' },
          ...(['weekly', 'biweekly', 'monthly'] as const).map((preset) => ({
            value: preset,
            label: capitalize(describeRule(presetRule(preset, startDay), startDay, startMinute)),
          })),
          { value: 'custom', label: 'Personalizar…' },
        ]
      : [{ value: 'none', label: 'Não se repete' }];
  // Repeating an existing one: the next day after it, where the new ones start.
  const nextDay = repeatsExisting && repeatRule ? nextRuleDay(repeatRule, startDay) : null;
  const repeatSummary = repeatRule
    ? `${capitalize(describeRule(repeatRule, startDay, startMinute))}${
        ends === 'until' && /^\d{4}-\d{2}-\d{2}$/.test(untilDay)
          ? `, até ${formatDayAndMonth(untilDay)}`
          : ends === 'count'
            ? `, ${times} vezes`
            : ''
      }.${
        ends === 'never'
          ? ' Ficam marcadas as próximas 12 semanas, e o CRM vai marcando as seguintes.'
          : ''
      }${
        repeatsExisting
          ? nextDay
            ? ` Este horário fica como o primeiro${ends === 'count' ? ' (conta nas vezes)' : ''}; o próximo é ${formatDayAndMonth(nextDay)}.`
            : ' Não sobra nenhum dia depois deste: confira até quando vai.'
          : ''
      } Um dia que já estiver ocupado fica de fora: você vê quais antes de confirmar.`
    : '';

  function buildSeries(): SeriesInput | string {
    if (!calendar || !repeatRule) return 'Escolha uma agenda.';
    if (startLocal.length < 16) return 'Informe quando começa.';
    if (!contact && !title.trim()) return 'Escolha um contato ou escreva um título.';
    if (ends === 'until' && (!/^\d{4}-\d{2}-\d{2}$/.test(untilDay) || untilDay < startDay)) {
      return 'Escolha até quando repete (depois do primeiro dia).';
    }
    if (ends === 'count' && (!Number.isInteger(times) || times < 2 || times > 500)) {
      return 'Quantas vezes: de 2 a 500.';
    }
    if (repeatsExisting && !nextDay) {
      return 'Essa repetição não tem nenhum dia depois deste. Confira até quando vai.';
    }
    return {
      calendar_id: calendar.id,
      contact_id: contact?.id ?? null,
      title: title.trim() || null,
      notes: notes.trim() || null,
      notify,
      status: 'scheduled',
      freq: repeatRule.freq,
      interval_count: repeatRule.interval,
      weekdays: repeatRule.freq === 'weekly' ? repeatRule.weekdays : [],
      // An existing appointment is the first time: the series starts after it.
      start_date: repeatsExisting && nextDay ? nextDay : startDay,
      start_time: startLocal.slice(11, 16),
      duration_minutes: duration,
      until_date: ends === 'until' ? untilDay : null,
      max_count: ends === 'count' ? (repeatsExisting ? times - 1 : times) : null,
    };
  }

  /** What a change to this occurrence would also change in the series. */
  function seriesPatch(payload: EventWrite): SeriesPatch | null {
    if (!editing) return null;
    const patch: SeriesPatch = {};
    const delta = Math.round(
      (new Date(payload.starts_at).getTime() - new Date(editing.starts_at).getTime()) / 60000,
    );
    const before = Math.round(
      (new Date(editing.ends_at).getTime() - new Date(editing.starts_at).getTime()) / 60000,
    );
    const after = Math.round(
      (new Date(payload.ends_at).getTime() - new Date(payload.starts_at).getTime()) / 60000,
    );
    if (delta !== 0) patch.delta_minutes = delta;
    if (after !== before) patch.duration_minutes = after;
    if (payload.calendar_id !== editing.calendar_id) patch.calendar_id = payload.calendar_id;
    if ((payload.title ?? null) !== (editing.title ?? null)) patch.title = payload.title;
    if ((payload.notes ?? null) !== (editing.notes ?? null)) patch.notes = payload.notes;
    if ((payload.contact_id ?? null) !== (editing.contact_id ?? null)) patch.contact_id = payload.contact_id;
    if (payload.notify !== editing.notify) patch.notify = payload.notify;
    return Object.keys(patch).length > 0 ? patch : null;
  }

  function build(nextStatus: AgendaEventStatus): EventWrite | string {
    if (!calendar) return 'Escolha uma agenda.';
    const start = fromLocalInput(startLocal, zone);
    if (!start) return 'Informe quando começa.';
    const end = block
      ? fromLocalInput(endLocal, zone)
      : new Date(start.getTime() + duration * 60000);
    if (!end) return 'Informe quando termina.';
    if (end <= start) return 'O fim precisa ser depois do início.';
    if (!block && !contact && !title.trim()) {
      return 'Escolha um contato ou escreva um título.';
    }
    return {
      calendar_id: calendar.id,
      kind,
      contact_id: block ? null : (contact?.id ?? null),
      title: title.trim() || null,
      notes: notes.trim() || null,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      status: block ? 'scheduled' : nextStatus,
      notify,
    };
  }

  async function save(
    nextStatus: AgendaEventStatus,
    action: 'save' | 'cancel',
    scope: SeriesScope | 'this' | null = null,
  ) {
    if (repeatsExisting && editing && repeatRule && action === 'save') {
      const input = buildSeries();
      const payload = build(nextStatus);
      if (typeof input === 'string') {
        toast.error(input);
        return;
      }
      if (typeof payload === 'string') {
        toast.error(payload);
        return;
      }
      setBusy('save');
      // Its own changes first (a new time moves the whole repetition with it).
      const saved = await onSave(payload, editing.id);
      if (saved && saved !== 'quiet') {
        setBusy(null);
        if (saved !== 'stay') toast.error(describeAgendaError(saved, 'Não consegui salvar.'));
        return;
      }
      const outcome = await onRepeatEvent!(editing, input);
      setBusy(null);
      if (outcome === 'stay') return;
      if (outcome && outcome !== 'quiet') {
        toast.error(describeAgendaError(outcome, 'Não consegui criar a repetição.'));
        return;
      }
      if (outcome !== 'quiet') toast.success('Repetição criada.');
      onClose();
      return;
    }
    if (!editing && canRepeat && repeatRule && action === 'save') {
      const input = buildSeries();
      if (typeof input === 'string') {
        toast.error(input);
        return;
      }
      setBusy('save');
      const outcome = await onCreateSeries!(input);
      setBusy(null);
      if (outcome === 'stay') return;
      if (outcome && outcome !== 'quiet') {
        toast.error(describeAgendaError(outcome, 'Não consegui marcar.'));
        return;
      }
      if (outcome !== 'quiet') toast.success('Horários marcados.');
      onClose();
      return;
    }
    const payload = build(nextStatus);
    if (typeof payload === 'string') {
      toast.error(payload);
      return;
    }
    // An occurrence of a series: ask which ones, when the change is one
    // the others could share (a new status is this one's alone).
    if (editing?.series_id && onSeriesApply && scope === null && !awaiting && !cancelled) {
      if (action === 'cancel' || seriesPatch(payload)) {
        setAskScope({ action, status: nextStatus });
        return;
      }
    }
    setBusy(action);
    let outcome: SaveOutcome;
    if (editing && scope && scope !== 'this') {
      outcome = await onSeriesApply!(
        editing,
        scope,
        action === 'cancel' ? 'cancel' : 'update',
        action === 'cancel' ? {} : (seriesPatch(payload) ?? {}),
      );
    } else {
      outcome = await onSave(payload, editing?.id);
    }
    setBusy(null);
    if (outcome === 'stay') return;
    if (outcome && outcome !== 'quiet') {
      toast.error(describeAgendaError(outcome, 'Não consegui salvar.'));
      return;
    }
    if (outcome === 'quiet') {
      onClose();
      return;
    }
    toast.success(
      awaiting
        ? action === 'cancel'
          ? 'Reserva recusada. O horário ficou livre.'
          : 'Agendamento aprovado. O cliente recebe a confirmação.'
        : action === 'cancel'
        ? 'Agendamento cancelado. O horário ficou livre.'
        : block
          ? 'Horário bloqueado.'
          : editing
            ? 'Agendamento atualizado.'
            : 'Agendamento marcado.',
    );
    onClose();
  }

  async function remove(scope: SeriesScope | 'this' | null = null) {
    if (!editing) return;
    if (editing.series_id && onSeriesApply && scope === null) {
      setAskScope({ action: 'delete', status: editing.status });
      return;
    }
    if (scope === null) {
      const question = block
        ? 'Remover este bloqueio? O horário volta a ficar livre.'
        : 'Apagar este agendamento de vez? Para manter o histórico, prefira cancelar.';
      if (!window.confirm(question)) return;
    }
    setBusy('delete');
    let error: WriteError = null;
    if (scope && scope !== 'this') {
      const outcome = await onSeriesApply!(editing, scope, 'delete', {});
      if (outcome === 'stay') {
        setBusy(null);
        return;
      }
      error = outcome === 'quiet' ? null : outcome;
    } else {
      error = await onDelete(editing.id);
    }
    setBusy(null);
    if (error) {
      toast.error(describeAgendaError(error, 'Não consegui apagar.'));
      return;
    }
    toast.success(block ? 'Bloqueio removido.' : 'Agendamento apagado.');
    onClose();
  }

  const fieldClass = 'bg-muted border-border text-foreground placeholder:text-muted-foreground';

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!readOnly) void save(cancelled || awaiting ? 'scheduled' : status, 'save');
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {editing
            ? block
              ? 'Bloqueio'
              : 'Agendamento'
            : block
              ? 'Bloquear horário'
              : 'Novo agendamento'}
        </DialogTitle>
        <DialogDescription>
          {block
            ? 'Férias, almoço, feriado: ninguém consegue marcar neste período.'
            : cancelled
              ? 'Este agendamento foi cancelado. Salvar marca de novo, se o horário ainda estiver livre.'
              : awaiting
                ? editing?.source === 'public'
                  ? 'Pedido feito pelo link público. O horário está reservado: aprove para confirmar, ou recuse para liberar.'
                  : 'O agente de IA reservou este horário e disse ao cliente que a equipe confirma. Aprove para confirmar, ou recuse para liberar o horário.'
                : 'O horário fica reservado nesta agenda.'}
        </DialogDescription>
      </DialogHeader>

      {/* Appointment or block — only chosen when creating. */}
      {!editing ? (
        <div className="pill-track w-fit" role="tablist" aria-label="Tipo">
          {(
            [
              ['appointment', 'Agendamento'],
              ['block', 'Bloqueio'],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={kind === value}
              data-active={kind === value}
              onClick={() => setKind(value)}
              className="pill"
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}

      <div className="grid gap-1.5">
        <Label className="text-muted-foreground">Agenda</Label>
        <OptionSelect
          ariaLabel="Agenda"
          value={calendarId}
          onChange={setCalendarId}
          disabled={readOnly}
          options={calendars.map((c) => ({ value: c.id, label: c.name, color: c.color, person: c }))}
        />
      </div>

      {block ? null : (
        <div className="grid gap-1.5">
          <Label className="text-muted-foreground">Contato</Label>
          <ContactPicker
            accountId={accountId}
            value={contact}
            onChange={setContact}
            disabled={readOnly}
          />
          {contact && editing ? (
            <Link
              href={`/contacts?contact=${contact.id}`}
              className="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
            >
              Abrir a ficha do contato <ExternalLink className="size-3" />
            </Link>
          ) : null}
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor="agenda-title" className="text-muted-foreground">
          {block ? 'Motivo' : 'Título'} <span className="text-xs">(opcional)</span>
        </Label>
        <Input
          id="agenda-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
          disabled={readOnly}
          placeholder={block ? 'Ex.: Férias, almoço, feriado' : 'Ex.: Consulta, retorno, avaliação'}
          className={fieldClass}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor="agenda-start" className="text-muted-foreground">
            Começa
          </Label>
          <Input
            id="agenda-start"
            type="datetime-local"
            value={startLocal}
            onChange={(e) => setStartLocal(e.target.value)}
            disabled={readOnly}
            required
            className={fieldClass}
          />
        </div>
        {block ? (
          <div className="grid gap-1.5">
            <Label htmlFor="agenda-end" className="text-muted-foreground">
              Termina
            </Label>
            <Input
              id="agenda-end"
              type="datetime-local"
              value={endLocal}
              onChange={(e) => setEndLocal(e.target.value)}
              disabled={readOnly}
              required
              className={fieldClass}
            />
          </div>
        ) : (
          <div className="grid min-w-0 gap-1.5">
            <Label className="text-muted-foreground">Duração</Label>
            <OptionSelect
              ariaLabel="Duração"
              value={String(duration)}
              onChange={(v) => setDuration(Number(v))}
              disabled={readOnly}
              options={durationOptions}
            />
          </div>
        )}
      </div>

      {canRepeat ? (
        <div className="grid gap-1.5">
          <Label className="text-muted-foreground">Repetir</Label>
          <OptionSelect
            ariaLabel="Repetir"
            value={repeat}
            onChange={(v) => setRepeat(v as RepeatPreset)}
            options={repeatOptions}
          />
          {repeat === 'custom' ? (
            <div className="grid gap-2 rounded-xl border border-border bg-card px-3 py-2.5">
              <div className="flex flex-wrap gap-1" role="group" aria-label="Dias da semana">
                {WEEKDAY_INITIALS.map((initial, index) => {
                  const weekday = index + 1;
                  const on = customDays.includes(weekday);
                  return (
                    <button
                      key={weekday}
                      type="button"
                      aria-label={weekdayShort(weekday)}
                      aria-pressed={on}
                      data-active={on}
                      onClick={() =>
                        setCustomDays((days) =>
                          on ? days.filter((d) => d !== weekday) : [...days, weekday].sort(),
                        )
                      }
                      className="chip size-8 justify-center p-0 text-xs"
                    >
                      {initial}
                    </button>
                  );
                })}
              </div>
              <OptionSelect
                ariaLabel="De quanto em quanto tempo"
                value={String(customInterval)}
                onChange={(v) => setCustomInterval(Number(v))}
                options={[1, 2, 3, 4].map((n) => ({
                  value: String(n),
                  label: n === 1 ? 'Toda semana' : `A cada ${n} semanas`,
                }))}
              />
            </div>
          ) : null}
          {repeatRule ? (
            <>
              <div className="grid grid-cols-2 gap-3">
                <OptionSelect
                  ariaLabel="Até quando"
                  value={ends}
                  onChange={(v) => setEnds(v as typeof ends)}
                  options={[
                    { value: 'never', label: 'Sem data para acabar' },
                    { value: 'until', label: 'Até uma data' },
                    { value: 'count', label: 'Um número de vezes' },
                  ]}
                />
                {ends === 'until' ? (
                  <Input
                    type="date"
                    aria-label="Até o dia"
                    value={untilDay}
                    min={startDay}
                    onChange={(e) => setUntilDay(e.target.value)}
                    className={fieldClass}
                  />
                ) : ends === 'count' ? (
                  <Input
                    type="number"
                    aria-label="Quantas vezes"
                    min={2}
                    max={500}
                    value={times}
                    onChange={(e) => setTimes(Number(e.target.value))}
                    className={fieldClass}
                  />
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">{repeatSummary}</p>
            </>
          ) : null}
        </div>
      ) : null}

      {editing?.series_id ? (
        <p className="inline-flex items-start gap-1.5 text-xs text-muted-foreground">
          <Repeat className="mt-0.5 size-3 shrink-0" />
          {series ? `Repete ${describeSeries(series)}.` : 'Faz parte de um horário que se repete.'}
        </p>
      ) : null}

      {overGoogle ? (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          Esse horário está ocupado no Google Agenda do profissional. Dá para marcar mesmo assim, como
          encaixe.
        </p>
      ) : null}

      {outsideHours ? (
        <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
          Fora do horário de atendimento desta agenda. Dá para marcar mesmo assim, como encaixe.
        </p>
      ) : null}

      {/* Only where there is something to send, and someone to send it to. */}
      {!block &&
      contact &&
      calendar &&
      (calendar.confirm_enabled ||
        calendar.reminder_enabled ||
        (calendar.reschedule_mode !== undefined && calendar.reschedule_mode !== 'off')) ? (
        <div className="grid gap-1.5 rounded-lg border border-border bg-card px-3 py-2.5">
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <Switch
              checked={notify}
              onCheckedChange={setNotify}
              disabled={readOnly}
              aria-label="Avisar o cliente pelo WhatsApp"
            />
            Avisar o cliente pelo WhatsApp
          </label>
          <p className="text-xs text-muted-foreground">
            {notify
              ? [
                  calendar.confirm_enabled ? 'confirmação ao salvar um horário novo' : null,
                  calendar.reminder_enabled
                    ? `lembrete ${calendar.reminder_hours}h antes`
                    : null,
                  calendar.reschedule_mode === 'auto'
                    ? 'aviso ao remarcar'
                    : calendar.reschedule_mode === 'ask'
                      ? 'aviso ao remarcar, se você quiser'
                      : null,
                ]
                  .filter(Boolean)
                  .join(' e ')
                  .replace(/^./, (c) => c.toUpperCase()) + '.'
              : 'Este cliente não recebe mensagens sobre este horário.'}
          </p>
          {editing ? (
            <MessageLog event={editing} zone={zone} />
          ) : null}
        </div>
      ) : null}

      {editing && !block && !cancelled && !awaiting ? (
        <div className="grid gap-1.5">
          <Label className="text-muted-foreground">Situação</Label>
          <div className="flex flex-wrap gap-1.5">
            {EVENT_STATUS_STEPS.map((step) => (
              <button
                key={step}
                type="button"
                disabled={readOnly}
                data-active={status === step}
                onClick={() => setStatus(step)}
                className="chip px-3 py-1.5 text-xs disabled:opacity-60"
              >
                {EVENT_STATUS_LABEL[step]}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid gap-1.5">
        <Label htmlFor="agenda-notes" className="text-muted-foreground">
          Observações <span className="text-xs">(opcional)</span>
        </Label>
        <Textarea
          id="agenda-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={2000}
          disabled={readOnly}
          className={fieldClass}
        />
      </div>

      {editing ? <GoogleSyncLine event={editing} /> : null}

      {editing && !block && !cancelled && calendar && !calendar.google_connection_id ? (
        // Google's own "new event" page, filled in: the person's
        // calendar, no access to their account (same as tasks, Fase 9).
        // Not offered when the agenda already writes to Google (069).
        <GoogleLink
          title={[contact?.name?.trim() || contact?.phone, title.trim()].filter(Boolean).join(' — ') || calendar.name}
          start={editing.starts_at}
          minutes={duration}
          details={[`Agenda: ${calendar.name}`, contact?.phone ? `WhatsApp: ${contact.phone}` : '']
            .filter(Boolean)
            .join('\n')}
        />
      ) : null}

      {readOnly ? (
        <p className="text-xs text-muted-foreground">
          Seu acesso é só de leitura: você vê a agenda, mas não marca nem altera.
        </p>
      ) : askScope ? (
        <div className="grid gap-2 rounded-xl border border-border bg-card px-3 py-3">
          <p className="text-sm font-medium">
            {askScope.action === 'delete'
              ? 'Apagar só este ou também os próximos?'
              : askScope.action === 'cancel'
                ? 'Cancelar só este ou também os próximos?'
                : 'Mudar só este ou os outros também?'}
          </p>
          <p className="text-xs text-muted-foreground">
            {series ? `Este horário se repete ${describeSeries(series)}. ` : ''}
            {askScope.action === 'save'
              ? 'Os que já aconteceram ficam como estão.'
              : 'Os anteriores ficam como estão, e o horário para de se repetir.'}
          </p>
          <div className="flex flex-wrap gap-2">
            {(
              [
                ['this', 'Só este'],
                ['following', 'Este e os próximos'],
                ...(askScope.action === 'save' ? [['all', 'Todos'] as const] : []),
              ] as const
            ).map(([scope, label]) => (
              <Button
                key={scope}
                type="button"
                size="sm"
                variant={scope === 'this' ? 'default' : 'outline'}
                disabled={busy !== null}
                onClick={() => {
                  const chosen = askScope;
                  setAskScope(null);
                  if (chosen.action === 'delete') void remove(scope);
                  else void save(chosen.status, chosen.action, scope);
                }}
              >
                {label}
              </Button>
            ))}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy !== null}
              onClick={() => setAskScope(null)}
            >
              Voltar
            </Button>
          </div>
        </div>
      ) : (
        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex gap-2">
            {editing ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy !== null}
                onClick={() => void remove()}
                className="text-muted-foreground hover:text-destructive"
              >
                {busy === 'delete' ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Trash2 className="size-3.5" />
                )}
                {block ? 'Remover bloqueio' : 'Apagar'}
              </Button>
            ) : null}
            {editing && !block && !cancelled ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null}
                onClick={() => void save('cancelled', 'cancel')}
              >
                {busy === 'cancel' ? <Loader2 className="size-3.5 animate-spin" /> : null}
                {awaiting ? 'Recusar' : 'Cancelar agendamento'}
              </Button>
            ) : null}
          </div>
          <Button type="submit" size="sm" disabled={busy !== null}>
            {busy === 'save' ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {editing
              ? cancelled
                ? 'Marcar de novo'
                : awaiting
                  ? 'Aprovar'
                  : 'Salvar'
              : block
                ? 'Bloquear'
                : 'Marcar'}
          </Button>
        </DialogFooter>
      )}
    </form>
  );
}

function GoogleLink(props: { title: string; start: string; minutes: number; details: string }) {
  const url = googleCalendarUrl(props);
  if (!url) return null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex w-fit items-center gap-1 text-xs text-primary hover:underline"
    >
      <CalendarPlus className="size-3" />
      Adicionar ao meu Google Agenda
    </a>
  );
}

/** Where this event stands in Google Agenda, when its agenda writes there (069). */
function GoogleSyncLine({ event }: { event: AgendaEvent }) {
  const state = event.google_sync_state;
  // Moved or deleted directly in Google (071): the CRM did not follow.
  if (event.google_remote_notice) {
    return (
      <p className="inline-flex items-start gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
        <CalendarCheck className="mt-0.5 size-3 shrink-0" />
        {event.google_remote_notice} O CRM não mudou nada: remarque ou cancele aqui, se for o caso.
        Salvar este agendamento põe o Google de volta como está no CRM.
      </p>
    );
  }
  if (!state) return null;
  const line =
    state === 'synced'
      ? { text: 'Está no Google Agenda do profissional.', failed: false }
      : state === 'error'
        ? {
            text: `Não foi para o Google Agenda: ${event.google_sync_error ?? 'erro desconhecido.'}`,
            failed: true,
          }
        : { text: 'Enviando para o Google Agenda…', failed: false };
  return (
    <p
      className={`inline-flex items-start gap-1.5 text-xs ${line.failed ? 'text-destructive' : 'text-muted-foreground'}`}
    >
      <CalendarCheck className="mt-0.5 size-3 shrink-0" />
      {line.text}
    </p>
  );
}

/** What already went (or failed to go) to the customer about this event. */
function MessageLog({ event, zone }: { event: AgendaEvent; zone: string }) {
  const when = (iso: string) => {
    const date = new Date(iso);
    return `${formatDayShort(dayKeyOf(date, zone))} às ${formatTime(date, zone)}`;
  };
  const lines: { text: string; failed: boolean }[] = [];
  if (event.previous_starts_at) {
    lines.push({ text: `Remarcado. Antes era ${when(event.previous_starts_at)}.`, failed: false });
    if (event.reschedule_notice_at) {
      lines.push(
        event.reschedule_notice_error
          ? { text: `O aviso de remarcação não foi entregue: ${event.reschedule_notice_error}`, failed: true }
          : { text: `Aviso de remarcação enviado ${when(event.reschedule_notice_at)}.`, failed: false },
      );
    }
  }
  if (event.confirmation_at) {
    lines.push(
      event.confirmation_error
        ? { text: `A confirmação não foi entregue: ${event.confirmation_error}`, failed: true }
        : { text: `Confirmação enviada ${when(event.confirmation_at)}.`, failed: false },
    );
  }
  if (event.reminder_at) {
    lines.push(
      event.reminder_error
        ? { text: `O lembrete não foi entregue: ${event.reminder_error}`, failed: true }
        : { text: `Lembrete enviado ${when(event.reminder_at)}.`, failed: false },
    );
  }
  if (lines.length === 0) return null;
  return (
    <ul className="grid gap-0.5 text-xs">
      {lines.map((line) => (
        <li key={line.text} className={line.failed ? 'text-destructive' : 'text-muted-foreground'}>
          {line.text}
        </li>
      ))}
    </ul>
  );
}
