/**
 * When a conversation last moved, the short way WhatsApp shows it:
 * "14:32" today, "ontem", a weekday inside the last week, a date after
 * that. "cerca de 5 horas" took half the row and said less.
 */
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function horaCurta(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return '';
  const days = Math.round((startOfDay(now) - startOfDay(when)) / 86_400_000);
  if (days <= 0) {
    return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
  }
  if (days === 1) return 'ontem';
  if (days < 7) return WEEKDAYS[when.getDay()];
  const date = `${String(when.getDate()).padStart(2, '0')}/${String(when.getMonth() + 1).padStart(2, '0')}`;
  return when.getFullYear() === now.getFullYear() ? date : `${date}/${String(when.getFullYear()).slice(2)}`;
}

/** A wait in one short piece, for a corner of the row: "12 min", "6 h", "2 d". */
export function esperaCurta(minutes: number): string {
  if (minutes < 1) return 'agora';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} d`;
}
