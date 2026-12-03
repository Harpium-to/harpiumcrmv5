'use client';

import { useState } from 'react';
import { Loader2, MessageCircle, Undo2 } from 'lucide-react';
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
import { Textarea } from '@/components/ui/textarea';
import {
  DEFAULT_RESCHEDULE_TEXT,
  messageVars,
  renderMessage,
  withRepeat,
} from '@/lib/agenda/message-text';
import type { RescheduleOutcome } from '@/lib/agenda/store';
import { dayKeyOf, formatDayShort, formatTime } from '@/lib/agenda/time';
import type { AgendaCalendar, AgendaEvent } from '@/types';

/** An appointment was just moved on an agenda that asks before telling (089). */
export interface ReschedulePrompt {
  /** Changes whenever the dialog should start over. */
  key: string;
  /** The appointment as it is now: the one the customer is told about. */
  event: AgendaEvent;
  /** Where it was. */
  previousStartsAt: string;
  previousCalendarId: string;
  /** The agenda it is on now. */
  calendar: AgendaCalendar;
  /** Moved with the rest of its series: how it repeats now. */
  repeatText?: string | null;
  /** Only this one moved, so the move can still be taken back. */
  canUndo: boolean;
}

interface RescheduleDialogProps {
  prompt: ReschedulePrompt | null;
  calendarsById: Record<string, AgendaCalendar>;
  onClose: () => void;
  onSend: (eventId: string, text: string) => Promise<RescheduleOutcome>;
  /** Put it back where it was. True when that worked. */
  onUndo: (prompt: ReschedulePrompt) => Promise<boolean>;
}

export function RescheduleDialog({ prompt, onClose, ...rest }: RescheduleDialogProps) {
  return (
    <Dialog open={prompt !== null} onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="sm:max-w-md">
        {prompt ? <RescheduleForm key={prompt.key} prompt={prompt} onClose={onClose} {...rest} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** "ter, 9 dez às 10:00". */
function when(iso: string, zone: string): string {
  const date = new Date(iso);
  return `${formatDayShort(dayKeyOf(date, zone))} às ${formatTime(date, zone)}`;
}

function RescheduleForm({
  prompt,
  calendarsById,
  onClose,
  onSend,
  onUndo,
}: Omit<RescheduleDialogProps, 'prompt'> & { prompt: ReschedulePrompt }) {
  const { event, calendar } = prompt;
  const zone = calendar.timezone;
  const name = event.contact?.name?.trim() || event.contact?.phone || 'o cliente';
  const firstName = name.split(/\s+/)[0];
  const [text, setText] = useState(() =>
    renderMessage(
      withRepeat(calendar.reschedule_text?.trim() || DEFAULT_RESCHEDULE_TEXT, prompt.repeatText),
      messageVars({
        contactName: event.contact?.name,
        calendarName: calendar.name,
        startsAt: event.starts_at,
        timezone: zone,
        previousStartsAt: prompt.previousStartsAt,
        repeticao: prompt.repeatText,
      }),
    ),
  );
  const [busy, setBusy] = useState<'send' | 'undo' | null>(null);
  const previousCalendar = calendarsById[prompt.previousCalendarId];
  const otherAgenda = prompt.previousCalendarId !== calendar.id;

  async function send() {
    if (!text.trim()) {
      toast.error('Escreva a mensagem.');
      return;
    }
    setBusy('send');
    const outcome = await onSend(event.id, text.trim());
    setBusy(null);
    if (outcome === 'sent') toast.success(`Aviso enviado para ${firstName} no WhatsApp.`);
    else if (outcome === 'failed')
      toast.error('O aviso não foi entregue. O motivo aparece no agendamento.');
    else if (outcome === 'none')
      toast('Nada foi enviado: o horário já passou, ou o cliente já tinha sido avisado.');
    else {
      toast.error('Sem conexão com o servidor. Tente de novo.');
      return;
    }
    onClose();
  }

  async function undo() {
    setBusy('undo');
    const ok = await onUndo(prompt);
    setBusy(null);
    if (ok) onClose();
  }

  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Avisar {firstName} da remarcação?</DialogTitle>
        <DialogDescription>
          {when(prompt.previousStartsAt, previousCalendar?.timezone ?? zone)}
          {otherAgenda && previousCalendar ? ` com ${previousCalendar.name}` : ''} →{' '}
          <span className="font-medium text-foreground">
            {when(event.starts_at, zone)}
            {otherAgenda ? ` com ${calendar.name}` : ''}
          </span>
          {prompt.repeatText ? ', e os próximos também.' : '.'}
        </DialogDescription>
      </DialogHeader>

      <Textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={1000}
        rows={4}
        aria-label="Mensagem para o cliente"
        className="bg-muted border-border text-foreground"
      />
      {calendar.reschedule_template ? (
        <p className="-mt-2 text-xs text-muted-foreground">
          Na API oficial, se o cliente não escreveu nas últimas 24 horas, vai o modelo aprovado{' '}
          {calendar.reschedule_template} no lugar deste texto.
        </p>
      ) : null}

      <DialogFooter className="flex-wrap gap-2 sm:justify-between">
        {prompt.canUndo ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onClick={() => void undo()}
            className="text-muted-foreground"
          >
            {busy === 'undo' ? <Loader2 className="size-3.5 animate-spin" /> : <Undo2 className="size-3.5" />}
            Desfazer remarcação
          </Button>
        ) : (
          <span />
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={onClose}>
            Não avisar
          </Button>
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => void send()}>
            {busy === 'send' ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <MessageCircle className="size-3.5" />
            )}
            Avisar no WhatsApp
          </Button>
        </div>
      </DialogFooter>
    </div>
  );
}
