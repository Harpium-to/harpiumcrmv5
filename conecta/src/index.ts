// Harpium Conecta — keeps WhatsApp numbers connected through Baileys
// and speaks the UAZAPI contract the CRM already uses.
// See conecta/README.md and docs/plano-agente-autonomo.md (Fase 6).

import { pino } from 'pino'

import { limparArquivos } from './arquivos.js'
import { makeCipher } from './cripto.js'
import { makeDb } from './db.js'
import { env } from './env.js'
import { criarServidor, Sessoes } from './servidor.js'

const log = pino({ level: env.logLevel })
const db = makeDb(env.supabaseUrl, env.supabaseServiceKey, makeCipher(env.chave))
const sessoes = new Sessoes(db, log)
const server = criarServidor({ db, sessoes, adminToken: env.adminToken, publicUrl: env.publicUrl, log })

server.listen(env.port, () => {
  log.info({ port: env.port }, 'Harpium Conecta no ar')
  sessoes
    .restaurar()
    .then((n) => log.info({ n }, 'sessões restauradas'))
    .catch((err) => log.error({ err }, 'restore failed'))
})

// Housekeeping: messages older than 7 days and media older than 2.
setInterval(() => {
  db.limparMensagensAntigas().catch((err) => log.error({ err }, 'message cleanup'))
  limparArquivos().catch((err) => log.error({ err }, 'file cleanup'))
}, 60 * 60 * 1000).unref()

function shutdown() {
  log.info('desligando')
  sessoes.pararTodas()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 5_000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
