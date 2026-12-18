import { describe, expect, it } from 'vitest'

import { MOTIVOS_DE_ROTINA, motivoLabel } from './motivos'

describe('motivoLabel', () => {
  it('says why the agent did not reply, in words', () => {
    expect(motivoLabel('handed_off')).toBe('IA desligada nesta conversa')
    expect(motivoLabel('human_assigned')).toBe('Conversa com alguém da equipe')
    expect(motivoLabel('nada_a_responder')).toBe('Nada a responder')
  })

  it('returns null for an unknown or empty code', () => {
    expect(motivoLabel('xyz')).toBeNull()
    expect(motivoLabel(null)).toBeNull()
  })

  it('treats "someone else owns it" as routine', () => {
    expect(MOTIVOS_DE_ROTINA.has('handed_off')).toBe(true)
    expect(MOTIVOS_DE_ROTINA.has('reply_loop_detected')).toBe(false)
  })
})
