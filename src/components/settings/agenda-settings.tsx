'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, Loader2, Settings2 } from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import { CalendarAvatar } from '@/components/agenda/calendar-avatar';
import { CalendarsDialog } from '@/components/agenda/calendars-dialog';
import { useAuth } from '@/hooks/use-auth';
import { useCan } from '@/hooks/use-can';
import { startStep } from '@/lib/agenda/layout';
import type { HoursRow } from '@/lib/agenda/slots';
import { formatDuration } from '@/lib/agenda/status';
import {
  createSupabaseAgendaStore,
  type CalendarsResult,
  type TemplateOption,
} from '@/lib/agenda/store';
import { createClient } from '@/lib/supabase/client';
import type { AgendaCalendar } from '@/types';

import { SettingsPanelHead } from './settings-panel-head';

const RESCHEDULE_LABEL = {
  ask: 'pergunta antes de avisar ao remarcar',
  auto: 'avisa sozinho ao remarcar',
  off: 'não avisa ao remarcar',
} as const;

/** One line about an agenda: how long, where times start, what it tells. */
export function agendaSummary(calendar: AgendaCalendar, teamAgenda: boolean): string {
  const parts = [`Atendimentos de ${formatDuration(calendar.slot_minutes)}`];
  if (teamAgenda) {
    const step = startStep(calendar);
    if (step !== calendar.slot_minutes) {
      parts.push(step === 60 ? 'horários na hora cheia' : `horários a cada ${formatDuration(step)}`);
    }
  }
  if (calendar.confirm_enabled) parts.push('confirma ao marcar');
  if (calendar.reminder_enabled) parts.push(`lembra ${calendar.reminder_hours}h antes`);
  if (teamAgenda && calendar.reschedule_mode) parts.push(RESCHEDULE_LABEL[calendar.reschedule_mode]);
  return parts.join(' · ');
}

/**
 * Configurações › Agenda: the agendas of the CRM at a glance — default
 * length, where free times start, what the customer is told — and the
 * same form the Agenda screen opens. Linking Google Agenda stays on
 * the Agenda screen, where the professionals' calendars are.
 */
export function AgendaSettings() {
  const { user, accountId } = useAuth();
  const canManage = useCan('edit-settings');
  const store = useMemo(
    () => (accountId ? createSupabaseAgendaStore(createClient(), accountId, user?.id ?? null) : null),
    [accountId, user?.id],
  );
  const [data, setData] = useState<CalendarsResult | null>(null);
  const [open, setOpen] = useState<string | 'list' | null>(null);
  const [templates, setTemplates] = useState<TemplateOption[]>([]);

  const reload = useCallback(async () => {
    if (store) setData(await store.loadCalendars());
  }, [store]);

  useEffect(() => {
    if (!store) return;
    let cancelled = false;
    void store.loadCalendars().then((result) => {
      if (!cancelled) setData(result);
    });
    return () => {
      cancelled = true;
    };
  }, [store]);

  useEffect(() => {
    if (!open || !store) return;
    let cancelled = false;
    void store.loadTemplates().then((rows) => {
      if (!cancelled) setTemplates(rows);
    });
    return () => {
      cancelled = true;
    };
  }, [open, store]);

  const calendars = data?.status === 'ready' ? data.calendars : [];
  const hoursByCalendar = useMemo(() => {
    const map: Record<string, HoursRow[]> = {};
    if (data?.status === 'ready') {
      for (const row of data.hours) (map[row.calendar_id] ??= []).push(row);
    }
    return map;
  }, [data]);
  const teamAgenda = data?.status === 'ready' && !!store?.supportsTeamAgenda();
  const calendarPhoto = data?.status === 'ready' && !!store?.supportsCalendarPhoto();
  const calendarCapacity = data?.status === 'ready' && !!store?.supportsCapacity();

  const head = (
    <SettingsPanelHead
      title="Agenda"
      description="Uma agenda para cada profissional, sala ou serviço. Aqui ficam a duração padrão de cada atendimento, quando os horários começam e o que o cliente recebe ao marcar, ao remarcar e antes do horário."
      action={
        <Link href="/agenda" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          <CalendarDays className="size-3.5" />
          Abrir a agenda
        </Link>
      }
    />
  );

  if (!store || data === null) {
    return (
      <div>
        {head}
        <Loader2 className="size-5 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (data.status !== 'ready') {
    return (
      <div>
        {head}
        <p className="text-sm text-muted-foreground">
          {data.status === 'unavailable'
            ? 'A agenda ainda não está disponível neste servidor.'
            : 'Não consegui carregar as agendas. Recarregue a página.'}
        </p>
      </div>
    );
  }

  return (
    <div>
      {head}
      {calendars.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhuma agenda ainda.</p>
      ) : (
        <ul className="grid gap-2">
          {calendars.map((calendar) => (
            <li
              key={calendar.id}
              className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
            >
              <CalendarAvatar calendar={calendar} size="md" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">
                  {calendar.name}
                  {calendar.is_active ? '' : ' (arquivada)'}
                </p>
                <p className="text-xs text-muted-foreground">{agendaSummary(calendar, teamAgenda)}</p>
              </div>
              {canManage ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(calendar.id)}>
                  <Settings2 className="size-3.5" />
                  Configurar
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canManage ? (
        <Button type="button" size="sm" className="mt-3" onClick={() => setOpen('list')}>
          {calendars.length === 0 ? 'Criar a primeira agenda' : 'Todas as agendas'}
        </Button>
      ) : (
        <p className="mt-3 text-xs text-muted-foreground">Só administradores mudam as agendas.</p>
      )}

      <CalendarsDialog
        open={open !== null}
        onClose={() => setOpen(null)}
        calendars={calendars}
        hoursByCalendar={hoursByCalendar}
        templates={templates}
        google={null}
        initialEditing={open && open !== 'list' ? open : null}
        teamAgenda={teamAgenda}
        calendarPhoto={calendarPhoto}
        calendarCapacity={calendarCapacity}
        onSave={async (values, hours, id) => {
          const error = await store.saveCalendar(values, hours, id);
          await reload();
          return error;
        }}
        onSetActive={async (id, active) => {
          const error = await store.setCalendarActive(id, active);
          if (!error) await reload();
          return error;
        }}
        onDelete={async (id) => {
          const error = await store.deleteCalendar(id);
          if (!error) await reload();
          return error;
        }}
      />
    </div>
  );
}
