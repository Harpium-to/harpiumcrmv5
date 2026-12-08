// Baileys messages in the shape of a UAZAPI webhook, so the CRM's
// parser (src/lib/uazapi/parse.ts in the CRM) reads them unchanged:
// a flat body with `EventType` and one `message`. Pure.

import { getContentType, type proto, type WAMessage } from 'baileys'

/** One option of a menu sent as text (see textoDoMenu). */
export interface Escolha {
  label: string
  id: string
}

type Msg = proto.IMessage

/** Strip the wrappers WhatsApp puts around the real content. */
export function desembrulhar(m: Msg | null | undefined): Msg | null {
  let cur = m ?? null
  for (let i = 0; i < 5 && cur; i++) {
    const inner =
      cur.ephemeralMessage?.message ??
      cur.viewOnceMessage?.message ??
      cur.viewOnceMessageV2?.message ??
      cur.viewOnceMessageV2Extension?.message ??
      cur.documentWithCaptionMessage?.message ??
      cur.editedMessage?.message ??
      null
    if (!inner) break
    cur = inner
  }
  return cur
}

function clean(v: string | null | undefined): string | null {
  const t = typeof v === 'string' ? v.trim() : ''
  return t ? t : null
}

/** The text, caption or tapped label of a message. */
export function textoDe(m: Msg | null): string | null {
  if (!m) return null
  return (
    clean(m.conversation) ??
    clean(m.extendedTextMessage?.text) ??
    clean(m.imageMessage?.caption) ??
    clean(m.videoMessage?.caption) ??
    clean(m.documentMessage?.caption) ??
    clean(m.buttonsResponseMessage?.selectedDisplayText) ??
    clean(m.listResponseMessage?.title) ??
    clean(m.templateButtonReplyMessage?.selectedDisplayText) ??
    null
  )
}

/** The id of a tapped button or list row. */
export function respostaId(m: Msg | null): string | null {
  if (!m) return null
  return (
    clean(m.buttonsResponseMessage?.selectedButtonId) ??
    clean(m.listResponseMessage?.singleSelectReply?.selectedRowId) ??
    clean(m.templateButtonReplyMessage?.selectedId) ??
    null
  )
}

/** "imageMessage" → "ImageMessage", as UAZAPI names `messageType`. */
export function tipoUazapi(type: string | undefined): string | null {
  if (!type) return null
  return type.charAt(0).toUpperCase() + type.slice(1)
}

function timestampMs(v: WAMessage['messageTimestamp']): number | null {
  const n = typeof v === 'number' ? v : v ? Number(v.toString()) : NaN
  return Number.isFinite(n) && n > 0 ? n * 1000 : null
}

const NAO_E_MENSAGEM = new Set([
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pollUpdateMessage',
  'keepInChatMessage',
])

/**
 * The webhook body for one message, or null when it is not one the CRM
 * shows (groups and channels pass through as `isGroup` and are dropped
 * there; protocol noise is dropped here).
 */
export function paraUazapi(
  msg: WAMessage,
  ctx: { pelaApi: boolean; pn: string | null; lid: string | null; escolhas?: Escolha[] | null },
): Record<string, unknown> | null {
  const remoteJid = msg.key.remoteJid
  if (!remoteJid || remoteJid === 'status@broadcast' || remoteJid.endsWith('@newsletter')) return null
  const content = desembrulhar(msg.message)
  const type = getContentType(content ?? undefined)
  if (!content || !type || NAO_E_MENSAGEM.has(type)) return null

  const fromMe = msg.key.fromMe === true
  const isGroup = remoteJid.endsWith('@g.us')
  const text = textoDe(content)
  let replyId = respostaId(content)
  if (!replyId && !fromMe && text && ctx.escolhas?.length) {
    replyId = escolhaPorResposta(text, ctx.escolhas)?.id ?? null
  }
  const reaction = type === 'reactionMessage' ? clean(content.reactionMessage?.text) ?? '' : null

  return {
    EventType: 'messages',
    message: {
      chatid: ctx.pn ?? remoteJid,
      chatlid: ctx.lid,
      sender: fromMe ? null : (msg.key.participant ?? remoteJid),
      sender_pn: fromMe ? null : ctx.pn,
      sender_lid: fromMe ? null : ctx.lid,
      fromMe,
      wasSentByApi: ctx.pelaApi,
      isGroup,
      messageid: msg.key.id ?? null,
      messageType: tipoUazapi(type),
      text,
      senderName: fromMe ? null : clean(msg.pushName),
      messageTimestamp: timestampMs(msg.messageTimestamp),
      buttonOrListid: replyId,
      ...(reaction !== null ? { reaction: reaction || '-' } : {}),
    },
  }
}

// ------------------------------------------------------------------
// Menus. Buttons and lists from unofficial clients are unreliable on
// WhatsApp today, so a menu goes as numbered text, and a reply with
// the number (or the label) comes back as `buttonOrListid` — what the
// CRM's flows match on, as if the customer had tapped.
// ------------------------------------------------------------------

/** The choices of a UAZAPI `send/menu` body: "Label|id|desc", "[Section]". */
export function escolhasDoMenu(choices: unknown): Escolha[] {
  if (!Array.isArray(choices)) return []
  const out: Escolha[] = []
  for (const c of choices) {
    if (typeof c !== 'string' || /^\[.*\]$/.test(c.trim())) continue
    const [label, id] = c.split('|').map((p) => p.trim())
    if (label) out.push({ label, id: id || label })
  }
  return out
}

/** The menu as text. */
export function textoDoMenu(text: string, choices: unknown, footer?: string | null): string {
  const lines: string[] = [text.trim(), '']
  let n = 0
  for (const c of Array.isArray(choices) ? choices : []) {
    if (typeof c !== 'string') continue
    const section = c.trim().match(/^\[(.*)\]$/)
    if (section) {
      lines.push(`*${section[1]}*`)
      continue
    }
    const [label, , desc] = c.split('|').map((p) => p.trim())
    if (!label) continue
    n++
    lines.push(desc ? `${n}. ${label} — ${desc}` : `${n}. ${label}`)
  }
  lines.push('', '_Responda com o número da opção._')
  if (footer?.trim()) lines.push(footer.trim())
  return lines.join('\n').trim()
}

function semAcento(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
}

/** Which choice a reply picks: its number, or its label. */
export function escolhaPorResposta(text: string, escolhas: Escolha[]): Escolha | null {
  const t = semAcento(text).replace(/[.)]+$/, '')
  if (/^\d{1,2}$/.test(t)) return escolhas[Number(t) - 1] ?? null
  return escolhas.find((e) => semAcento(e.label) === t) ?? null
}
