// ============================================================
// The Tarefas list and "Meu dia" (C1): which bucket a task is in and
// the dates the screens need, in the viewer's own time zone. Pure.
// ============================================================

export type TaskBucket = 'overdue' | 'today' | 'upcoming' | 'undated' | 'done'

export const TASK_BUCKETS: TaskBucket[] = ['overdue', 'today', 'upcoming', 'undated', 'done']

interface TaskLike {
  due_at?: string | null
  done_at?: string | null
  created_at?: string | null
}

export function startOfDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

export function endOfDay(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
}

/** "Lembrar amanhã": tomorrow at 9:00 in the viewer's time. */
export function tomorrowMorning(now: Date, hour = 9): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, hour, 0, 0, 0)
}

/** Late is "past its time", not "a day before today": a call due at
 *  10:00 is late at 10:01. */
export function bucketOf(task: TaskLike, now: Date): TaskBucket {
  if (task.done_at) return 'done'
  if (!task.due_at) return 'undated'
  const due = new Date(task.due_at)
  if (!Number.isFinite(due.getTime())) return 'undated'
  if (due.getTime() < now.getTime()) return 'overdue'
  if (due.getTime() < endOfDay(now).getTime()) return 'today'
  return 'upcoming'
}

const time = (value: string | null | undefined, fallback: number) => {
  if (!value) return fallback
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? t : fallback
}

/** Each bucket in the order it is worked: soonest first; done, most
 *  recent first. */
export function groupTasks<T extends TaskLike>(tasks: T[], now: Date): Record<TaskBucket, T[]> {
  const out: Record<TaskBucket, T[]> = { overdue: [], today: [], upcoming: [], undated: [], done: [] }
  for (const t of tasks) out[bucketOf(t, now)].push(t)
  const soonest = (a: T, b: T) =>
    time(a.due_at, Infinity) - time(b.due_at, Infinity) || time(a.created_at, 0) - time(b.created_at, 0)
  out.overdue.sort(soonest)
  out.today.sort(soonest)
  out.upcoming.sort(soonest)
  out.undated.sort((a, b) => time(b.created_at, 0) - time(a.created_at, 0))
  out.done.sort((a, b) => time(b.done_at, 0) - time(a.done_at, 0))
  return out
}

/** Whole days since `iso`, for "parado há N dias". */
export function daysSince(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return null
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000))
}

/** What a stage allows before a deal reads as stuck, when the stage
 *  sets nothing. */
export const DEFAULT_STALE_DAYS = 7

/** The title "Lembrar amanhã" writes. */
export function followUpTitle(name: string | null | undefined): string {
  const who = name?.trim()
  return who ? `Retomar conversa com ${who}` : 'Retomar conversa'
}
