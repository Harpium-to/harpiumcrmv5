// One WhatsApp number kept connected through Baileys.
//
//   - pairing by QR (a data: PNG, as UAZAPI returns it) or by the
//     8-digit code (`requestPairingCode`, right after the first QR
//     event, while the device is not registered yet);
//   - reconnects by itself when the connection drops, with backoff;
//     stops on logout (the session is erased: a new QR is needed),
//     when another device takes over, or when WhatsApp forbids it;
//   - every message in and out is kept 7 days (encrypted) for retries,
//     reactions, replies and media downloads;
//   - messages and connection changes go to the instance's webhook in
//     UAZAPI's shape (src/payload.ts).
//
// It never marks the number online (markOnlineOnConnect: false), so
// the phone keeps its notifications, and it does not sync old history.

import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  downloadMediaMessage,
  getContentType,
  jidDecode,
  makeCacheableSignalKeyStore,
  type AnyMessageContent,
  type MiscMessageGenerationOptions,
  type WAMessage,
  type WAMessageKey,
  type WASocket,
} from 'baileys'
import type { Logger } from 'pino'
import QRCode from 'qrcode'

import { useSupabaseAuthState } from './auth-state.js'
import type { Db, Instancia } from './db.js'
import { desembrulhar, paraUazapi, type Escolha } from './payload.js'

export type Status = 'disconnected' | 'connecting' | 'connected'

const MENU_TTL_MS = 24 * 60 * 60 * 1000
const JID_TTL_MS = 24 * 60 * 60 * 1000

function statusCode(err: unknown): number | undefined {
  const e = err as { output?: { statusCode?: number } } | undefined
  return e?.output?.statusCode
}

/** "ABCD1234" → "ABCD-1234". */
function formatCode(code: string): string {
  const c = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase()
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : c
}

export class Sessao {
  private sock: WASocket | null = null
  private parado = true
  private tentativas = 0
  private timer: NodeJS.Timeout | null = null
  private telefoneParaCodigo: string | null = null
  private menus = new Map<string, { escolhas: Escolha[]; em: number }>()
  private jids = new Map<string, { jid: string; em: number }>()
  private enviadas = new Set<string>()

  status: Status = 'disconnected'
  qrcode: string | null = null
  paircode: string | null = null

  constructor(
    public inst: Instancia,
    private db: Db,
    private log: Logger,
  ) {}

  get conectado(): boolean {
    return this.status === 'connected'
  }

  get registrado(): boolean {
    return this.sock?.authState.creds.registered === true
  }

  /** Start pairing (or reconnect a paired device). */
  async iniciar(telefone?: string | null): Promise<void> {
    if (this.conectado && this.sock) return
    this.parado = false
    this.tentativas = 0
    this.telefoneParaCodigo = telefone?.replace(/\D/g, '') || null
    this.qrcode = null
    this.paircode = null
    this.encerrarSocket()
    await this.abrir()
  }

  /** Stop without logging out (shutdown). */
  parar(): void {
    this.parado = true
    if (this.timer) clearTimeout(this.timer)
    this.encerrarSocket()
  }

  /** Log the device out and erase the session. */
  async desconectar(): Promise<void> {
    this.parado = true
    if (this.timer) clearTimeout(this.timer)
    const sock = this.sock
    this.sock = null
    if (sock) await sock.logout().catch(() => {})
    await this.db.apagarSessao(this.inst.id)
    await this.mudarStatus('disconnected', 'logout')
  }

  private encerrarSocket(): void {
    const sock = this.sock
    this.sock = null
    if (!sock) return
    try {
      sock.ev.removeAllListeners('connection.update')
      sock.ev.removeAllListeners('messages.upsert')
      sock.ev.removeAllListeners('creds.update')
      sock.end(undefined)
    } catch {
      /* already closed */
    }
  }

  private async abrir(): Promise<void> {
    const { state, saveCreds } = await useSupabaseAuthState(this.db, this.inst.id)
    const logger = this.log.child({ instancia: this.inst.id })
    const sock = makeWASocket({
      auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, logger) },
      logger,
      browser: Browsers.macOS('Chrome'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      shouldSyncHistoryMessage: () => false,
      generateHighQualityLinkPreview: false,
      getMessage: async (key) => (await this.mensagem(key.id ?? ''))?.message ?? undefined,
    })
    this.sock = sock
    await this.mudarStatus('connecting')

