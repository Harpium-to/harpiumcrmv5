// The HTTP side: the subset of UAZAPI's contract the CRM uses
// (src/lib/uazapi/api.ts in the CRM), so a CRM points at Conecta by
// address alone. Same headers: `admintoken` creates instances, `token`
// (the instance's) does everything else.

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

import type { Logger } from 'pino'

import { guardarArquivo, lerArquivo } from './arquivos.js'
import { newToken, sameSecret, sha256 } from './cripto.js'
import type { Db, Instancia } from './db.js'
import { paraMp3, paraOggOpus } from './ffmpeg.js'
import { escolhasDoMenu, textoDoMenu } from './payload.js'
import { Sessao } from './sessao.js'

const MAX_BODY = 2 * 1024 * 1024
const MAX_MEDIA = 64 * 1024 * 1024

class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > MAX_BODY) throw new HttpError(413, 'Corpo grande demais')
    chunks.push(chunk as Buffer)
  }
  if (size === 0) return {}
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    throw new HttpError(400, 'JSON inválido')
  }
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null
}

async function baixarUrl(url: string): Promise<{ body: Buffer; mime: string }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new HttpError(400, `Não consegui baixar o arquivo (HTTP ${res.status})`)
  const body = Buffer.from(await res.arrayBuffer())
  if (body.length > MAX_MEDIA) throw new HttpError(413, 'Arquivo grande demais')
  return { body, mime: res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream' }
}

export class Sessoes {
  private porId = new Map<string, Sessao>()
  private porToken = new Map<string, Instancia>()

  constructor(
    private db: Db,
    private log: Logger,
  ) {}

  sessao(inst: Instancia): Sessao {
    let s = this.porId.get(inst.id)
    if (!s) {
      s = new Sessao(inst, this.db, this.log)
      this.porId.set(inst.id, s)
    }
    return s
  }

  async porTokenHash(hash: string): Promise<Instancia | null> {
    const cached = this.porToken.get(hash)
    if (cached) return cached
    const inst = await this.db.instanciaPorToken(hash)
    if (inst) this.porToken.set(hash, this.porId.get(inst.id)?.inst ?? inst)
    return this.porToken.get(hash) ?? null
  }

  /** Reconnect every paired number, a few seconds apart. */
  async restaurar(): Promise<number> {
    const list = await this.db.instanciasPareadas()
    list.forEach((inst, i) => {
      setTimeout(() => {
        this.sessao(inst)
          .iniciar()
          .catch((err) => this.log.error({ err, instancia: inst.id }, 'restore failed'))
      }, i * 3_000)
    })
    return list.length
  }

  pararTodas(): void {
    for (const s of this.porId.values()) s.parar()
  }

  get total(): number {
    return this.porId.size
  }
}

