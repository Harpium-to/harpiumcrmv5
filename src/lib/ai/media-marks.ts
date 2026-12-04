// ============================================================
// How media reads in a conversation the AI is shown (plano IA áudio,
// Fase 1): a mark, then what it carries in words — an audio's
// transcript, a file's caption. Shared by the conversation reader
// (context.ts) and the prompt (defaults.ts), kept apart so neither
// imports the other.
// ============================================================

/** How each kind of media reads in the conversation the AI is shown. */
export const MEDIA_MARK: Record<string, string> = {
  audio: '[áudio]',
  image: '[foto]',
  video: '[vídeo]',
  document: '[documento]',
}

/** A voice message the CRM tried to turn into text and could not. */
export const AUDIO_UNHEARD = '[áudio que não deu para ouvir]'

/** What the transcription stores for an audio with no words in it. */
export const NO_SPEECH = '(áudio sem fala)'

/**
 * What the model is told about the marks — part of every prompt that
 * reads a conversation (lib/ai/defaults.ts).
 */
export const MEDIA_MARKS_RULE =
  'Some messages start with a mark in brackets. "[áudio] …" is what the customer said in a voice message, already turned into text: answer it as if they had typed it, and never mention the transcription. ' +
  '"[áudio]" alone is a voice message whose words you cannot read: do not guess what it said. ' +
  `"${AUDIO_UNHEARD}" is a voice message that could not be understood: if it is the customer's latest message, answer in one short sentence that you could not hear their audio and ask them to write it, in their language. ` +
  '"[foto]", "[vídeo]" and "[documento]" are files they sent, followed by the caption or file name when there is one; you cannot see the file itself. ' +
  'Never write these marks in your reply.'

/** The text without its leading media mark — for routing and search. Pure. */
export function withoutMediaMark(text: string): string {
  if (text.trim() === AUDIO_UNHEARD) return ''
  return text.replace(/^\[(?:áudio|foto|vídeo|documento)\]\s*/u, '').trim()
}