    sock.ev.on('creds.update', () => {
      saveCreds().catch((err) => this.log.error({ err }, 'creds not saved'))
    })
    sock.ev.on('connection.update', (u) => {
      this.aoMudarConexao(sock, u).catch((err) => this.log.error({ err }, 'connection.update'))
    })
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify' && type !== 'append') return
      this.aoReceber(messages).catch((err) => this.log.error({ err }, 'messages.upsert'))
    })
  }

  private async aoMudarConexao(
    sock: WASocket,
    u: { connection?: string; qr?: string; lastDisconnect?: { error?: unknown } },
  ): Promise<void> {
    if (sock !== this.sock) return

    if (u.qr) {
      if (this.telefoneParaCodigo && !sock.authState.creds.registered) {
        if (!this.paircode) {
          const code = await sock.requestPairingCode(this.telefoneParaCodigo).catch((err) => {
            this.log.warn({ err }, 'pairing code refused')
            return null
          })
          if (code) this.paircode = formatCode(code)
        }
      } else {
        this.qrcode = await QRCode.toDataURL(u.qr, { margin: 1, width: 300 })
      }
    }

    if (u.connection === 'open') {
      this.tentativas = 0
      this.qrcode = null
      this.paircode = null
      this.telefoneParaCodigo = null
      const telefone = jidDecode(sock.user?.id)?.user ?? null
      this.inst.telefone = telefone
      this.inst.nome_perfil = sock.user?.name ?? null
      await this.db.atualizarInstancia(this.inst.id, { telefone, nome_perfil: this.inst.nome_perfil })
      await this.mudarStatus('connected')
      return
    }

    if (u.connection === 'close') {
      const code = statusCode(u.lastDisconnect?.error)
      const eraRegistrado = sock.authState.creds.registered === true
      this.sock = null
      if (this.parado) return

      if (code === DisconnectReason.loggedOut) {
        await this.db.apagarSessao(this.inst.id)
        await this.mudarStatus('disconnected', 'loggedOut')
        return
      }
      if (code === DisconnectReason.connectionReplaced || code === DisconnectReason.forbidden) {
        await this.mudarStatus('disconnected', code === DisconnectReason.forbidden ? 'forbidden' : 'replaced')
        return
      }
      if (code === DisconnectReason.restartRequired) {
        await this.abrir()
        return
      }
      // Pairing that nobody finished: stop; the screen asks again.
      if (!eraRegistrado && code === DisconnectReason.timedOut) {
        this.qrcode = null
        this.paircode = null
        await this.mudarStatus('disconnected', 'qrTimeout')
        return
      }
      const delay = Math.min(60_000, 2_000 * 2 ** this.tentativas++)
      await this.mudarStatus('connecting', `retry:${code ?? '?'}`)
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => {
        if (!this.parado) this.abrir().catch((err) => this.log.error({ err }, 'reconnect failed'))
      }, delay)
    }
  }

  private async mudarStatus(status: Status, motivo?: string): Promise<void> {
    const changed = status !== this.status
    this.status = status
    if (!changed) return
    this.inst.status = status
    await this.db.atualizarInstancia(this.inst.id, { status }).catch((err) => this.log.error({ err }, 'status'))
    if (this.inst.webhook_eventos.includes('connection')) {
      await this.postar({
        EventType: 'connection',
        instance: { status, lastDisconnectReason: motivo ?? null, name: this.inst.nome },
        type: motivo ?? null,
      })
    }
  }

  // ------------------------------------------------------------------
  // Inbound
  // ------------------------------------------------------------------

  private async resolver(key: WAMessageKey): Promise<{ pn: string | null; lid: string | null }> {
    const jid = key.remoteJid ?? ''
    if (jid.endsWith('@lid')) {
      const alt = key.remoteJidAlt?.endsWith('@s.whatsapp.net') ? key.remoteJidAlt : null
      const pn = alt ?? (await this.sock?.signalRepository.lidMapping.getPNForLID(jid).catch(() => null)) ?? null
      return { pn: pn ? pn.replace(/:\d+@/, '@') : null, lid: jid }
    }
    const lid = key.remoteJidAlt?.endsWith('@lid') ? key.remoteJidAlt : null
    return { pn: jid.endsWith('@s.whatsapp.net') ? jid : null, lid }
  }

  private async aoReceber(messages: WAMessage[]): Promise<void> {
    for (const m of messages) {
      const id = m.key.id
      if (!id || !m.message || !m.key.remoteJid) continue
      const pelaApi = this.enviadas.has(id) || (await this.db.lerMensagem(this.inst.id, id))?.pelaApi === true
      await this.db
        .salvarMensagem(this.inst.id, id, JSON.stringify(m, BufferJSON.replacer), pelaApi)
        .catch((err) => this.log.error({ err }, 'message not kept'))

      if (!this.inst.webhook_url || !this.inst.webhook_eventos.includes('messages')) continue
      if (pelaApi && this.inst.webhook_excluir.includes('wasSentByApi')) continue

      const { pn, lid } = await this.resolver(m.key)
      const menu = pn ? this.menus.get(pn) : undefined
      const escolhas = menu && Date.now() - menu.em < MENU_TTL_MS ? menu.escolhas : null
      const payload = paraUazapi(m, { pelaApi, pn, lid, escolhas })
      if (payload) await this.postar(payload)
    }
  }

  private async postar(body: Record<string, unknown>): Promise<void> {
    const url = this.inst.webhook_url
    if (!url) return
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, instanceName: this.inst.nome }),
          signal: AbortSignal.timeout(10_000),
        })
        if (res.ok || res.status < 500) return
      } catch (err) {
        this.log.warn({ err }, 'webhook failed')
      }
      await new Promise((r) => setTimeout(r, 2_000))
    }
  }

  // ------------------------------------------------------------------
  // Outbound and lookups
  // ------------------------------------------------------------------

  private exigirSocket(): WASocket {
    if (!this.sock || !this.conectado) throw Object.assign(new Error('WhatsApp desconectado'), { status: 409 })
    return this.sock
  }

  /** The chat for a number: WhatsApp's own jid when it knows the number. */
  async jidDe(numero: string): Promise<string> {
    const digits = numero.replace(/\D/g, '')
    if (numero.includes('@')) return numero
    const cached = this.jids.get(digits)
    if (cached && Date.now() - cached.em < JID_TTL_MS) return cached.jid
    const sock = this.exigirSocket()
    const [r] = (await sock.onWhatsApp(digits).catch(() => undefined)) ?? []
    const jid = r?.exists ? r.jid : `${digits}@s.whatsapp.net`
    this.jids.set(digits, { jid, em: Date.now() })
    return jid
  }

  async existe(numeros: string[]): Promise<{ query: string; isInWhatsapp: boolean; jid: string | null }[]> {
    const sock = this.exigirSocket()
    const out = []
    for (const n of numeros.slice(0, 50)) {
      const digits = n.replace(/\D/g, '')
      const [r] = (await sock.onWhatsApp(digits).catch(() => undefined)) ?? []
      out.push({ query: n, isInWhatsapp: r?.exists === true, jid: r?.exists ? r.jid : null })
    }
    return out
  }

  async mensagem(id: string): Promise<WAMessage | null> {
    if (!id) return null
    const row = await this.db.lerMensagem(this.inst.id, id).catch(() => null)
    return row ? (JSON.parse(row.json, BufferJSON.reviver) as WAMessage) : null
  }

  async enviar(
    numero: string,
    content: AnyMessageContent,
    opts: { replyId?: string | null } = {},
  ): Promise<string | null> {
    const sock = this.exigirSocket()
    const jid = await this.jidDe(numero)
    const extra: MiscMessageGenerationOptions = {}
    if (opts.replyId) {
      const quoted = await this.mensagem(opts.replyId)
      if (quoted) extra.quoted = quoted
    }
    const sent = await sock.sendMessage(jid, content, extra)
    const id = sent?.key.id ?? null
    if (id && sent) {
      this.enviadas.add(id)
      if (this.enviadas.size > 5000) this.enviadas.delete(this.enviadas.values().next().value as string)
      await this.db
        .salvarMensagem(this.inst.id, id, JSON.stringify(sent, BufferJSON.replacer), true)
        .catch((err) => this.log.error({ err }, 'sent message not kept'))
    }
    return id
  }

  /** Remember the numbered menu sent to a chat, to read the reply back. */
  lembrarMenu(jid: string, escolhas: Escolha[]): void {
    this.menus.set(jid, { escolhas, em: Date.now() })
  }

  async digitando(numero: string, ms: number): Promise<void> {
    const sock = this.exigirSocket()
    const jid = await this.jidDe(numero)
    await sock.sendPresenceUpdate('composing', jid)
    setTimeout(() => {
      sock.sendPresenceUpdate('paused', jid).catch(() => {})
    }, Math.max(1000, Math.min(ms, 60_000)))
  }

  async reagir(messageId: string, emoji: string): Promise<void> {
    const sock = this.exigirSocket()
    const msg = await this.mensagem(messageId)
    if (!msg?.key.remoteJid) throw Object.assign(new Error('Mensagem não encontrada'), { status: 404 })
    await sock.sendMessage(msg.key.remoteJid, { react: { text: emoji, key: msg.key } })
  }

  async baixar(messageId: string): Promise<{ body: Buffer; mime: string; tipo: string } | null> {
    const sock = this.exigirSocket()
    const msg = await this.mensagem(messageId)
    if (!msg) return null
    const content = desembrulhar(msg.message)
    const tipo = getContentType(content ?? undefined) ?? ''
    const media = content?.[tipo as keyof typeof content] as { mimetype?: string | null } | undefined
    const body = await downloadMediaMessage(
      { ...msg, message: content },
      'buffer',
      {},
      { logger: this.log, reuploadRequest: sock.updateMediaMessage },
    )
    return { body, mime: media?.mimetype?.split(';')[0]?.trim() || 'application/octet-stream', tipo }
  }

  async foto(numero: string, preview: boolean): Promise<string | null> {
    const sock = this.exigirSocket()
    const jid = await this.jidDe(numero)
    try {
      return (await sock.profilePictureUrl(jid, preview ? 'preview' : 'image', 10_000)) ?? null
    } catch (err) {
      const code = statusCode(err)
      const text = err instanceof Error ? err.message : ''
      // No picture, or hidden from this number: same as none.
      if (code === 404 || code === 401 || /item-not-found|not-authorized/.test(text)) return null
      throw err
    }
  }
}