export function criarServidor(opts: {
  db: Db
  sessoes: Sessoes
  adminToken: string
  publicUrl: string | null
  log: Logger
}) {
  const { db, sessoes, adminToken, log } = opts

  async function instancia(req: IncomingMessage): Promise<{ inst: Instancia; s: Sessao }> {
    const token = str(req.headers.token)
    if (!token) throw new HttpError(401, 'Token ausente')
    const inst = await sessoes.porTokenHash(sha256(token))
    if (!inst) throw new HttpError(401, 'Token inválido')
    return { inst, s: sessoes.sessao(inst) }
  }

  function origin(req: IncomingMessage): string {
    if (opts.publicUrl) return opts.publicUrl
    const proto = str(req.headers['x-forwarded-proto']) ?? 'http'
    return `${proto}://${req.headers.host}`
  }

  function statusBody(s: Sessao) {
    return {
      instance: {
        id: s.inst.id,
        name: s.inst.nome,
        status: s.status,
        qrcode: s.qrcode,
        paircode: s.paircode,
        owner: s.inst.telefone,
        profileName: s.inst.nome_perfil,
      },
      status: {
        connected: s.conectado,
        loggedIn: s.conectado,
        jid: s.conectado && s.inst.telefone ? { user: s.inst.telefone } : null,
      },
    }
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x')
    const route = `${req.method} ${url.pathname.replace(/\/+$/, '') || '/'}`

    if (route === 'GET /saude' || route === 'GET /') {
      return send(res, 200, { ok: true, servico: 'harpium-conecta', sessoes: sessoes.total })
    }
    if (req.method === 'GET' && url.pathname.startsWith('/arquivos/')) {
      const file = await lerArquivo(url.pathname.slice('/arquivos/'.length))
      if (!file) return send(res, 404, { error: 'Arquivo não encontrado' })
      res.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'private, max-age=3600' })
      res.end(file.body)
      return
    }

    if (route === 'POST /instance/create') {
      const supplied = str(req.headers.admintoken)
      if (!supplied || !sameSecret(supplied, adminToken)) throw new HttpError(401, 'Token de administrador inválido')
      const body = await readJson(req)
      const nome = str(body.name) ?? `instancia-${Date.now()}`
      const token = newToken()
      const inst = await db.criarInstancia(nome.slice(0, 80), sha256(token))
      return send(res, 200, { token, instance: { id: inst.id, name: inst.nome, token } })
    }

    const { inst, s } = await instancia(req)
    const body = req.method === 'POST' ? await readJson(req) : {}

    switch (route) {
      case 'POST /instance/connect': {
        const phone = str(body.phone)?.replace(/\D/g, '') || null
        await s.iniciar(phone)
        return send(res, 200, statusBody(s))
      }
      case 'GET /instance/status':
        return send(res, 200, statusBody(s))
      case 'POST /instance/disconnect':
        await s.desconectar()
        return send(res, 200, statusBody(s))
      case 'POST /webhook': {
        const eventos = Array.isArray(body.events) ? body.events.filter((e): e is string => typeof e === 'string') : []
        const excluir = Array.isArray(body.excludeMessages)
          ? body.excludeMessages.filter((e): e is string => typeof e === 'string')
          : []
        const enabled = body.enabled !== false
        const patch = {
          webhook_url: enabled ? str(body.url) : null,
          webhook_eventos: eventos,
          webhook_excluir: excluir,
        }
        await db.atualizarInstancia(inst.id, patch)
        Object.assign(inst, patch)
        return send(res, 200, { enabled, url: patch.webhook_url, events: eventos, excludeMessages: excluir })
      }
      case 'POST /send/text': {
        const number = str(body.number)
        const text = str(body.text)
        if (!number || !text) throw new HttpError(400, 'Informe number e text')
        const id = await s.enviar(number, { text }, { replyId: str(body.replyid) })
        return send(res, 200, { messageid: id, id })
      }
      case 'POST /send/media': {
        const number = str(body.number)
        const file = str(body.file)
        const type = str(body.type)
        if (!number || !file || !type) throw new HttpError(400, 'Informe number, type e file')
        const caption = str(body.text) ?? undefined
        const replyId = str(body.replyid)
        let id: string | null
        if (type === 'image') id = await s.enviar(number, { image: { url: file }, caption }, { replyId })
        else if (type === 'video') id = await s.enviar(number, { video: { url: file }, caption }, { replyId })
        else if (type === 'document') {
          const { body: doc, mime } = await baixarUrl(file)
          const fileName = str(body.docName) ?? decodeURIComponent(file.split('/').pop()?.split('?')[0] || 'arquivo')
          id = await s.enviar(number, { document: doc, mimetype: mime, fileName, caption }, { replyId })
        } else if (type === 'ptt' || type === 'audio' || type === 'myaudio') {
          const { body: raw, mime } = await baixarUrl(file)
          const ogg = mime.includes('ogg') ? raw : await paraOggOpus(raw)
          id = await s.enviar(
            number,
            { audio: ogg, mimetype: 'audio/ogg; codecs=opus', ptt: type !== 'audio' },
            { replyId },
          )
        } else throw new HttpError(400, `Tipo de mídia não suportado: ${type}`)
        return send(res, 200, { messageid: id, id })
      }
      case 'POST /send/menu': {
        const number = str(body.number)
        const text = str(body.text)
        if (!number || !text) throw new HttpError(400, 'Informe number e text')
        const id = await s.enviar(
          number,
          { text: textoDoMenu(text, body.choices, str(body.footerText)) },
          { replyId: str(body.replyid) },
        )
        s.lembrarMenu(await s.jidDe(number), escolhasDoMenu(body.choices))
        return send(res, 200, { messageid: id, id })
      }
      case 'POST /message/presence': {
        const number = str(body.number)
        if (!number) throw new HttpError(400, 'Informe number')
        await s.digitando(number, Number(body.delay) || 3000)
        return send(res, 200, { ok: true })
      }
      case 'POST /message/react': {
        const id = str(body.id)
        if (!id) throw new HttpError(400, 'Informe id')
        await s.reagir(id, typeof body.text === 'string' ? body.text : '')
        return send(res, 200, { ok: true })
      }
      case 'POST /message/download': {
        const id = str(body.id)
        if (!id) throw new HttpError(400, 'Informe id')
        const media = await s.baixar(id)
        if (!media) throw new HttpError(404, 'Mensagem não encontrada')
        let { body: file, mime } = media
        if (body.generate_mp3 === true && media.tipo === 'audioMessage') {
          try {
            file = await paraMp3(file)
            mime = 'audio/mpeg'
          } catch (err) {
            log.warn({ err }, 'mp3 conversion failed; sending the original')
          }
        }
        const fileId = await guardarArquivo(file, mime)
        return send(res, 200, { fileURL: `${origin(req)}/arquivos/${fileId}`, mimetype: mime })
      }
      case 'POST /chat/avatar': {
        const number = str(body.number)
        if (!number) throw new HttpError(400, 'Informe number')
        return send(res, 200, { url: await s.foto(number, body.preview !== false) })
      }
      case 'POST /chat/check': {
        const numbers = Array.isArray(body.numbers) ? body.numbers.filter((n): n is string => typeof n === 'string') : []
        return send(res, 200, await s.existe(numbers))
      }
      // No history: Conecta does not sync old chats (syncFullHistory off).
      case 'POST /chat/find':
        return send(res, 200, { chats: [], pagination: { totalRecords: 0 } })
      case 'POST /message/find':
        return send(res, 200, { messages: [] })
      default:
        throw new HttpError(404, 'Rota não encontrada')
    }
  }

  return createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status =
        err instanceof HttpError
          ? err.status
          : typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : 500
      if (status >= 500) log.error({ err }, 'request failed')
      if (!res.headersSent) {
        send(res, status, { error: err instanceof Error ? err.message : 'Erro', message_ptbr: err instanceof Error ? err.message : 'Erro' })
      } else res.end()
    })
  })
}
