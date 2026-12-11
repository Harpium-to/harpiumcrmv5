// ============================================================
// "Melhorar texto" na caixa de entrada: a pessoa escreve, para de
// digitar, e um botão reescreve o que ela escreveu — mesma ideia,
// sem erros de português, um pouco mais caprichado. Client-safe:
// só regras puras; a chamada à IA fica em /api/ai/reescrever.
// ============================================================

/** Maior texto que o botão aceita (uma mensagem de WhatsApp longa). */
export const REWRITE_MAX_CHARS = 2000

/** Quanto tempo sem digitar até o botão aparecer. */
export const REWRITE_IDLE_MS = 1200

/**
 * Vale oferecer o botão para este texto? Precisa ter algumas palavras
 * de verdade: "ok", "👍" ou um "/atalho" de resposta rápida, não.
 */
export function shouldOfferRewrite(text: string): boolean {
  const t = text.trim()
  if (t.startsWith('/')) return false
  if (t.length < 8 || t.length > REWRITE_MAX_CHARS) return false
  const letters = t.match(/\p{L}/gu)?.length ?? 0
  if (letters < 6) return false
  return /\s/.test(t)
}

export const REWRITE_SYSTEM_PROMPT = [
  'Você revisa mensagens que um atendente vai mandar a um cliente pelo WhatsApp.',
  'Reescreva o texto que está entre <texto> e </texto>:',
  '- corrija ortografia, acentos, concordância e pontuação;',
  '- deixe a frase clara, educada e natural, como uma pessoa de verdade escreveria;',
  '- mantenha exatamente a mesma ideia, as mesmas informações (nomes, datas, horários, valores, links) e a primeira pessoa;',
  '- não invente nada, não acrescente saudação, assinatura, pergunta ou oferta que não estavam lá;',
  '- mantenha o tamanho parecido, o tom (informal continua informal) e os emojis que já existem;',
  '- escreva no mesmo idioma do texto.',
  'Responda só com o texto reescrito, sem aspas, sem comentários e sem as marcas <texto>.',
].join('\n')

/** A mensagem do usuário enviada à IA. */
export function rewriteUserMessage(text: string): string {
  return `<texto>\n${text.trim()}\n</texto>`
}

/**
 * Limpa o que a IA devolveu: tira as marcas <texto>, um "Texto
 * reescrito:" na frente e aspas em volta de tudo. Vazio = falhou.
 */
export function cleanRewrite(raw: string): string {
  let t = raw.trim()
  t = t.replace(/^<texto>\s*/i, '').replace(/\s*<\/texto>$/i, '').trim()
  t = t.replace(/^(texto\s+(reescrito|revisado|corrigido)|vers[aã]o\s+revisada)\s*:\s*/i, '').trim()
  const pairs: [string, string][] = [['"', '"'], ['“', '”'], ["'", "'"]]
  for (const [open, close] of pairs) {
    if (t.length >= 2 && t.startsWith(open) && t.endsWith(close)) {
      const inner = t.slice(open.length, t.length - close.length)
      if (!inner.includes(open) && !inner.includes(close)) t = inner.trim()
    }
  }
  return t
}
