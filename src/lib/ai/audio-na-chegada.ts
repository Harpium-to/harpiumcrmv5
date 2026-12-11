import type { SupabaseClient } from '@supabase/supabase-js'

import { agentsForChannel } from '@/lib/agents/routing'
import { accountHasAgents, loadActiveAgents } from '@/lib/agents/store'
import type { Agent } from '@/lib/agents/types'
import { aplicarChegada } from '@/lib/atendimento/chegada'
import { channelOf } from '@/lib/channels/send-text'

import { loadAiConfig } from './config'
import { NO_SPEECH } from './media-marks'
import { claimTranscription, FAILURE_TEXT, loadTranscribeKey, transcribeMessage } from './transcricao'

// ============================================================
// A customer's audio or photo, the moment it arrives (plano IA áudio,
// Fases 2 e 3). Shared by the official webhook and the UAZAPI one.
//
// An audio is turned into text right away — before flows, automations
// and the AI — when the CRM has an OpenAI key and either the AI (or an
// agent) answers this channel or "Transcrever automaticamente" is on.
// The text then stands for the message everywhere: the AI answers it,
// keyword automations fire on it, a flow waiting for an answer takes
// it, and the public `message.received` event carries it.
//
// An audio that could not be heard, in a conversation the AI answers,
// still goes to the AI: the conversation shows it as "[áudio que não
// deu para ouvir]" and the prompt says to ask the customer to write.
//
// A photo, sticker or audio the AI will not answer, in a conversation
// nobody took, goes through the CRM's arrival rule like a text would.
// One the AI answers stays with it.
//
// Nothing here throws: by now the message is stored, and the customer
// must never lose it because a transcription failed.
// ============================================================

export type AudioNaChegada =
  /** Turned into text. */
  | { kind: 'texto'; text: string }
  /** Tried, or the AI answers and there is no key: it could not be heard. */
  | { kind: 'nao_ouvido' }
  /** Nobody wanted it as text, or someone else is already doing it. */
  | { kind: 'sem_texto' }

export type PlanoDoAudio = 'transcrever' | 'avisar_sem_chave' | 'nada'

/** What to do with an audio that just arrived. Pure. */
export function planoDoAudio(a: {
  iaAtende: boolean
  autoTranscrever: boolean
  temChave: boolean
}): PlanoDoAudio {
  if (!a.iaAtende && !a.autoTranscrever) return 'nada'
  if (a.temChave) return 'transcrever'
  // The AI would answer an audio it cannot read: it says so instead.
  return a.iaAtende ? 'avisar_sem_chave' : 'nada'
}

/**
 * Whether the AI answers this conversation's channel: an active agent
 * speaks on it, or (in a CRM with no agents at all) the assistant's
 * auto-reply is on. The same choice `dispatchInboundToAiReply` makes.
 * Never throws.
 */
export async function iaAtendeConversa(
  db: SupabaseClient,
  accountId: string,
  conversationId: string,
): Promise<boolean> {
  try {
    const config = await loadAiConfig(db, accountId)
    if (!config) return false
    let team: Agent[] = []
    try {
      team = await loadActiveAgents(db, accountId)
    } catch {
      team = []
    }
    if (team.length > 0 && agentsForChannel(team, await channelOf(conversationId, db)).length > 0) {
      return true
    }
    // The single assistant only for a CRM with no agents at all.
    if (team.length > 0 || !config.autoReplyEnabled) return false
    return !(await accountHasAgents(db, accountId))
  } catch (err) {
    console.error('[áudio na chegada] não consegui ler a IA do CRM:', err)
    return false
  }
}

async function autoTranscreverLigado(db: SupabaseClient, accountId: string): Promise<boolean> {
  const { data, error } = await db
    .from('ai_configs')
    .select('auto_transcribe')
    .eq('account_id', accountId)
    .maybeSingle()
  // Before 095 there is no such switch.
  if (error || !data) return false
  return Boolean((data as { auto_transcribe?: boolean }).auto_transcribe)
}

/**
 * Turn a customer's audio into text now, when it is wanted. `iaAtende`
 * goes back so the caller does not ask again. Never throws.
 */
export async function audioNaChegada(
  db: SupabaseClient,
  a: { accountId: string; conversationId: string; messageId: string },
): Promise<{ audio: AudioNaChegada; iaAtende: boolean }> {
  const iaAtende = await iaAtendeConversa(db, a.accountId, a.conversationId)
  try {
    const [autoTranscrever, chave] = await Promise.all([
      autoTranscreverLigado(db, a.accountId),
      loadTranscribeKey(db, a.accountId),
    ])
    const plano = planoDoAudio({ iaAtende, autoTranscrever, temChave: chave !== null })
    if (plano === 'nada') return { audio: { kind: 'sem_texto' }, iaAtende }

    if (plano === 'avisar_sem_chave') {
      // Under the audio, the team reads why; the AI reads it as unheard.
      await db
        .from('messages')
        .update({ transcript_at: new Date().toISOString(), transcript_error: FAILURE_TEXT.no_key })
        .eq('id', a.messageId)
        .is('transcript_at', null)
      return { audio: { kind: 'nao_ouvido' }, iaAtende }
    }

    if (!(await claimTranscription(db, a.messageId))) {
      return { audio: { kind: 'sem_texto' }, iaAtende }
    }
    const r = await transcribeMessage(db, { accountId: a.accountId, messageId: a.messageId })
    if (r.ok && r.text !== NO_SPEECH) return { audio: { kind: 'texto', text: r.text }, iaAtende }
    return { audio: { kind: 'nao_ouvido' }, iaAtende }
  } catch (err) {
    console.error('[áudio na chegada] falha ao transcrever:', err)
    return { audio: { kind: 'sem_texto' }, iaAtende }
  }
}

/**
 * A message the AI will not answer (a photo or sticker with no
 * caption, an audio with no text): in a conversation nobody took, the
 * CRM's arrival rule decides who gets it, as for a text. A conversation
 * the AI answers is not taken from it. Never throws.
 */
export async function midiaSemResposta(
  db: SupabaseClient,
  a: { accountId: string; conversationId: string; iaAtende?: boolean },
): Promise<void> {
  try {
    const iaAtende = a.iaAtende ?? (await iaAtendeConversa(db, a.accountId, a.conversationId))
    if (iaAtende) return
    await aplicarChegada(db, { accountId: a.accountId, conversationId: a.conversationId, aiOutcome: 'off' })
  } catch (err) {
    console.error('[áudio na chegada] regra de chegada falhou:', err)
  }
}
