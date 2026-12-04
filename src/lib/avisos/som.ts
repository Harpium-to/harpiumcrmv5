// The ping for a new message: two short notes made with Web Audio,
// so there is no sound file to load or to cache.
//
// Browsers keep audio muted until the person interacts with the page;
// `unlockSound` is called on the first click or key press, and a ping
// before that is simply skipped.

type AudioCtor = typeof AudioContext

let ctx: AudioContext | null = null
let lastPlayed = 0

/** At most one ping every this many ms, however many messages come. */
const MIN_GAP_MS = 1500

function audioCtor(): AudioCtor | null {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

function context(): AudioContext | null {
  if (ctx) return ctx
  const Ctor = audioCtor()
  if (!Ctor) return null
  try {
    ctx = new Ctor()
  } catch {
    return null
  }
  return ctx
}

export function unlockSound(): void {
  const c = context()
  if (c && c.state === 'suspended') void c.resume().catch(() => {})
}

/** `force` is for the "Testar aviso" button, which must always sound. */
export function playPing(opts: { force?: boolean } = {}): boolean {
  const now = Date.now()
  if (!opts.force && now - lastPlayed < MIN_GAP_MS) return false
  const c = context()
  if (!c || c.state !== 'running') return false
  lastPlayed = now
  const start = c.currentTime + 0.01
  const notes: [number, number][] = [
    [880, 0],
    [1318.5, 0.11],
  ]
  for (const [freq, offset] of notes) {
    const osc = c.createOscillator()
    const gain = c.createGain()
    osc.type = 'sine'
    osc.frequency.value = freq
    const t0 = start + offset
    gain.gain.setValueAtTime(0.0001, t0)
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.015)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16)
    osc.connect(gain).connect(c.destination)
    osc.start(t0)
    osc.stop(t0 + 0.18)
  }
  return true
}
