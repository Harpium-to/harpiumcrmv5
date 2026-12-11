import { fold } from './routing'
import type { Agent } from './types'

// ============================================================
// One agent passes the conversation to another.
//
// Until this, an agent could only hand a thread to a human: a thread
// stays with the first agent that answered it, so "Atendimento" kept
// every "quero agendar" and the scheduling agent never got one. Now the
// agent is told who else is on the team and what each is for, and
// writes [[AGENTE Nome]] when the subject is another's. The thread is
// then stamped with that agent, which answers the same message at once.
//
// Pure: the marker, the name lookup and the prompt. The hand-over
// itself is in lib/ai/auto-reply.ts.
// ============================================================

/** At most this many teammates are listed (a prompt, not a directory). */
const MAX_COLEGAS = 8

/** The agents `self` may pass to: the others who could take the thread now. */
export function colegasParaPassar(self: Agent, equipe: readonly Agent[]): Agent[] {
  return equipe.filter((a) => a.id !== self.id).slice(0, MAX_COLEGAS)
}

const MARK = /\[\[\s*AGENTE\b\s*:?\s*([^\]]*)\]\]/gi

/**
 * Take the [[AGENTE Nome]] marker out of a reply. Whatever else the
 * model wrote is returned too: it is dropped when the pass happens (the
 * other agent speaks), and kept when no teammate has that name.
 */
export function parsePassagem(raw: string): { text: string; alvo: string | null } {
  let alvo: string | null = null
  const text = raw
    .replace(MARK, (_m, name: string) => {
      if (alvo === null) alvo = name.trim() || null
      return ''
    })
    .trim()
  return { text, alvo }
}

/**
 * The teammate the model named: the exact name first, then the setor,
 * then a name that contains (or is contained in) what it wrote, but only
 * when that points at one agent.
 */
export function resolvePassagem(alvo: string | null, colegas: readonly Agent[]): Agent | null {
  if (!alvo) return null
  const want = fold(alvo)
  if (!want) return null
  const byName = colegas.find((a) => fold(a.name) === want)
  if (byName) return byName
  const byDept = colegas.filter((a) => a.department && fold(a.department) === want)
  if (byDept.length === 1) return byDept[0]
  const loose = colegas.filter((a) => {
    const name = fold(a.name)
    return name.includes(want) || want.includes(name)
  })
  return loose.length === 1 ? loose[0] : null
}

/** The prompt block that tells an agent who it may pass to. */
export function passagemPrompt(colegas: readonly Agent[]): string | null {
  if (colegas.length === 0) return null
  const lines = colegas.map((a) => {
    const what = a.objective?.trim() || 'sem descrição'
    const dept = a.department?.trim() ? ` (setor ${a.department.trim()})` : ''
    return `- ${a.name}${dept}: ${what}`
  })
  return [
    'Other AI agents on this team can take over this conversation:',
    ...lines,
    'When what the customer wants is clearly the job of one of them (by what each one is for) and not yours, do not answer it yourself: write only [[AGENTE Name]] with that agent\'s exact name, and nothing else. That agent answers the customer right away, with the whole conversation. Whatever you can answer yourself, answer. To hand the conversation to a human person instead, use the human handoff as instructed above.',
  ].join('\n')
}
