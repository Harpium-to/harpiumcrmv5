// ============================================================
// Errors in the person's browser: which ones a reload fixes, and
// sending the rest to the server log so they can be found later.
//
// The usual one after a deploy: a tab opened before it asks for a
// piece of the old version ("Loading chunk 123 failed"), which no
// longer exists. Reloading once gets the new version; reloading again
// and again would only hide a real problem, so at most once a minute.
// ============================================================

const CHUNK_PATTERNS = [
  /loading chunk [\w-]+ failed/i,
  /loading css chunk/i,
  /chunkloaderror/i,
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
]

/** A piece of an older version that no longer exists: a reload fixes it. */
export function isChunkError(error: unknown): boolean {
  if (!error) return false
  const e = error as { name?: unknown; message?: unknown }
  const text = `${String(e.name ?? '')} ${String(e.message ?? error)}`
  return CHUNK_PATTERNS.some((p) => p.test(text))
}

export const RELOAD_KEY = 'harpium:recarregou-em'
const RELOAD_GAP_MS = 60_000

/** True (and noted) when this tab hasn't reloaded for this in the last minute. */
export function claimReload(storage: Pick<Storage, 'getItem' | 'setItem'> | null, now: number): boolean {
  if (!storage) return false
  try {
    const last = Number(storage.getItem(RELOAD_KEY) ?? 0)
    if (Number.isFinite(last) && now - last < RELOAD_GAP_MS) return false
    storage.setItem(RELOAD_KEY, String(now))
    return true
  } catch {
    return false
  }
}

export interface ErrorReport {
  where: string
  message: string
  name: string
  stack: string
  digest: string | null
  path: string
}

/** What goes to the log: short, no query string (it can carry ids). */
export function toReport(error: unknown, where: string, path: string): ErrorReport {
  const e = (error ?? {}) as { name?: unknown; message?: unknown; stack?: unknown; digest?: unknown }
  return {
    where: where.slice(0, 60),
    name: String(e.name ?? 'Error').slice(0, 80),
    message: String(e.message ?? error ?? '').slice(0, 500),
    stack: String(e.stack ?? '').slice(0, 2000),
    digest: typeof e.digest === 'string' ? e.digest.slice(0, 80) : null,
    path: path.split('?')[0].slice(0, 200),
  }
}

const sent = new Set<string>()

/** Fire and forget; the same error from the same place goes once per tab. */
export function reportError(error: unknown, where: string): void {
  if (typeof window === 'undefined') return
  const report = toReport(error, where, window.location.pathname)
  const key = `${report.where}|${report.message}`
  if (sent.has(key) || sent.size > 20) return
  sent.add(key)
  const body = JSON.stringify(report)
  try {
    if (navigator.sendBeacon?.('/api/erros', new Blob([body], { type: 'application/json' }))) return
  } catch {
    // fall through to fetch
  }
  void fetch('/api/erros', { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(
    () => {},
  )
}
